/**
 * The run pipeline. Every task runs in its own child process through one
 * launcher (`src/core/child.ts`), one retry loop and one cache path. Only the
 * stdio profile differs (`chooseProfile`):
 * - foreground — a person at a terminal running one task at a time: stdio
 *   inherited, so prompts, colors and interactive programs work.
 * - piped — everything else (parallel plans, CI, agents, timeouts,
 *   --isolate): output multiplexed and masked, stop = cooperative abort,
 *   grace, then a process-group kill.
 *
 * After the main run, `finally` tasks owed by started tasks run (even after a
 * failure or Ctrl-C). Services started only as dependencies are stopped once
 * the requested tasks finish; a requested service keeps the run alive.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Command, GlobalFlags } from "~/cli/parse";
import type { SharedRunState } from "~/cli/plan";
import { planFinally, preparePlan } from "~/cli/plan";
import type { CacheDecision } from "~/core/cache";
import { cacheable, checkCache, writeCache } from "~/core/cache";
import { type Profile, startChildTask } from "~/core/child";
import { DobunError, EXIT } from "~/core/errors";
import {
	annotationsFromOutput,
	appendStepSummary,
	formatAnnotation,
	inGithubActions,
	summaryMarkdown,
} from "~/core/github";
import { BIN } from "~/core/identity";
import { Lifecycle } from "~/core/lifecycle";
import { bold, dim, green, red, stderrLine, yellow } from "~/core/logger";
import { createMasker, githubMaskCommands, maskingEnabled } from "~/core/mask";
import { type ArgValues, predecessors, type Task } from "~/core/model";
import { type FailedOutput, OutputMultiplexer } from "~/core/output";
import type { RunReport } from "~/core/report";
import { buildReport, formatResumeHint, formatSummary, resumeCommand, toChromeTrace } from "~/core/report";
import { checkRequires, requiresFailure } from "~/core/requires";
import { retryDelayMs, sleepAbortable } from "~/core/retry";
import type { StartedTask, TaskResult } from "~/core/scheduler";
import { isChain, schedule } from "~/core/scheduler";
import { recordRun, type UsageVia } from "~/core/usage";

export type { SharedRunState } from "~/cli/plan";

type RunLikeCommand = Extract<
	Command,
	{
		kind: "run" | "ci" | "bg-start";
	}
>;

/**
 * The ready-marker path from `dobun bg start`, taken out of the environment
 * before any task spawns: a dobun run nested inside a task must not mark the
 * background run ready.
 */
let backgroundState: string | undefined;

/** Where a run came from, for the usage log. `dobun bg` passes its own as DOBUN_VIA. */
function runVia(command: RunLikeCommand, flags: GlobalFlags, origin: UsageOrigin): UsageVia {
	const passed = process.env.DOBUN_VIA;
	delete process.env.DOBUN_VIA;
	if (process.env.DOBUN_NESTED === "1") {
		return "nested";
	}
	if (passed === "bg") {
		return passed;
	}
	if (command.kind === "ci") {
		return "ci";
	}
	if (origin.via !== undefined) {
		return origin.via;
	}
	return flags.watch ? "watch" : "cli";
}

export interface UsageOrigin {
	via?: "pick" | "hook";
	hook?: string;
}

