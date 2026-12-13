/**
 * Hidden `dobun __complete -- <words...>` endpoint. Prints one candidate per
 * line as `value<TAB>description`. Must never fail loudly and must stay fast —
 * shells call this on every TAB press.
 *
 * Speed: the task list is cached in `.dobun/complete.json`, keyed by the
 * mtimes of every do.ts, package.json and lockfile it was built from, so a
 * Tab usually costs one JSON read instead of importing do.ts (and everything
 * it imports). A run or `ls` refreshes the cache when a source changed.
 */

import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SHELLS } from "~/cli/completion";
import {
	type ArgSpec,
	COMMANDS,
	type CommandSpec,
	FLAGS,
	type FlagSpec,
	flagForToken,
	flagsFor,
	type ValueSource,
} from "~/cli/registry";
import { ensureStateDir } from "~/core/cache";
import { CONFIG_FILENAME, findConfig } from "~/core/config";
import { STATE_DIR } from "~/core/identity";
import type { Project } from "~/core/model";
import { findWorkspaceRoot } from "~/core/workspaces";

const CACHE_VERSION = 2;

interface CachedArg {
	type: string;
	short?: string;
	description?: string;
	choices?: readonly string[];
}

interface CachedTask {
	name: string;
	desc?: string;
	localName: string;
	args: Record<string, CachedArg>;
	positional: readonly string[];
	steps: readonly string[];
}

interface Snapshot {
	version: number;
	/** Project root it was built for (a copied .dobun/ must not answer for another root). */
	root: string;
	/** source path -> mtimeMs at the time of the snapshot */
	sources: Record<string, number>;
	tasks: CachedTask[];
	modes: readonly string[];
	members: string[];
	hooks: string[];
}

/** Root dir and cache file for the project cwd resolves to — without loading anything. */
function locate(): string | undefined {
	const cwd = process.cwd();
	const configPath = findConfig(cwd);
	const ws = findWorkspaceRoot(cwd);
	if (ws !== undefined && (configPath === undefined || dirname(configPath) === ws.rootDir)) {
		return ws.rootDir;
	}
	if (configPath !== undefined) {
		return dirname(configPath);
	}
	let dir = cwd;
	for (;;) {
		if (existsSync(join(dir, "package.json"))) {
			return dir;
		}
		const parent = dirname(dir);
		if (parent === dir) {
			return undefined;
		}
		dir = parent;
	}
}

function cachePath(rootDir: string): string {
	return join(rootDir, STATE_DIR, "complete.json");
}

function mtime(path: string): number | undefined {
	try {
		return statSync(path).mtimeMs;
	} catch {
		return undefined;
	}
}

function snapshotOf(project: Project): Snapshot {
	const sources: Record<string, number> = {};
	for (const path of project.sources) {
		const m = mtime(path);
		if (m !== undefined) {
			sources[path] = m;
		}
	}
	return {
		version: CACHE_VERSION,
		root: project.rootDir,
		sources,
		tasks: [
			...project.tasks.values(),
		]
			.filter((task) => task.kind !== "hook")
			.map((task) => ({
				name: task.name,
				...(task.desc !== undefined
					? {
							desc: task.desc,
						}
					: {}),
				localName: task.localName,
				args: Object.fromEntries(
					Object.entries(task.args).map(([flag, def]) => [
						flag,
						{
							type: def.type,
							...(def.short !== undefined
								? {
										short: def.short,
									}
								: {}),
							...(def.description !== undefined
								? {
										description: def.description,
									}
								: {}),
							...((def.choices ?? def.suggest) !== undefined
								? {
										choices: def.choices ?? def.suggest,
									}
								: {}),
						},
					]),
				),
				positional: task.positional,
				steps: task.steps,
			})),
		modes: project.modes,
		members: (project.members ?? []).map((m) => m.name),
		hooks: [
			...project.hooks.keys(),
		],
	};
}

