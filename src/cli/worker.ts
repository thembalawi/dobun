/**
 * Hidden `dun __worker` entry: runs one function task in this process,
 * driven by IPC from the parent dun. The parent starts it with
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

/** The parent's receipt for a result: the worker may exit. */
export interface AckMessage {
	type: "ack";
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

/** How long a worker waits for the parent's ack before it exits anyway. */
const ACK_TIMEOUT_MS = 10_000;

export async function workerCommand(): Promise<number> {
	const aborter = new AbortController();
	process.on("SIGINT", () => aborter.abort());
	let acknowledge: () => void = () => {};
	const acknowledged = new Promise<void>((done) => {
		acknowledge = done;
	});

	const outcome = await new Promise<{
		code: number;
		message: ResultMessage;
	}>((resolve) => {
		process.on("message", (message: RunMessage | AbortMessage | AckMessage) => {
			if (message.type === "ack") {
				acknowledge();
				return;
			}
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

	// Exit only once the parent confirms it holds the result. The send callback
	// is not enough: on Windows runners (Bun 1.4.0 and 1.4.5) it fired, the
	// worker exited 0, and the result never reached the parent, so a green task
	// failed with "exited with code 0". The parent answers every result with an
	// ack (src/core/child.ts). A disconnect means the parent is gone; the timer
	// only guards against a lost handshake. We must exit explicitly either way:
	// the open IPC listener keeps this process alive.
	await new Promise<void>((resolve) => {
		const finish = (): void => {
			clearTimeout(fallback);
			resolve();
		};
		const fallback = setTimeout(finish, ACK_TIMEOUT_MS);
		void acknowledged.then(finish);
		process.once("disconnect", finish);
		try {
			process.send?.(outcome.message);
		} catch {
			finish();
		}
	});
	process.exit(outcome.code);
}