export async function runCommand(
	command: RunLikeCommand,
	flags: GlobalFlags,
	origin: UsageOrigin = {},
): Promise<number> {
	if (process.env.DOBUN_BG_STATE !== undefined) {
		backgroundState = process.env.DOBUN_BG_STATE;
		delete process.env.DOBUN_BG_STATE;
	}
	const via = runVia(command, flags, origin);
	// A dobun run started by one of this run's tasks records itself as nested.
	process.env.DOBUN_NESTED = "1";
	if (flags.watch && flags.json) {
		throw new DobunError("usage", "--watch cannot be combined with --json (watch is a streaming mode).");
	}
	if (flags.watch && flags.profile !== false) {
		throw new DobunError("usage", "--watch cannot be combined with --profile.");
	}
	if (flags.watch && flags.affected !== false) {
		throw new DobunError("usage", "--watch cannot be combined with --affected.");
	}
	if (command.kind === "ci") {
		if (flags.watch) {
			throw new DobunError("usage", "ci cannot be combined with --watch.");
		}
		flags.ci = true;
		if (flags.logOrder === "auto") {
			flags.logOrder = "grouped";
		}
		if (!command.all && flags.affected === false) {
			flags.affected = {
				base: command.base,
			};
		}
	}

	const result = await preparePlan(
		{
			words: command.tasks,
			taskArgv: command.taskArgv,
			rest: command.rest,
		},
		flags,
		{
			dropPersistent: command.kind === "ci",
		},
	);
	if (result.kind === "help") {
		console.log(result.text);
		return EXIT.ok;
	}
	if (result.kind === "namespace") {
		const { renderList } = await import("~/cli/list");
		console.log(renderList(result.project, result.namespace));
		return EXIT.ok;
	}
	if (result.kind === "nothing") {
		if (command.kind === "ci") {
			appendStepSummary(`### ✅ dobun ci ${command.tasks.join(" ")}\n\nNothing affected vs ${result.affected.base}.\n`);
		}
		return EXIT.ok;
	}
	const { state } = result;

	if (flags.dry !== false) {
		if (flags.profile !== false) {
			stderrLine(dim("--profile ignored under --dry (nothing was run)"));
		}
		// Preview pass on the current disk state (real decisions happen at
		// task start, after dependencies have produced their outputs).
		const decisions = new Map<string, CacheDecision>();
		for (const task of state.planned) {
			const decision = await decideCache(state, task, false);
			if (cacheable(task)) {
				decisions.set(task.name, decision);
				if (decision.hit) {
					// Seed replayed outputs so downstream previews compose.
					state.outputs.set(task.name, decision.previousOutput);
				}
			}
		}
		state.fingerprints.clear();
		state.outputs.clear();
		return printDryRun(state, result.requested, flags, decisions, result.affected);
	}

	const usage = recordRun(state.project, {
		via,
		hook: origin.hook,
		tasks: [
			...state.requestedNames,
			...(result.affected?.dropped ?? []),
		],
		ran: state.planned.map((t) => t.name),
		flags: state.targetFlags,
		mode: state.mode,
	});

	if (flags.watch) {
		const { runWatch } = await import("~/cli/watch-run");
		return await runWatch(state, flags);
	}

	const main = await executePlan(state, flags, true);
	let error = main.error;

	// `finally` tasks run even when the main run failed or was interrupted.
	const started = new Set<string>();
	const succeeded = new Set<string>();
	for (const [name, r] of main.results) {
		if (r.startedAt !== undefined) {
			started.add(name);
		}
		if (r.status === "ok") {
			succeeded.add(name);
		}
	}
	const cleanup = await planFinally(state, started, succeeded);
	let cleanupFailures: FailedOutput[] = [];
	let cleanupResults = new Map<string, TaskResult>();
	if (cleanup !== undefined) {
		stderrLine(
			dim(
				`finally: ${[
					...cleanup.requestedNames,
				].join(", ")}`,
			),
		);
		const after = await executePlan(cleanup, flags, false);
		cleanupFailures = after.failures;
		error ??= after.error;
		cleanupResults = after.results;
	}
	usage?.end(
		[
			...main.results.values(),
			...cleanupResults.values(),
		],
		error === undefined,
	);

	if (flags.ci) {
		const errors = new Map<string, string>();
		for (const r of main.results.values()) {
			if (r.error !== undefined) {
				errors.set(r.name, r.error);
			}
		}
		reportCi(
			command.tasks,
			main.report,
			[
				...main.failures,
				...cleanupFailures,
			],
			errors,
		);
	}
	if (error !== undefined) {
		throw error;
	}
	return EXIT.ok;
}

