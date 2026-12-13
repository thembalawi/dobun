/**
 * Hidden `dobun __worker` entry: runs one function task in this process,
 * driven by IPC from the parent dobun. The parent starts it with
 * `bun --no-env-file`, the task's cwd and its full resolved env, so
 * `process.env` here is exactly the task's env.
 *
 * An IPC `abort` or SIGINT aborts `ctx.signal`. SIGINT reaches the worker
 * only in the foreground profile, where it shares the terminal's process
 * group: Ctrl-C there stops the task the way it stops any program.
 */

import { loadConfigFile } from "~/core/config";
import { buildCtx, runTaskFunction } from "~/core/executor";
import type { ArgValues, Task } from "~/core/model";

export interface RunMessage {
	type: "run";
	configPath: string;
	taskName: string;
	/** Qualified name (`pkg#task`) — the local do.ts only knows `taskName`. */
	fullName: string;
	cwd: string;
	env: unknown;
	shellEnv: Record<string, string | undefined>;
	args: ArgValues;
	rest: string[];
	depsData: Record<string, unknown>;
	root: string;
	mode: string;
}

interface AbortMessage {
	type: "abort";
}

interface ResultMessage {
	type: "result";
	ok: boolean;
	error?: string;
	output?: unknown;
}

async function taskFor(message: RunMessage): Promise<Task> {
	const file = await loadConfigFile(message.configPath);
	const task = file.tasks.get(message.taskName);
	if (task === undefined) {
		throw new Error(`worker: unknown task "${message.taskName}"`);
	}
	// Present the qualified name so logs and errors match the parent
	// (two workspace members may share a local name).
	return {
		...task,
		name: message.fullName ?? task.name,
	};
}

export async function workerCommand(): Promise<number> {
	const aborter = new AbortController();
	process.on("SIGINT", () => aborter.abort());

	const outcome = await new Promise<{
		code: number;
		message: ResultMessage;
	}>((resolve) => {
		process.on("message", (message: RunMessage | AbortMessage) => {
			if (message.type === "abort") {
				aborter.abort();
				return;
			}
			if (message.type !== "run") {
				return;
			}
			void (async () => {
				try {
					const runTask = await taskFor(message);
					const ctx = buildCtx(runTask, {
						env: message.env,
						shellEnv: message.shellEnv,
						args: message.args,
						rest: message.rest,
						signal: aborter.signal,
						depsData: message.depsData ?? {},
						root: message.root,
						mode: message.mode,
					});
					const output = await runTaskFunction(runTask, ctx);
					resolve({
						code: 0,
						message: {
							type: "result",
							ok: true,
							...(output === undefined
								? {}
								: {
										output,
									}),
						},
					});
				} catch (error) {
					const messageText = error instanceof Error ? error.message : String(error);
					resolve({
						code: 1,
						message: {
							type: "result",
							ok: false,
							error: messageText,
						},
					});
				}
			})();
		});
	});

	// Exit only once the IPC write has completed — exiting earlier can lose the
	// result message and falsely fail a green task (the parent would see the
	// process gone before the message arrives). The clearable timer is a
	// belt-and-braces fallback in case the send callback never fires; we must
	// exit explicitly either way (the open IPC listener otherwise keeps this
	// process alive forever).
	await new Promise<void>((resolve) => {
		const fallback = setTimeout(resolve, 1000);
		try {
			process.send?.(outcome.message, undefined, undefined, () => {
				clearTimeout(fallback);
				resolve();
			});
		} catch {
			clearTimeout(fallback);
			resolve();
		}
	});
	process.exit(outcome.code);
}
