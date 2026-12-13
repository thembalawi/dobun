/**
 * Task context construction and running a function task's body. A function
 * task always runs inside its own `dobun __worker` process (`src/cli/worker.ts`);
 * command and script tasks never reach this module — the launcher in
 * `src/core/child.ts` spawns them directly.
 */

import { $ } from "bun";
import { DobunError } from "~/core/errors";
import { makeExec, taskEnv } from "~/core/exec";
import { dim, prefixColor, red, stderrLine, yellow } from "~/core/logger";
import type { ArgValues, Task } from "~/core/model";
import type { TaskCtx, TaskLogger } from "~/types";

export interface CtxInputs {
	/** Validated schema output, or the raw merged env when no schema exists. */
	env: unknown;
	/** Full merged env map applied to spawned shells. */
	shellEnv: Record<string, string | undefined>;
	args: ArgValues;
	rest: string[];
	signal: AbortSignal;
	/** Data outputs of the task's dependencies (their run() return values). */
	depsData: Readonly<Record<string, unknown>>;
	/** Repo root (workspace root or root do.ts directory). */
	root: string;
	/** Active --mode ("" when the project declares none). */
	mode: string;
}

/** A Bun Shell facade bound to the task's cwd and resolved env. */
export function makeTaskShell(cwd: string, env: Record<string, string | undefined>): typeof $ {
	const shellEnv = taskEnv(env, cwd);
	const wrapper = ((strings: TemplateStringsArray, ...exprs: unknown[]) =>
		($ as unknown as (s: TemplateStringsArray, ...e: unknown[]) => ReturnType<typeof $>)(strings, ...exprs)
			.cwd(cwd)
			.env(shellEnv)) as typeof $;
	for (const key of Object.getOwnPropertyNames($)) {
		if (!(key in wrapper)) {
			try {
				(wrapper as unknown as Record<string, unknown>)[key] = ($ as unknown as Record<string, unknown>)[key];
			} catch {
				// non-writable static — ignore
			}
		}
	}
	return wrapper;
}

export function makeTaskLogger(name: string): TaskLogger {
	const color = prefixColor(name);
	const prefix = color(`[${name}]`);
	return {
		info: (...args) => stderrLine(prefix, ...args),
		warn: (...args) => stderrLine(prefix, yellow("warn"), ...args),
		error: (...args) => stderrLine(prefix, red("error"), ...args),
		debug: (...args) => {
			if (process.env.DOBUN_LOG === "debug") {
				stderrLine(prefix, dim("debug"), ...args);
			}
		},
	};
}

export function buildCtx(task: Task, inputs: CtxInputs): TaskCtx<unknown, unknown, Readonly<Record<string, unknown>>> {
	return {
		$: makeTaskShell(task.cwd, inputs.shellEnv),
		env: inputs.env,
		args: inputs.args,
		deps: inputs.depsData,
		rest: inputs.rest,
		signal: inputs.signal,
		log: makeTaskLogger(task.name),
		cwd: task.cwd,
		root: inputs.root,
		name: task.name,
		mode: inputs.mode,
		exec: makeExec(task.cwd, inputs.shellEnv, inputs.signal),
	};
}

/**
 * Normalize a run() return value into the task's data output. JSON-only: a
 * value must behave exactly like one that crossed IPC or was replayed from
 * the cache manifest.
 */
export function normalizeOutput(task: Pick<Task, "name">, value: unknown): unknown {
	if (value === undefined) {
		return undefined;
	}
	let text: string | undefined;
	try {
		text = JSON.stringify(value);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new DobunError("task-failed", `Task "${task.name}" returned a non-JSON-serializable output: ${message}`, {
			task: task.name,
		});
	}
	// Functions and symbols stringify to undefined — treat as "no output".
	return text === undefined ? undefined : (JSON.parse(text) as unknown);
}

/**
 * Run a function task's body in this process (the worker). Returns its
 * JSON-normalized data output; throws DobunError("task-failed") on failure.
 */
export async function runTaskFunction(
	task: Task,
	ctx: TaskCtx<unknown, unknown, Readonly<Record<string, unknown>>>,
): Promise<unknown> {
	if (task.run === undefined) {
		return undefined;
	}
	let value: unknown;
	try {
		value = await task.run(ctx);
	} catch (error) {
		if (error instanceof DobunError) {
			throw error;
		}
		const message = error instanceof Error ? error.message : String(error);
		throw new DobunError("task-failed", `Task "${task.name}" failed: ${message}`, {
			task: task.name,
			cause: message,
		});
	}
	return normalizeOutput(task, value);
}

/** Whether the task has a body to execute (run, command, or script). */
export function hasBody(task: Task): boolean {
	return task.run !== undefined || task.command !== undefined || task.script !== undefined;
}