/** End-of-run CI output: failed logs again (unfolded), annotations, step summary. */
function reportCi(
	requested: readonly string[],
	report: RunReport | undefined,
	failures: readonly FailedOutput[],
	errors: ReadonlyMap<string, string>,
): void {
	const github = inGithubActions();
	for (const failure of failures) {
		const error = errors.get(failure.name);
		console.log(`\n${bold(red(`✗ ${failure.name}`))} ${dim("— output:")}`);
		for (const line of failure.lines) {
			console.log(`  ${line}`);
		}
		if (error !== undefined) {
			console.log(`  ${red(error)}`);
		}
		if (github) {
			const notes = annotationsFromOutput(failure.name, failure.lines);
			for (const note of notes.slice(0, 20)) {
				console.log(formatAnnotation(note));
			}
			const tail = failure.lines.filter((line) => line.trim() !== "").slice(-15);
			console.log(
				formatAnnotation({
					title: `dobun: ${failure.name} failed`,
					message:
						[
							...tail,
							...(error !== undefined
								? [
										error,
									]
								: []),
						].join("\n") || "failed",
				}),
			);
		}
	}
	if (github && report !== undefined) {
		appendStepSummary(summaryMarkdown(`dobun ci ${requested.join(" ")}`, report));
	}
}

interface ExecOutcome {
	results: Map<string, TaskResult>;
	error: DobunError | undefined;
	report: RunReport | undefined;
	failures: FailedOutput[];
}

/** Whether a person is at a terminal: stdin and stdout are TTYs (DOBUN_ASSUME_TTY=1 says so for tests). */
function terminalAttached(): boolean {
	return process.env.DOBUN_ASSUME_TTY === "1" || (process.stdin.isTTY === true && process.stdout.isTTY === true);
}

/**
 * The stdio profile of a run, shared with `dobun explain` so its prediction
 * can never drift from the real run. Foreground (inherited stdio) needs a
 * terminal, a plan that runs one task at a time (a service counts when no
 * planned task waits on it), no timeouts (they need the group kill), and no
 * flag that shapes output (`--json`, `--ci`, `--profile`, `--isolate`, a
 * non-default `--log-order` or `--output-logs`). Everything else is piped.
 */
export function chooseProfile(
	tasks: ReadonlyMap<string, Task>,
	order: readonly string[],
	planned: readonly Task[],
	flags: GlobalFlags,
	terminal: boolean = terminalAttached(),
): Profile {
	const shapesOutput =
		flags.isolate
		|| flags.json
		|| flags.ci
		|| flags.profile !== false
		|| flags.logOrder !== "auto"
		|| flags.outputLogs !== "full";
	if (!terminal || shapesOutput || planned.some((task) => task.timeoutMs !== undefined)) {
		return "piped";
	}
	const names = new Set(order);
	const services = new Set(planned.filter((task) => task.persistent).map((task) => task.name));
	const waitsOnService = planned.some((task) => predecessors(task).some((dep) => names.has(dep) && services.has(dep)));
	return !waitsOnService && isChain(tasks, order) ? "foreground" : "piped";
}

function argsFor(state: SharedRunState, task: Task): ArgValues {
	return task.name === state.target?.name ? state.targetArgs : (state.defaultArgs.get(task.name) ?? {});
}

function restFor(state: SharedRunState, task: Task): string[] {
	return state.requestedNames.has(task.name) ? state.rest : [];
}

/** ctx.deps keys use the author's local dep names (unqualified for members). */
function depsDataFor(state: SharedRunState, task: Task): Record<string, unknown> {
	const hash = task.name.indexOf("#");
	const prefix = hash === -1 ? undefined : task.name.slice(0, hash + 1);
	const out: Record<string, unknown> = {};
	for (const dep of task.deps) {
		if (!state.subset.has(dep) && !state.outputs.has(dep)) {
			continue;
		}
		const local = prefix !== undefined && dep.startsWith(prefix) ? dep.slice(prefix.length) : dep;
		out[local] = state.outputs.get(dep);
	}
	return out;
}

/** Unmet `requires` of a task, as a failure message (undefined when all pass). */
async function unmetRequirements(state: SharedRunState, task: Task): Promise<string | undefined> {
	if (task.requires === undefined) {
		return undefined;
	}
	const results = await checkRequires(task.requires, task.cwd, state.envFor(task));
	return requiresFailure(task.name, task.requires, results);
}

function cachedLine(task: Task, decision: CacheDecision): string {
	return `${green("✓")} ${task.name} ${dim(decision.restored === true ? "(cached, outputs restored)" : "(cached)")}`;
}

function settled(result: TaskResult): StartedTask {
	return {
		unblocked: Promise.resolve(),
		result: Promise.resolve(result),
	};
}

