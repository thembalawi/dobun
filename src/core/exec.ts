/**
 * Spawning programs for tasks: the env every task child gets (`taskEnv`,
 * with `node_modules/.bin` on PATH) and `ctx.exec`, an abort-aware spawn of
 * an argv list without a shell.
 */

import { existsSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Exec } from "~/types";

/**
 * `node_modules/.bin` from the task's cwd up to the filesystem root, ahead of
 * PATH — so `tsc` / `biome` work in commands the way they do in package.json
 * scripts, even when dobun itself was not started through bun/bunx.
 */
export function withBinPath(env: Record<string, string | undefined>, cwd: string): Record<string, string | undefined> {
	const bins: string[] = [];
	let dir = resolve(cwd);
	for (;;) {
		const bin = join(dir, "node_modules", ".bin");
		if (existsSync(bin)) {
			bins.push(bin);
		}
		const parent = dirname(dir);
		if (parent === dir) {
			break;
		}
		dir = parent;
	}
	if (bins.length === 0) {
		return env;
	}
	// Windows env keys are case-insensitive ("Path"); keep whatever casing exists.
	const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
	const current = env[key];
	const parts = current === undefined || current === "" ? [] : current.split(delimiter);
	const fresh = bins.filter((bin) => !parts.includes(bin));
	if (fresh.length === 0) {
		return env;
	}
	return {
		...env,
		[key]: [
			...fresh,
			...parts,
		].join(delimiter),
	};
}

/** Drop unset keys: a spawn env holds strings only. */
export function cleanEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined) {
			out[key] = value;
		}
	}
	return out;
}

/** The environment a task's child process runs with: its resolved env plus `node_modules/.bin` on PATH. */
export function taskEnv(env: Readonly<Record<string, string | undefined>>, cwd: string): Record<string, string> {
	return cleanEnv(
		withBinPath(
			{
				...env,
			},
			cwd,
		),
	);
}

type SpawnInput = "inherit" | "ignore" | Blob;

function stdinFor(input: string | Uint8Array | Blob | "inherit" | "ignore"): SpawnInput {
	if (input === "inherit" || input === "ignore" || input instanceof Blob) {
		return input;
	}
	return new Blob([
		input,
	]);
}

/**
 * `ctx.exec`: spawn `argv` without a shell in `cwd` with `env`. An abort of
 * `signal` stops the program (SIGTERM; the runner's group kill backs it up)
 * and the call rejects. A non-zero exit throws `<argv0> exited with code N`
 * unless `nothrow`.
 */
export function makeExec(cwd: string, env: Readonly<Record<string, string | undefined>>, signal: AbortSignal): Exec {
	const defaultEnv = taskEnv(env, cwd);
	return async (argv, options = {}) => {
		const program = argv[0];
		if (program === undefined || program === "") {
			throw new Error("exec needs a program: exec([program, ...args]).");
		}
		if (signal.aborted) {
			throw new Error(`${program} was not started: the task was aborted`);
		}
		const output = options.stdout === "pipe" ? "pipe" : "inherit";
		const proc = Bun.spawn(
			[
				...argv,
			],
			{
				cwd: options.cwd ?? cwd,
				env: options.env ?? defaultEnv,
				stdin: stdinFor(options.stdin ?? "ignore"),
				stdout: output,
				stderr: output,
			},
		);
		const onAbort = (): void => {
			proc.kill();
		};
		signal.addEventListener("abort", onAbort, {
			once: true,
		});
		try {
			const [stdout, stderr, exitCode] = await Promise.all([
				proc.stdout instanceof ReadableStream ? new Response(proc.stdout).text() : "",
				proc.stderr instanceof ReadableStream ? new Response(proc.stderr).text() : "",
				proc.exited,
			]);
			if (signal.aborted) {
				throw new Error(`${program} was stopped: the task was aborted`);
			}
			if (exitCode !== 0 && options.nothrow !== true) {
				throw new Error(`${program} exited with code ${exitCode}`);
			}
			return {
				exitCode,
				stdout,
				stderr,
			};
		} finally {
			signal.removeEventListener("abort", onAbort);
		}
	};
}