/**
 * Best-effort write of the completion snapshot (atomic rename; never throws).
 * Skipped while the stored snapshot is still fresh for the same source files,
 * so the file is rewritten only when a do.ts, package.json or lockfile changed.
 */
export function refreshCompletionCache(project: Project): void {
	try {
		const stored = readFresh(project.rootDir);
		if (stored !== undefined && sameSources(stored, project)) {
			return;
		}
		const path = cachePath(project.rootDir);
		ensureStateDir(project.rootDir);
		const tmp = `${path}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify(snapshotOf(project)));
		renameSync(tmp, path);
	} catch {
		// read-only checkout etc. — completion just stays uncached
	}
}

/** The snapshot was built from exactly the files the project now reads. */
function sameSources(snapshot: Snapshot, project: Project): boolean {
	const stored = Object.keys(snapshot.sources);
	const present = project.sources.filter((path) => mtime(path) !== undefined);
	return stored.length === present.length && present.every((path) => snapshot.sources[path] !== undefined);
}

function readFresh(rootDir: string): Snapshot | undefined {
	try {
		const snapshot = JSON.parse(readFileSync(cachePath(rootDir), "utf8")) as Snapshot;
		if (snapshot.version !== CACHE_VERSION || snapshot.root !== rootDir) {
			return undefined;
		}
		const paths = Object.keys(snapshot.sources);
		if (paths.length === 0) {
			return undefined;
		}
		for (const path of paths) {
			if (mtime(path) !== snapshot.sources[path]) {
				return undefined;
			}
		}
		// A do.ts created since the snapshot would not be in its sources.
		if (!paths.some((p) => p.endsWith(CONFIG_FILENAME)) && existsSync(join(rootDir, CONFIG_FILENAME))) {
			return undefined;
		}
		return snapshot;
	} catch {
		return undefined;
	}
}

async function snapshot(): Promise<Snapshot | undefined> {
	const rootDir = locate();
	if (rootDir === undefined) {
		return undefined;
	}
	const cached = readFresh(rootDir);
	if (cached !== undefined) {
		return cached;
	}
	const { loadProjectFromCwd } = await import("~/cli/load");
	const project = await loadProjectFromCwd().catch(() => undefined);
	if (project === undefined) {
		return undefined;
	}
	refreshCompletionCache(project);
	return snapshotOf(project);
}

function namespaces(snap: Snapshot): Map<string, number> {
	const out = new Map<string, number>();
	for (const task of snap.tasks) {
		const colon = task.name.indexOf(":");
		if (colon > 0 && !task.name.includes("#")) {
			const ns = task.name.slice(0, colon);
			out.set(ns, (out.get(ns) ?? 0) + 1);
		}
	}
	return out;
}

/** The task a sequence of words names (`db reset` or `db:reset`), if unambiguous. */
function findTask(
	snap: Snapshot,
	words: readonly string[],
):
	| {
			task: CachedTask;
			used: number;
	  }
	| undefined {
	const byName = (name: string): CachedTask | undefined => {
		const exact = snap.tasks.find((t) => t.name === name);
		if (exact !== undefined) {
			return exact;
		}
		const members = snap.tasks.filter((t) => t.localName === name && t.name.includes("#"));
		return members.length === 1 ? members[0] : undefined;
	};
	const [first, second] = words;
	if (first === undefined) {
		return undefined;
	}
	const direct = byName(first);
	if (direct !== undefined) {
		return {
			task: direct,
			used: 1,
		};
	}
	if (second !== undefined) {
		const joined = byName(`${first}:${second}`);
		if (joined !== undefined) {
			return {
				task: joined,
				used: 2,
			};
		}
	}
	return undefined;
}

/** Every flag the registry declares. */
const ALL_FLAGS = FLAGS as readonly FlagSpec[];

/** Flags whose value is the next word, so that word is not a positional. */
const VALUE_TOKENS: ReadonlySet<string> = new Set(
	ALL_FLAGS.filter((flag) => flag.value === "required").flatMap((flag) => [
		`--${flag.name}`,
		...(flag.short !== undefined
			? [
					`-${flag.short}`,
				]
			: []),
	]),
);

/** Command words a person may type: the registry's words minus hidden entries. */
function commandWords(): CommandSpec[] {
	return (COMMANDS as readonly CommandSpec[]).filter((command) => command.word && command.hidden !== true);
}

/** Commands whose task names are followed by that task's own flags and values. */
function runsTasks(command: string, action: string | undefined): boolean {
	return command === "task" || command === "run" || command === "ci" || (command === "bg" && action === "start");
}

/**
 * Completion candidates for the words of a command line (the last word is
 * the partial being completed), as `value<TAB>description` lines.
 */
export async function completions(words: readonly string[]): Promise<string[]> {
	// `--empty` (before `--`) means the cursor sits on a fresh word — sent by
	// shells that can't pass a literal "" to native commands (PowerShell).
	let raw = [
		...words,
	];
	let cursorOnFreshWord = false;
	if (raw[0] === "--empty") {
		cursorOnFreshWord = true;
		raw = raw.slice(1);
	}
	const args = raw[0] === "--" ? raw.slice(1) : raw;
	if (cursorOnFreshWord) {
		args.push("");
	}
	const current = args.at(-1) ?? "";
	const prior = args.slice(0, -1).filter((w) => w !== "");
	const previous = prior.at(-1);

	const out: string[] = [];
	const seen = new Set<string>();
	const emit = (value: string, desc: string): void => {
		if (value.startsWith(current) && !seen.has(value)) {
			seen.add(value);
			out.push(`${value}\t${desc}`);
		}
	};

	// Positional words, skipping flags and the values of value-taking flags.
	const positionals: string[] = [];
	for (let i = 0; i < prior.length; i++) {
		const word = prior[i] as string;
		if (word.startsWith("-")) {
			if (!word.includes("=") && VALUE_TOKENS.has(word)) {
				i++;
			}
			continue;
		}
		positionals.push(word);
	}

	const first = positionals[0];
	const spec = first === undefined ? undefined : commandWords().find((command) => command.name === first);
	const commandName = spec?.name ?? "task";
	const rest = spec === undefined ? positionals : positionals.slice(1);
	const action = spec?.actions.find((a) => a.name === rest[0]);
	const runs = runsTasks(commandName, action?.name);

	let snap: Snapshot | undefined | null = null;
	const getSnap = async (): Promise<Snapshot | undefined> => {
		if (snap === null) {
			snap = await snapshot();
		}
		return snap;
	};
	const emitTasks = async (): Promise<void> => {
		for (const task of (await getSnap())?.tasks ?? []) {
			emit(task.name, task.desc ?? "");
		}
	};

	/** The task the words after a task-running command name, if any. */
	const taskContext = async (): Promise<
		| {
				task: CachedTask;
				used: number;
				given: number;
		  }
		| undefined
	> => {
		if (!runs) {
			return undefined;
		}
		const taskWords = action !== undefined ? rest.slice(1) : rest;
		const s = await getSnap();
		const found = s === undefined ? undefined : findTask(s, taskWords);
		return found === undefined
			? undefined
			: {
					...found,
					given: taskWords.length - found.used,
				};
	};

	/** The values one registry flag takes. */
	const emitFlagValues = async (flag: FlagSpec, prefix: string): Promise<void> => {
		const fixed = flag.choices ?? flag.suggest;
		if (fixed !== undefined) {
			for (const value of fixed) {
				emit(`${prefix}${value}`, flag.description);
			}
			return;
		}
		if (flag.values === "steps") {
			for (const step of (await taskContext())?.task.steps ?? []) {
				emit(`${prefix}${step.includes("#") ? step.slice(step.indexOf("#") + 1) : step}`, "step");
			}
			return;
		}
		if (flag.values !== undefined) {
			await emitSource(flag.values, prefix);
		}
	};

	/** Candidates for a positional or flag value of a given kind. */
	const emitSource = async (source: ValueSource, prefix = ""): Promise<void> => {
		switch (source) {
			case "tasks":
				for (const task of (await getSnap())?.tasks ?? []) {
					emit(`${prefix}${task.name}`, task.desc ?? "");
				}
				return;
			case "modes":
				for (const mode of (await getSnap())?.modes ?? []) {
					emit(`${prefix}${mode}`, "mode");
				}
				return;
			case "packages":
				for (const member of (await getSnap())?.members ?? []) {
					emit(`${prefix}${member}`, "workspace package");
				}
				return;
			case "shells":
				for (const shell of SHELLS) {
					emit(`${prefix}${shell}`, "shell");
				}
				return;
			case "hooks":
				for (const hook of (await getSnap())?.hooks ?? []) {
					emit(`${prefix}${hook}`, "git hook");
				}
				return;
			case "bg-runs": {
				const dir = join(locate() ?? ".", STATE_DIR, "bg");
				for (const file of existsSync(dir) ? readdirSync(dir) : []) {
					if (file.endsWith(".json")) {
						emit(`${prefix}${file.slice(0, -5)}`, "background run");
					}
				}
				return;
			}
			default:
				// steps need a task; counts, durations, revisions and paths have no list.
				return;
		}
	};

	// `--flag=partial`: the flag's values, written in the same `=` form.
	if (current.startsWith("--") && current.includes("=")) {
		const flag = flagForToken(current, commandName);
		if (flag !== undefined && flag.value !== "none") {
			await emitFlagValues(flag, current.slice(0, current.indexOf("=") + 1));
		}
		return out;
	}

	const context = await taskContext();

	// The value of the flag just before the cursor.
	if (previous?.startsWith("-") && !previous.includes("=")) {
		const taskFlag =
			context === undefined
				? undefined
				: (context.task.args[previous.replace(/^-+/, "")]
					?? Object.values(context.task.args).find((def) => previous === `-${def.short}`));
		if (taskFlag !== undefined) {
			if (taskFlag.type !== "boolean") {
				for (const choice of taskFlag.choices ?? []) {
					emit(choice, taskFlag.description ?? previous);
				}
				return out;
			}
		} else {
			const flag = flagForToken(previous, commandName);
			// After a task name only the runner's `afterTask` flags are the runner's.
			const recognised = flag !== undefined && (context === undefined || flag.afterTask === true);
			if (recognised && flag.value === "required") {
				await emitFlagValues(flag, "");
				return out;
			}
		}
	}

	if (current.startsWith("-")) {
		if (context !== undefined) {
			for (const [name, def] of Object.entries(context.task.args)) {
				emit(`--${name}`, def.description ?? def.choices?.join(" | ") ?? def.type);
			}
			for (const flag of ALL_FLAGS) {
				if (flag.afterTask === true && (flag.values !== "steps" || context.task.steps.length > 0)) {
					emit(`--${flag.name}`, flag.description);
				}
			}
			if (!("help" in context.task.args)) {
				emit("--help", "Show this task's help");
			}
			if (spec !== undefined) {
				for (const flag of flagsFor(spec.name).filter((f) => f.scope !== "global")) {
					emit(`--${flag.name}`, flag.description);
				}
			}
			return out;
		}
		const accepted = flagsFor(commandName);
		// A command's own flags first, then the global ones.
		for (const flag of [
			...accepted.filter((f) => f.scope !== "global"),
			...accepted.filter((f) => f.scope === "global"),
		]) {
			emit(`--${flag.name}`, flag.description);
		}
		return out;
	}

	if (spec === undefined) {
		const s = await getSnap();
		if (first === undefined) {
			await emitTasks();
			for (const [ns, count] of s === undefined ? [] : namespaces(s)) {
				emit(ns, `${count} task${count === 1 ? "" : "s"}`);
			}
			for (const command of commandWords()) {
				emit(command.name, command.description);
			}
			return out;
		}
		if (s === undefined) {
			return out;
		}
		// `dobun db <Tab>`: the namespace's own tasks.
		if (
			positionals.length === 1
			&& namespaces(s).has(first)
			&& findTask(s, [
				first,
			])?.used !== 1
		) {
			emitNamespace(s, first, emit);
			return out;
		}
		if (context !== undefined && context.task.positional.length > 0) {
			emitPositional(context.task, context.given, emit);
			return out;
		}
		await emitTasks();
		return out;
	}

	// A command word: its actions, then its (or its action's) arguments.
	if (spec.actions.length > 0 && rest.length === 0) {
		for (const a of spec.actions) {
			emit(a.name, a.description);
		}
		if (spec.args.length === 0) {
			return out;
		}
	}
	if (spec.actions.length > 0 && rest.length > 0 && action === undefined && spec.args.length === 0) {
		return out;
	}
	const argSpecs = action?.args ?? spec.args;
	const given = action !== undefined ? rest.slice(1) : rest;
	await emitArgs(argSpecs, given, runs, context, {
		emit,
		emitTasks,
		emitSource,
		getSnap,
	});
	return out;
}

interface Emitters {
	emit: (value: string, desc: string) => void;
	emitTasks: () => Promise<void>;
	emitSource: (source: ValueSource) => Promise<void>;
	getSnap: () => Promise<Snapshot | undefined>;
}

/** Candidates for the next positional of a command or action. */
async function emitArgs(
	argSpecs: readonly ArgSpec[],
	given: readonly string[],
	runs: boolean,
	context:
		| {
				task: CachedTask;
				used: number;
				given: number;
		  }
		| undefined,
	{ emit, emitTasks, emitSource, getSnap }: Emitters,
): Promise<void> {
	const last = argSpecs.at(-1);
	if (last === undefined) {
		return;
	}
	const arg = argSpecs[Math.min(given.length, argSpecs.length - 1)] as ArgSpec;
	if (arg.values !== "tasks") {
		if (given.length < argSpecs.length || last.variadic) {
			await emitSource(arg.values);
		}
		return;
	}
	// Task words: `db reset` and `db:reset` both name one task.
	if (given.length === 0) {
		await emitTasks();
		return;
	}
	const snap = await getSnap();
	if (snap === undefined) {
		return;
	}
	const found = context ?? findTask(snap, given);
	if (found !== undefined) {
		if (runs && found.task.positional.length > 0) {
			emitPositional(found.task, given.length - found.used, emit);
		} else if (arg.variadic) {
			await emitTasks();
		}
		return;
	}
	// `run db <Tab>`: a namespace's tasks, for commands that join `db reset` into one task.
	if (runs && given.length === 1 && namespaces(snap).has(given[0] as string)) {
		emitNamespace(snap, given[0] as string, emit);
		return;
	}
	if (arg.variadic) {
		await emitTasks();
	}
}

function emitNamespace(snap: Snapshot, ns: string, emit: (value: string, desc: string) => void): void {
	for (const task of snap.tasks) {
		if (task.name.startsWith(`${ns}:`)) {
			emit(task.name.slice(ns.length + 1), task.desc ?? "");
		}
	}
}

export async function completeCommand(words: string[]): Promise<number> {
	try {
		const lines = await completions(words);
		if (lines.length > 0) {
			console.log(lines.join("\n"));
		}
	} catch {
		// Completions are best-effort; stay silent.
	}
	return 0;
}

function emitPositional(task: CachedTask, given: number, emit: (value: string, desc: string) => void): void {
	const index = Math.min(given, task.positional.length - 1);
	const flag = task.positional[index] as string;
	const def = task.args[flag];
	if (def === undefined || (given >= task.positional.length && def.type !== "array")) {
		return;
	}
	for (const choice of def.choices ?? []) {
		emit(choice, def.description ?? flag);
	}
}