/**
 * Build the scheduler `start` function shared by runs and watch mode. The
 * cache decision is async (hashing) but the scheduler expects a synchronous
 * start — bridged with a promise of the started task. Retries wrap the whole
 * attempt (fresh child, sink and timeout per attempt). `mux` is the piped
 * profile's multiplexer; without one the run is in the foreground profile.
 */
export function makeStart(
	state: SharedRunState,
	mux: OutputMultiplexer | undefined,
	lifecycleFor: (task: Task) => Lifecycle,
): (task: Task) => StartedTask {
	const profile: Profile = mux === undefined ? "foreground" : "piped";
	// A task's error text can carry secret values (a thrown message, an ssh
	// command line). Mask it once here, before the status line, the report,
	// the final error and CI annotations read it.
	const mask = maskingEnabled() ? createMasker(state.secrets) : undefined;
	const masked = (result: TaskResult): TaskResult =>
		mask === undefined || result.error === undefined
			? result
			: {
					...result,
					error: mask(result.error),
				};
	return (task) => {
		const startedP: Promise<StartedTask> = (async (): Promise<StartedTask> => {
			const decision = await decideCache(state, task);
			// A shutdown (Ctrl-C, fail-fast, watch supersede) that completed while
			// we were hashing must not be followed by a fresh spawn the shutdown
			// snapshot never saw.
			if (lifecycleFor(task).shuttingDown) {
				return settled({
					name: task.name,
					status: "aborted",
					durationMs: 0,
				});
			}
			if (cacheable(task) && decision.hit) {
				const now = performance.now();
				state.outputs.set(task.name, decision.previousOutput);
				if (decision.previousLog !== undefined && decision.previousLog.length > 0) {
					const text = `${decision.previousLog.join("\n")}\n`;
					if (mux === undefined) {
						process.stdout.write(text);
					} else {
						const replay = mux.sink(task.name);
						replay.stdout(new TextEncoder().encode(text));
						replay.finish(true);
					}
				}
				stderrLine(cachedLine(task, decision));
				return settled({
					name: task.name,
					status: "ok",
					durationMs: 0,
					startedAt: now,
					endedAt: now,
					cached: true,
					...(decision.previousOutput !== undefined
						? {
								output: decision.previousOutput,
							}
						: {}),
				});
			}

			const unmet = await unmetRequirements(state, task);
			if (unmet !== undefined) {
				const now = performance.now();
				const result = masked({
					name: task.name,
					status: "failed",
					durationMs: 0,
					startedAt: now,
					endedAt: now,
					error: unmet,
				});
				printStatus(task, result);
				return settled(result);
			}

			const lifecycle = lifecycleFor(task);
			// Cacheable tasks keep their (masked) log so a later hit can replay it.
			// The foreground profile cannot see the output: its entries keep none.
			const captured: string[] | undefined = cacheable(task) ? [] : undefined;
			let current: StartedTask | undefined;
			const shellEnv = state.envFor(task);
			const attemptOnce = (): StartedTask => {
				captured?.splice(0);
				return startChildTask(task, {
					profile,
					env: shellEnv,
					envOutput: state.envOutputs.get(task.name) ?? shellEnv,
					args: argsFor(state, task),
					rest: restFor(state, task),
					depsData: depsDataFor(state, task),
					sinkFor: (t, options) =>
						(mux as OutputMultiplexer).sink(t.name, {
							...options,
							...(captured !== undefined
								? {
										capture: (line: string) => {
											captured.push(line);
										},
									}
								: {}),
						}),
					lifecycle,
					root: state.project.rootDir,
					mode: state.mode,
				});
			};

			const max = task.retry?.attempts ?? 1;
			const attempts = (async (): Promise<TaskResult> => {
				for (let attempt = 1; ; attempt++) {
					const started = attemptOnce();
					current = started;
					const result = await started.result;
					if (result.status !== "failed" || attempt >= max || lifecycle.shuttingDown) {
						return max > 1
							? {
									...result,
									attempts: attempt,
								}
							: result;
					}
					const delay = retryDelayMs(task.retry as NonNullable<Task["retry"]>, attempt);
					stderrLine(
						`${yellow("↻")} ${task.name} failed — retrying (attempt ${attempt + 1}/${max})${delay > 0 ? dim(` in ${delay}ms`) : ""}`,
					);
					if ((delay > 0 && !(await sleepAbortable(delay, lifecycle.signal))) || lifecycle.shuttingDown) {
						return {
							...result,
							status: "aborted",
							attempts: attempt,
						};
					}
				}
			})();

			const finalized = attempts.then(async (attempted) => {
				const result = masked(attempted);
				if (result.status === "ok") {
					state.outputs.set(task.name, result.output);
					if (cacheable(task)) {
						await writeCache(state.project.rootDir, task, decision, result.output, captured);
					}
				}
				printStatus(task, result);
				return result;
			});
			return {
				// Services never retry (validated), so `current` is the only
				// attempt and carries the readiness-gated unblock.
				unblocked: task.persistent ? (current as StartedTask).unblocked : finalized.then(() => {}),
				result: finalized,
				stop: async () => {
					await current?.stop?.();
				},
			} satisfies StartedTask;
		})().catch((error: unknown): StartedTask => {
			// The scheduler's contract is that start() never rejects. Anything
			// unexpected (cache I/O, spawn plumbing) becomes a failed result so
			// the run degrades cleanly instead of crashing with orphaned children.
			const message = error instanceof Error ? error.message : String(error);
			const result = masked({
				name: task.name,
				status: "failed",
				durationMs: 0,
				error: message,
			});
			printStatus(task, result);
			return settled(result);
		});
		return {
			unblocked: startedP.then((s) => s.unblocked),
			result: startedP.then((s) => s.result),
			stop: async () => {
				const s = await startedP;
				await s.stop?.();
			},
		};
	};
}

