/**
 * The one task launcher. Every task body runs in a child process:
 *
 *   command   bun --no-env-file exec "<command> <escaped rest>"  (one child per command, in order)
 *   script    bun --no-env-file run <script> ...rest
 *   function  bun --no-env-file <self> __worker                  (IPC: run message in, result out)
 *
 * `--no-env-file` keeps Bun from loading `.env` into the child: the runner
 * already resolved the env for the active mode and hands it over whole.
 *
 * Two stdio profiles (chosen per run by `src/cli/run.ts`):
 *   foreground  stdio inherited, the runner's own process group — prompts,
 *               `ssh -t` and dev-server keys work; Ctrl-C reaches the child
 *               from the terminal.
 *   piped       stdin ignored, output through the multiplexer (prefixed,
 *               masked), its own process group on POSIX so a stop or a
 *               timeout kills the whole tree.
 */

import { resolve } from "node:path";
import { $, type Subprocess } from "bun";
import type { AckMessage, RunMessage } from "~/cli/worker";
import { taskEnv } from "~/core/exec";
import { type ChildTraits, type Lifecycle, spawnDetachedFlag } from "~/core/lifecycle";
import { colorsEnabled } from "~/core/logger";
import type { ArgValues, Task } from "~/core/model";
import type { SinkOptions, TaskSink } from "~/core/output";
import { OutputMultiplexer } from "~/core/output";
import { READY_TIMEOUT_MS, startReadyWait } from "~/core/ready";
import type { StartedTask, TaskResult } from "~/core/scheduler";

export type Profile = "foreground" | "piped";

export interface LaunchOptions {
	profile: Profile;
	/** The task's full shell env (dotenv cascade + its envFiles + process env). */
	env: Record<string, string | undefined>;
	/** What `ctx.env` holds: the env schema output or key subset, else the shell env. */
	envOutput: unknown;
	args: ArgValues;
	rest: string[];
	depsData: Record<string, unknown>;
	/** The output sink for the task (piped profile only). */
	sinkFor: (task: Task, options: SinkOptions) => TaskSink;
	lifecycle: Lifecycle;
	root: string;
	mode: string;
}

interface ResultMessage {
	type: "result";
	ok: boolean;
	error?: string;
	output?: unknown;
}

interface BodyOutcome {
	ok: boolean;
	error?: string;
	output?: unknown;
}

/** The bin/entry that `dun` itself was started with (cli.ts in dev, dist/cli.js published). */
const SELF = resolve(process.argv[1] as string);

/** A command line with the passthrough args appended, each escaped for Bun Shell. */
export function commandLine(command: string, rest: readonly string[]): string {
	return rest.length === 0 ? command : `${command} ${rest.map((arg) => $.escape(arg)).join(" ")}`;
}

/** The argv of each child a task body runs, in order (function tasks: the worker). */
export function childArgv(task: Pick<Task, "command" | "script" | "run">, rest: readonly string[]): string[][] {
	const bun = process.execPath;
	if (task.run !== undefined) {
		return [
			[
				bun,
				"--no-env-file",
				SELF,
				"__worker",
			],
		];
	}
	if (task.command !== undefined) {
		return task.command.map((command, i) => [
			bun,
			"--no-env-file",
			"exec",
			commandLine(command, i === (task.command as readonly string[]).length - 1 ? rest : []),
		]);
	}
	if (task.script !== undefined) {
		return [
			[
				bun,
				"--no-env-file",
				"run",
				task.script,
				...rest,
			],
		];
	}
	return [];
}

/** What a failed child is called in the task's error: the command, `bun run <script>`, or nothing for the worker. */
function describeChild(task: Task, index: number): string {
	if (task.command !== undefined) {
		return `\`${task.command[index]}\``;
	}
	return `\`bun run ${task.script}\``;
}