/**
 * Compute this task's cache decision now — at start time, so input globs see
 * whatever files its (already finished) dependencies produced.
 */
async function decideCache(state: SharedRunState, task: Task, restore = true): Promise<CacheDecision> {
	const subsetDeps = task.deps.filter((dep) => state.subset.has(dep) || state.fingerprints.has(dep));
	const decision = await checkCache(
		state.project.rootDir,
		task,
		{
			envOutput: task.env !== undefined ? state.envOutputs.get(task.name) : null,
			mode: state.mode,
			args: argsFor(state, task),
			rest: restFor(state, task),
			depFingerprints: subsetDeps.map((dep) => state.fingerprints.get(dep) ?? ""),
			depOutputs: subsetDeps.map((dep) => JSON.stringify(state.outputs.get(dep) ?? null)),
		},
		state.force,
		restore,
	);
	state.fingerprints.set(task.name, decision.fingerprint);
	return decision;
}

/** Stop handlers for Ctrl-C and SIGTERM (`dobun bg stop` sends the latter on POSIX). */
export function onStopSignals(handler: (signal: "SIGINT" | "SIGTERM") => void): () => void {
	const onInt = (): void => handler("SIGINT");
	const onTerm = (): void => handler("SIGTERM");
	process.on("SIGINT", onInt);
	const term = process.platform !== "win32";
	if (term) {
		process.on("SIGTERM", onTerm);
	}
	return () => {
		process.off("SIGINT", onInt);
		if (term) {
			process.off("SIGTERM", onTerm);
		}
	};
}

/** `dobun bg start` points this at its state file; the run marks itself ready there. */
function markBackgroundReady(): void {
	const path = backgroundState;
	if (path === undefined || path === "") {
		return;
	}
	try {
		writeFileSync(
			path,
			JSON.stringify({
				ready: true,
				at: Date.now(),
			}),
		);
	} catch {
		// the starter falls back to the log and the pid
	}
}

/** GitHub Actions hides each env-file secret in the job log once it has seen `::add-mask::`. */
let masksSent = false;
function sendGithubMasks(state: SharedRunState, flags: GlobalFlags): void {
	if (masksSent || !inGithubActions() || !maskingEnabled() || state.secrets.length === 0) {
		return;
	}
	masksSent = true;
	// stdout carries exactly one JSON document under --json; the runner reads both streams.
	const out = flags.json ? process.stderr : process.stdout;
	for (const line of githubMaskCommands(state.secrets)) {
		out.write(`${line}\n`);
	}
}

/**
 * Run one plan through the scheduler, in the profile `chooseProfile` picks.
 * `main` marks the requested run (not its `finally` tasks): only it prints
 * the resume hint.
 */
async function executePlan(state: SharedRunState, flags: GlobalFlags, main: boolean): Promise<ExecOutcome> {
	const order = state.planned.map((t) => t.name);
	const profile = chooseProfile(state.project.tasks, order, state.planned, flags);
	sendGithubMasks(state, flags);
	let mux: OutputMultiplexer | undefined;
	if (profile === "piped") {
		const logOrder =
			flags.logOrder === "auto" ? (process.stdout.isTTY === true ? "stream" : "grouped") : flags.logOrder;
		// Under --json all task output moves to stderr; stdout carries the report.
		mux = new OutputMultiplexer(logOrder, flags.outputLogs, order, flags.json ? process.stderr : process.stdout, {
			...(flags.ci
				? {
						ci: {
							groups: inGithubActions(),
						},
					}
				: {}),
			...(maskingEnabled()
				? {
						mask: createMasker(state.secrets),
					}
				: {}),
		});
	}
	const concurrency =
		profile === "foreground" ? 1 : (flags.concurrency ?? Math.max(1, navigator.hardwareConcurrency ?? 4));
	const lifecycle = new Lifecycle();

	let interrupted = false;
	const offSignals = onStopSignals((signal) => {
		if (interrupted) {
			lifecycle.killAll();
			process.exit(EXIT.interrupted);
		}
		interrupted = true;
		if (profile === "foreground" && signal === "SIGINT") {
			// The terminal sent Ctrl-C to the task as well: let it stop by itself.
			lifecycle.halt();
			stderrLine(dim("interrupt — waiting for the task to stop (Ctrl-C again to kill it)"));
			return;
		}
		stderrLine(dim("interrupt — stopping tasks (Ctrl-C again to force)"));
		void lifecycle.shutdown();
	});

	const runStart = performance.now();
	const wallStart = Date.now();
	try {
		const outcome = await schedule({
			tasks: state.project.tasks,
			planned: order,
			concurrency,
			continueOnError: flags.continueOnError,
			start: makeStart(state, mux, () => lifecycle),
			onAbort: () => lifecycle.shutdown(),
		});

		const report = buildReport({
			planned: state.planned,
			results: outcome.results,
			services: new Set(outcome.services.keys()),
			runStart,
			runEnd: performance.now(),
			wallStart,
		});
		const done = (error: DobunError | undefined): ExecOutcome => ({
			results: outcome.results,
			error,
			report,
			failures: mux?.failures ?? [],
		});

		if (interrupted || lifecycle.interrupted) {
			await lifecycle.shutdown();
			return done(new DobunError("interrupted", "Interrupted."));
		}
		await emitArtifacts(report, state, flags);
		stderrLine(formatSummary(report));

		const failedResults = [
			...outcome.results.values(),
		].filter((r) => r.status === "failed");
		if (failedResults.length > 0 || outcome.failed) {
			await lifecycle.shutdown();
			const resume = main
				? resumeCommand({
						bin: BIN,
						target: state.target,
						results: outcome.results,
						mode: state.mode,
						defaultMode: state.project.modes[0] ?? "",
						until: flags.until,
						targetArgv: state.targetArgv,
						rest: state.rest,
					})
				: undefined;
			if (resume !== undefined) {
				stderrLine(formatResumeHint(resume));
			}
			return done(
				new DobunError("task-failed", failureMessage(failedResults), {
					failed: failedResults.map((r) => ({
						task: r.name,
						error: r.error,
					})),
					...(resume !== undefined
						? {
								resume,
							}
						: {}),
				}),
			);
		}

		if (outcome.services.size > 0) {
			// Services pulled in only as dependencies served their dependents.
			const keepAlive = [
				...state.requestedNames,
			].some((name) => state.project.tasks.get(name)?.persistent === true);
			if (!keepAlive) {
				stderrLine(
					dim(
						`stopping ${[
							...outcome.services.keys(),
						].join(", ")}`,
					),
				);
				await lifecycle.shutdown();
				return done(undefined);
			}
			markBackgroundReady();
			// A requested service keeps the run alive until Ctrl-C or it exits by itself.
			const exited = await Promise.race(
				[
					...outcome.services.values(),
				].map((handle) => handle.result),
			);
			if (interrupted || lifecycle.shuttingDown) {
				await lifecycle.shutdown();
				return done(new DobunError("interrupted", "Interrupted."));
			}
			await lifecycle.shutdown();
			return done(
				new DobunError("task-failed", `Service "${exited.name}" exited unexpectedly (${exited.error ?? "no error"}).`, {
					task: exited.name,
				}),
			);
		}

		return done(undefined);
	} finally {
		offSignals();
	}
}