export function startChildTask(task: Task, opts: LaunchOptions): StartedTask {
	const startedAt = performance.now();
	const piped = opts.profile === "piped";
	const traits = (ipc: boolean): ChildTraits => ({
		ipc,
		group: piped && spawnDetachedFlag(),
	});

	// Readiness probe (piped services with `ready`). The log observer must
	// attach before spawn so no early output line is lost. A foreground plan
	// never has a dependent waiting on a service, so it needs no probe.
	const probeAbort = new AbortController();
	const wait =
		piped && task.persistent && task.ready !== undefined ? startReadyWait(task.ready, probeAbort.signal) : undefined;
	const sink = piped
		? opts.sinkFor(task, {
				onLine: wait?.onLine,
			})
		: undefined;
	let probeError: string | undefined;

	// Piped output is not a terminal: tell the child whether to colour it.
	// With colour off (`--color=never`), a FORCE_COLOR the shell exported
	// must not colour the task's lines behind the runner's back.
	const env = taskEnv(opts.env, task.cwd);
	if (piped) {
		if (colorsEnabled()) {
			env.FORCE_COLOR = "1";
		} else {
			delete env.FORCE_COLOR;
		}
	}

	let current: Subprocess | undefined;
	let stopping = false;
	let timedOut = false;
	const halted = (): boolean => stopping || timedOut || opts.lifecycle.shuttingDown;
	// A foreground child that died of Ctrl-C was interrupted from the terminal.
	// Its exit can be seen before the runner's own SIGINT handler runs, so it
	// marks the run interrupted itself (otherwise it would count as a failure).
	const noteInterrupt = (proc: Subprocess): void => {
		if (!piped && (proc.signalCode === "SIGINT" || proc.exitCode === 130)) {
			opts.lifecycle.halt();
		}
	};
	const stopCurrent = async (): Promise<void> => {
		if (current !== undefined) {
			await opts.lifecycle.stop(current);
		}
	};

	let resolveSpawned: () => void = () => {};
	const spawned = new Promise<void>((done) => {
		resolveSpawned = done;
	});

	const spawn = (
		argv: string[],
		ipc?: (message: ResultMessage, subprocess: Subprocess) => void,
	): {
		proc: Subprocess;
		streams: Promise<unknown>;
	} => {
		const proc: Subprocess = Bun.spawn(argv, {
			cwd: task.cwd,
			env,
			stdin: piped ? "ignore" : "inherit",
			stdout: piped ? "pipe" : "inherit",
			stderr: piped ? "pipe" : "inherit",
			detached: traits(false).group,
			...(ipc !== undefined
				? {
						ipc,
						serialization: "advanced" as const,
					}
				: {}),
		});
		current = proc;
		opts.lifecycle.track(task.name, proc, traits(ipc !== undefined));
		resolveSpawned();
		const streams =
			sink !== undefined
				? Promise.all([
						OutputMultiplexer.pipe(proc.stdout as ReadableStream<Uint8Array>, sink.stdout),
						OutputMultiplexer.pipe(proc.stderr as ReadableStream<Uint8Array>, sink.stderr),
					])
				: Promise.resolve();
		// Pre-attach a handler: a mid-run pipe rejection must never become an
		// unhandled rejection (Bun treats those as fatal).
		streams.catch(() => {});
		return {
			proc,
			streams,
		};
	};

	// Per-attempt timeout: cooperative stop -> grace -> tree kill.
	const timeoutTimer =
		task.timeoutMs !== undefined
			? setTimeout(() => {
					timedOut = true;
					void stopCurrent();
				}, task.timeoutMs)
			: undefined;

	const runWorker = async (): Promise<BodyOutcome> => {
		let resolveMessage: (message: ResultMessage | undefined) => void = () => {};
		const resultMessage = new Promise<ResultMessage | undefined>((done) => {
			resolveMessage = done;
		});
		const { proc, streams } = spawn(childArgv(task, opts.rest)[0] as string[], (message, subprocess) => {
			if (message?.type === "result") {
				resolveMessage(message);
				// The worker waits for this receipt before it exits (src/cli/worker.ts).
				try {
					subprocess.send({
						type: "ack",
					} satisfies AckMessage);
				} catch {
					// The worker is already gone: its result is in hand regardless.
				}
			}
		});
		// `send` throws synchronously when the payload isn't structured-cloneable
		// (e.g. an env schema whose output carries a function). Fail the task
		// cleanly instead of rejecting start() and crashing the scheduler.
		let sendError: string | undefined;
		try {
			proc.send({
				type: "run",
				configPath: task.sourceConfig,
				taskName: task.localName,
				fullName: task.name,
				cwd: task.cwd,
				env: opts.envOutput,
				shellEnv: opts.env,
				args: opts.args,
				rest: opts.rest,
				depsData: opts.depsData,
				root: opts.root,
				mode: opts.mode,
			} satisfies RunMessage);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			sendError = `Task "${task.name}" could not start: IPC payload is not serializable (${message}). Env schema outputs and task data outputs must be plain data.`;
			// The worker never got a run message — it would idle forever otherwise.
			void opts.lifecycle.stop(proc, 250);
		}
		const exitCode = await proc.exited;
		noteInterrupt(proc);
		// The worker exits only after the ack, so its result is normally here
		// already. A short, clearable grace still covers a message that is in
		// flight when exit is observed (a worker that gave up on the ack).
		const message = await new Promise<ResultMessage | undefined>((done) => {
			const grace = setTimeout(() => done(undefined), 250);
			void resultMessage.then((msg) => {
				clearTimeout(grace);
				done(msg);
			});
		});
		await streams.catch(() => {});
		if (sendError !== undefined) {
			return {
				ok: false,
				error: sendError,
			};
		}
		if (message?.ok === true && exitCode === 0) {
			return {
				ok: true,
				output: message.output,
			};
		}
		return {
			ok: false,
			error: message?.error ?? `exited with code ${exitCode}`,
		};
	};

	const runChildren = async (): Promise<BodyOutcome> => {
		const argvs = childArgv(task, opts.rest);
		for (let i = 0; i < argvs.length; i++) {
			if (halted()) {
				return {
					ok: false,
					error: "stopped",
				};
			}
			const { proc, streams } = spawn(argvs[i] as string[]);
			const exitCode = await proc.exited;
			noteInterrupt(proc);
			await streams.catch(() => {});
			if (exitCode !== 0) {
				return {
					ok: false,
					error: `Task "${task.name}" failed: ${describeChild(task, i)} exited with code ${exitCode}`,
				};
			}
		}
		return {
			ok: true,
		};
	};

	const body = async (): Promise<BodyOutcome> => {
		if (task.run !== undefined) {
			return await runWorker();
		}
		if (task.command === undefined && task.script === undefined) {
			resolveSpawned();
			return {
				ok: true,
			};
		}
		return await runChildren();
	};

	const result: Promise<TaskResult> = (async () => {
		let outcome: BodyOutcome;
		try {
			outcome = await body();
		} catch (error) {
			resolveSpawned();
			outcome = {
				ok: false,
				error: `Task "${task.name}" could not start: ${error instanceof Error ? error.message : String(error)}`,
			};
		}
		if (timeoutTimer !== undefined) {
			clearTimeout(timeoutTimer);
		}
		// Cancel probe timers if the service exited on its own mid-probe.
		probeAbort.abort();
		const ok = outcome.ok && !timedOut && probeError === undefined;
		const aborted = opts.lifecycle.shuttingDown && !ok && !timedOut;
		sink?.finish(ok);
		const endedAt = performance.now();
		return {
			name: task.name,
			status: ok ? "ok" : aborted ? "aborted" : "failed",
			durationMs: Math.round(endedAt - startedAt),
			startedAt,
			endedAt,
			...(ok && outcome.output !== undefined
				? {
						output: outcome.output,
					}
				: {}),
			...(ok || aborted
				? {}
				: {
						error: timedOut
							? `Task "${task.name}" timed out after ${task.timeoutMs}ms`
							: (probeError ?? outcome.error ?? "failed"),
					}),
		};
	})();

	// Services without a probe unblock on spawn; with a probe, dependents wait
	// for readiness. A failed probe stops the service and never resolves
	// `unblocked` — the scheduler's race then reads the failed result.
	const unblocked: Promise<void> =
		wait !== undefined
			? wait.done.then((ready) => {
					if (ready) {
						return;
					}
					const proc = current;
					const alive = proc !== undefined && proc.exitCode === null && proc.signalCode === null;
					if (alive && !opts.lifecycle.shuttingDown) {
						probeError = `service "${task.name}" was not ready after ${task.ready?.timeoutMs ?? READY_TIMEOUT_MS}ms (${wait.describe})`;
						void stopCurrent();
					}
					return new Promise<never>(() => {});
				})
			: task.persistent
				? spawned
				: result.then(() => {});

	return {
		unblocked,
		result,
		stop: async () => {
			stopping = true;
			await stopCurrent();
		},
	};
}