/** Emit the --json report (stdout) and/or the --profile Chrome trace. */
async function emitArtifacts(report: RunReport, state: SharedRunState, flags: GlobalFlags): Promise<void> {
	if (flags.json) {
		console.log(JSON.stringify(report, null, 2));
	}
	if (flags.profile !== false) {
		const path = resolve(state.project.rootDir, flags.profile);
		mkdirSync(dirname(path), {
			recursive: true,
		});
		await Bun.write(path, JSON.stringify(toChromeTrace(report)));
		stderrLine(dim(`profile written to ${flags.profile}`));
	}
}

export function printStatus(task: Task, result: TaskResult): void {
	if (result.status === "ok" && !task.persistent) {
		const attempts = result.attempts !== undefined && result.attempts > 1 ? `, ${result.attempts} attempts` : "";
		stderrLine(`${green("✓")} ${task.name} ${dim(`(${result.durationMs}ms${attempts})`)}`);
	} else if (result.status === "failed") {
		stderrLine(`${red("✗")} ${task.name} ${dim(`(${result.durationMs}ms)`)} ${result.error ?? ""}`.trimEnd());
	}
}

function failureMessage(failed: TaskResult[]): string {
	if (failed.length === 1) {
		const one = failed[0] as TaskResult;
		// Worker errors are already prefixed with the task name.
		return one.error ?? `Task "${one.name}" failed.`;
	}
	if (failed.length === 0) {
		return "Run failed.";
	}
	return `${failed.length} tasks failed: ${failed.map((r) => r.name).join(", ")}`;
}

// ---------------------------------------------------------------------------

function printDryRun(
	state: SharedRunState,
	requested: Task[],
	flags: GlobalFlags,
	decisions: ReadonlyMap<string, CacheDecision>,
	affected:
		| {
				base: string;
				kept: string[];
				dropped: string[];
		  }
		| undefined,
): number {
	const requestedNames = new Set(requested.map((t) => t.name));
	const planned = state.planned;
	if (flags.dry === "json") {
		console.log(
			JSON.stringify(
				{
					plan: planned.map((task) => {
						const inactive = task.depEdges.map((edge) => edge.task).filter((dep) => !task.deps.includes(dep));
						return {
							name: task.name,
							requested: requestedNames.has(task.name),
							deps: task.deps,
							...(task.after.length > 0
								? {
										after: task.after,
									}
								: {}),
							...(inactive.length > 0
								? {
										inactiveDeps: inactive,
									}
								: {}),
							persistent: task.persistent,
							hasRun: task.run !== undefined || task.command !== undefined || task.script !== undefined,
							cached: decisions.get(task.name)?.hit === true,
						};
					}),
					...(state.mode !== ""
						? {
								mode: state.mode,
							}
						: {}),
					...(affected !== undefined
						? {
								affected,
							}
						: {}),
				},
				null,
				2,
			),
		);
	} else {
		console.log(dim(`plan (dependencies first)${state.mode !== "" ? ` · mode ${state.mode}` : ""}:`));
		for (const task of planned) {
			const marker = requestedNames.has(task.name) ? "*" : " ";
			const cachedNote = decisions.get(task.name)?.hit === true ? dim(" (cached — would skip)") : "";
			const afterNote = task.after.length > 0 ? dim(` (after ${task.after.join(", ")})`) : "";
			console.log(`  ${marker} ${task.name}${task.persistent ? dim(" (service)") : ""}${afterNote}${cachedNote}`);
		}
		console.log(dim("* requested — nothing was run (--dry)"));
	}
	return EXIT.ok;
}
