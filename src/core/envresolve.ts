/**
 * Env cascade resolution with per-key provenance, plus validation for tasks
 * that declare `env` (a Standard Schema or a list of key names).
 *
 * Cascade (lowest to highest precedence), matching Bun's loader:
 *   .env -> .env.{NODE_ENV} -> .env.local -> .env.{NODE_ENV}.local -> process
 * `.env.local` is skipped when NODE_ENV=test. When the project declares
 * modes, the active --mode takes NODE_ENV's place in the file names. A task's
 * `envFiles` layer on top (each file, then its `.<mode>` variant); the
 * process env still wins over every file.
 *
 * `$VAR` expands against final values (`expandFinal`): the process env
 * first, then the value the file stack finally gives that key, whichever
 * file or line sets it. Bun (1.4.5) agrees for a reference to an earlier
 * line, a later line or a higher-precedence file, so forward references work
 * in both. It differs in three quirks, where dobun keeps the final value:
 * a chain of forward references in one file stops at the next key's raw
 * text, a higher file that refers to a lower one (`.env.prod` using `.env`'s
 * `$DOMAIN`) gets an empty string, and a cycle keeps raw `$` text.
 * `loadLikeBun` replays Bun's exact algorithm, used only to tell what Bun
 * preloaded.
 *
 * "Process env" means what the shell exported, not what Bun loaded: the bin
 * runs under `#!/usr/bin/env bun`, so Bun copies `.env` (and its NODE_ENV
 * variants) into process.env before any code runs. Those keys are dropped
 * from the process layer first (`withoutBunPreload`); otherwise `--mode prod`
 * would get the dev value of every key that `.env` and `.env.prod` share.
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { type EnvFileEntry, expandValue, parseEnvFile } from "~/core/envfile";
import { DobunError } from "~/core/errors";
import type { Task } from "~/core/model";
import type { StandardSchemaV1 } from "~/types";

export interface ResolvedKey {
	value: string;
	/** File (relative name) or "process" that supplied the winning value. */
	source: string;
	/** Sources that were overridden, lowest first. */
	overrides: string[];
}

export interface ResolvedEnv {
	/** Full merged environment: process.env over the dotenv cascade. */
	env: Record<string, string | undefined>;
	/** Provenance for keys that came from dotenv files or were shadowed. */
	keys: Map<string, ResolvedKey>;
	/** Cascade files that existed and were loaded, lowest precedence first. */
	loadedFiles: string[];
	/** Absolute paths of `loadedFiles`, in the same order. */
	filePaths: string[];
	/** Values from files only (no process env), for layering task env files. */
	fileValues: Record<string, string>;
	/**
	 * The process env the files were resolved against (it wins over every
	 * file), without the keys Bun preloaded from env files.
	 */
	processEnv: Record<string, string | undefined>;
	/** Keys Bun had preloaded from env files, dropped from the process layer (names only). */
	preloaded: readonly string[];
}

/** One env file in a stack: its display name, absolute path and parsed entries. */
interface StackFile {
	name: string;
	path: string;
	entries: Map<string, EnvFileEntry>;
}

export function cascadeFileNames(nodeEnv: string, skipLocal = nodeEnv === "test"): string[] {
	const files = [
		".env",
		`.env.${nodeEnv}`,
	];
	if (!skipLocal) {
		files.push(".env.local");
	}
	files.push(`.env.${nodeEnv}.local`);
	return files;
}

/**
 * The env files Bun itself loads at startup, in load order. Bun knows three
 * environments: NODE_ENV "production" and "test" pick their own files, and
 * anything else (unset included) means "development".
 */
export function bunEnvFileNames(nodeEnv: string | undefined): string[] {
	const name = nodeEnv === "production" || nodeEnv === "test" ? nodeEnv : "development";
	return cascadeFileNames(name);
}

/** Read the files that exist, lowest precedence first. */
function readStack(
	files: readonly {
		name: string;
		path: string;
	}[],
): StackFile[] {
	const stack: StackFile[] = [];
	for (const file of files) {
		if (!existsSync(file.path)) {
			continue;
		}
		stack.push({
			...file,
			entries: parseEnvFile(readFileSync(file.path, "utf8")),
		});
	}
	return stack;
}

/**
 * The value each file key gets, computed as Bun's loader does (verified
 * against Bun 1.4.5): walk the files from the highest precedence down; a file
 * adds only keys no higher file set; once a file is read, its new keys expand
 * in file order and in place, against the process env first and then the
 * file values so far. So a key later in the same file contributes its raw
 * value, and a key from a higher file its final value.
 *
 * Keys the process env defines get a file value too, but every lookup
 * prefers the process value, exactly as Bun never lets a file value replace
 * one.
 */
export function loadLikeBun(
	stack: readonly {
		entries: ReadonlyMap<string, EnvFileEntry>;
	}[],
	processEnv: Readonly<Record<string, string | undefined>>,
): Map<string, string> {
	const values = new Map<string, string>();
	const lookup = (name: string): string | undefined => processEnv[name] ?? values.get(name);
	for (let i = stack.length - 1; i >= 0; i--) {
		const added: string[] = [];
		for (const [key, entry] of (stack[i] as StackFile).entries) {
			if (!values.has(key)) {
				values.set(key, entry.value);
				added.push(key);
			}
		}
		for (const key of added) {
			values.set(key, expandValue(values.get(key) as string, lookup));
		}
	}
	return values;
}

/**
 * The file value of every key in a stack (lowest first): its winning raw
 * value, with each `$VAR` replaced by the process value or else the final file
 * value of VAR, resolved recursively. A reference that closes a cycle is
 * empty, like an unset variable.
 */
export function expandFinal(
	stack: readonly {
		entries: ReadonlyMap<string, EnvFileEntry>;
	}[],
	processEnv: Readonly<Record<string, string | undefined>>,
): Map<string, string> {
	const raw = new Map<string, string>();
	for (const file of stack) {
		for (const [key, entry] of file.entries) {
			raw.set(key, entry.value);
		}
	}
	const done = new Map<string, string>();
	const visiting = new Set<string>();
	const fileValue = (key: string): string | undefined => {
		const known = done.get(key);
		if (known !== undefined) {
			return known;
		}
		const text = raw.get(key);
		if (text === undefined || visiting.has(key)) {
			return undefined;
		}
		visiting.add(key);
		const value = expandValue(text, (name) => processEnv[name] ?? fileValue(name));
		visiting.delete(key);
		done.set(key, value);
		return value;
	};
	for (const key of raw.keys()) {
		fileValue(key);
	}
	return done;
}

/** Resolve a stack of files (lowest first) against `processEnv`, with provenance. */
function resolveStack(
	stack: readonly StackFile[],
	processEnv: Record<string, string | undefined>,
	preloaded: readonly string[],
): ResolvedEnv {
	const values = expandFinal(stack, processEnv);
	const keys = new Map<string, ResolvedKey>();
	const fileValues: Record<string, string> = {};
	for (const [key, value] of values) {
		const sources = stack.filter((file) => file.entries.has(key)).map((file) => file.name);
		const fileSource = sources.at(-1) as string;
		const fromProcess = processEnv[key];
		keys.set(
			key,
			fromProcess !== undefined && fromProcess !== value
				? {
						value: fromProcess,
						source: "process",
						overrides: sources,
					}
				: {
						value,
						source: fileSource,
						overrides: sources.slice(0, -1),
					},
		);
		fileValues[key] = value;
	}
	return {
		env: {
			...fileValues,
			...processEnv,
		},
		keys,
		loadedFiles: stack.map((file) => file.name),
		filePaths: stack.map((file) => file.path),
		fileValues,
		processEnv,
		preloaded,
	};
}

/**
 * Keys Bun preloaded into `processEnv` from the env files in `launchDir`.
 * A key counts when one of those files defines it and its current value is
 * exactly what Bun produced from the files.
 *
 * Bun computed those values against the shell's own env, which is what this
 * function works out: it starts from the keys no file defines, replays Bun's
 * loader, and treats a file key whose current value differs from the replay
 * as exported by the shell (Bun never overwrites an export). A mismatch that
 * refers to another mismatched key may be caused by it, so each round adds
 * only the mismatches that refer to none, then replays again.
 *
 * The one case this cannot tell apart is a shell export equal to the file
 * value; it is dropped, and the file supplies the same value unless a mode
 * file overrides it.
 */
export function bunPreloadedKeys(
	launchDir: string,
	processEnv: Readonly<Record<string, string | undefined>>,
): string[] {
	const chosen = preloadedFrom(bunStack(launchDir, processEnv.NODE_ENV), processEnv);
	// Bun picks its files from the shell's NODE_ENV, before it reads any of
	// them (verified against Bun 1.4.5). A NODE_ENV that a file set was not
	// there when Bun chose, so Bun loaded the "development" files. When
	// NODE_ENV itself looks preloaded, the reading that explains more keys
	// wins: a shell that exported the file's own NODE_ENV value is
	// indistinguishable by that key alone.
	if (processEnv.NODE_ENV !== undefined) {
		const unset = preloadedFrom(bunStack(launchDir, undefined), processEnv);
		if (unset.includes("NODE_ENV") && unset.length > chosen.length) {
			return unset;
		}
	}
	return chosen;
}

/** The env files Bun loads from `launchDir` for this NODE_ENV, read. */
function bunStack(launchDir: string, nodeEnv: string | undefined): StackFile[] {
	return readStack(
		bunEnvFileNames(nodeEnv).map((name) => ({
			name,
			path: join(launchDir, name),
		})),
	);
}

/** `bunPreloadedKeys` for one stack of Bun's env files. */
function preloadedFrom(
	stack: readonly StackFile[],
	processEnv: Readonly<Record<string, string | undefined>>,
): string[] {
	if (stack.length === 0) {
		return [];
	}
	const refs = new Map<string, Set<string>>();
	for (const file of stack) {
		for (const [key, entry] of file.entries) {
			const set = refs.get(key) ?? new Set<string>();
			for (const name of referencedNames(entry.value)) {
				set.add(name);
			}
			refs.set(key, set);
		}
	}
	const shell: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(processEnv)) {
		if (!refs.has(key)) {
			shell[key] = value;
		}
	}
	for (;;) {
		const replay = loadLikeBun(stack, shell);
		const mismatched = new Set<string>();
		for (const key of refs.keys()) {
			const current = processEnv[key];
			if (current !== undefined && shell[key] === undefined && current !== replay.get(key)) {
				mismatched.add(key);
			}
		}
		if (mismatched.size === 0) {
			const keys: string[] = [];
			for (const key of refs.keys()) {
				if (processEnv[key] !== undefined && shell[key] === undefined) {
					keys.push(key);
				}
			}
			return keys;
		}
		const independent = [
			...mismatched,
		].filter(
			(key) =>
				![
					...(refs.get(key) ?? []),
				].some((name) => name !== key && mismatched.has(name)),
		);
		for (const key of independent.length > 0 ? independent : mismatched) {
			shell[key] = processEnv[key];
		}
	}
}

/** Names a raw value refers to with `$NAME` or `${NAME}` (an escaped `\$` refers to nothing). */
function referencedNames(text: string): string[] {
	const names: string[] = [];
	for (const match of text.matchAll(/\\\$|\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g)) {
		const name = match[1] ?? match[2];
		if (name !== undefined) {
			names.push(name);
		}
	}
	return names;
}

/** A copy of `processEnv` without the keys Bun preloaded from `launchDir`'s env files. */
export function withoutBunPreload(
	processEnv: Readonly<Record<string, string | undefined>>,
	launchDir: string,
): {
	env: Record<string, string | undefined>;
	preloaded: string[];
} {
	const preloaded = bunPreloadedKeys(launchDir, processEnv);
	const env: Record<string, string | undefined> = {
		...processEnv,
	};
	for (const key of preloaded) {
		delete env[key];
	}
	return {
		env,
		preloaded,
	};
}

let preloadDropped = false;

/**
 * Remove the keys Bun preloaded from the launch directory's env files from
 * `process.env`, once per process. The runner calls this before it imports
 * any do.ts, so module-scope code never sees a `.env` value that the active
 * mode would replace: the mode is only known once do.ts has loaded, and the
 * cascade for it is applied to `process.env` after that (`prepareEnv`).
 * Never call it in the worker: Bun preloads nothing there (`--no-env-file`),
 * and its env is already the task's.
 */
export function dropBunPreload(launchDir: string = process.cwd()): void {
	if (preloadDropped) {
		return;
	}
	preloadDropped = true;
	for (const key of bunPreloadedKeys(launchDir, process.env)) {
		delete process.env[key];
	}
}

/**
 * Resolve the cascade for `rootDir`. `launchDir` is where the runner was
 * started (Bun preloads env files from there, not from the do.ts directory).
 */
export function resolveEnv(
	rootDir: string,
	rawProcessEnv: Record<string, string | undefined> = process.env,
	mode?: string,
	launchDir: string = process.cwd(),
): ResolvedEnv {
	const { env: processEnv, preloaded } = withoutBunPreload(rawProcessEnv, launchDir);
	const nodeEnv = processEnv.NODE_ENV ?? "development";
	const envName = mode !== undefined && mode !== "" ? mode : nodeEnv;
	const stack = readStack(
		cascadeFileNames(envName, nodeEnv === "test").map((name) => ({
			name,
			path: join(rootDir, name),
		})),
	);
	return resolveStack(stack, processEnv, preloaded);
}

/**
 * Layer a task's own env files over a resolved cascade: `.env.platform` then
 * `.env.platform.<mode>`. Missing files are skipped. Provenance names are
 * relative to `rootDir`. The whole stack is resolved again, so every `$VAR`
 * sees the value the task finally gets, including one a task file sets.
 */
export function layerEnvFiles(base: ResolvedEnv, files: readonly string[], mode: string, rootDir: string): ResolvedEnv {
	if (files.length === 0) {
		return base;
	}
	const paths = files.flatMap((file) =>
		mode === ""
			? [
					file,
				]
			: [
					file,
					`${file}.${mode}`,
				],
	);
	const stack = readStack([
		...base.loadedFiles.map((name, i) => ({
			name,
			path: base.filePaths[i] as string,
		})),
		...paths.map((path) => ({
			name: relative(rootDir, path).replaceAll("\\", "/") || basename(path),
			path,
		})),
	]);
	return resolveStack(stack, base.processEnv, base.preloaded);
}

export interface EnvIssue {
	task: string;
	path: string;
	message: string;
}

/**
 * Check one task's declared env against the merged env. A schema's output, or
 * for a key list exactly those keys (each must be set and non-empty), becomes
 * the value; with neither, the whole env. Issues name keys, never values.
 */
export async function validateTaskEnv(
	task: Pick<Task, "name" | "env" | "envKeys">,
	env: Record<string, string | undefined>,
): Promise<{
	value?: unknown;
	issues: EnvIssue[];
}> {
	if (task.envKeys !== undefined) {
		const value: Record<string, string> = {};
		const issues: EnvIssue[] = [];
		for (const key of task.envKeys) {
			const found = env[key];
			if (found === undefined || found === "") {
				issues.push({
					task: task.name,
					path: key,
					message: found === undefined ? "not set" : "empty",
				});
			} else {
				value[key] = found;
			}
		}
		return issues.length > 0
			? {
					issues,
				}
			: {
					value,
					issues,
				};
	}
	const schema = task.env;
	if (!schema) {
		return {
			value: env,
			issues: [],
		};
	}
	const result = await (schema as StandardSchemaV1)["~standard"].validate(env);
	if (result.issues === undefined) {
		return {
			value: result.value,
			issues: [],
		};
	}
	return {
		issues: result.issues.map((issue) => ({
			task: task.name,
			path: (issue.path ?? [])
				.map((segment) =>
					String(typeof segment === "object" && segment !== null && "key" in segment ? segment.key : segment),
				)
				.join("."),
			message: issue.message,
		})),
	};
}

/**
 * Validate every task's declared env in the run set before anything spawns.
 * Throws a single DobunError aggregating all issues.
 */
export async function validateAll(
	tasks: Task[],
	envFor: (task: Task) => Record<string, string | undefined>,
): Promise<Map<string, unknown>> {
	const outputs = new Map<string, unknown>();
	const issues: EnvIssue[] = [];
	for (const task of tasks) {
		const result = await validateTaskEnv(task, envFor(task));
		if (result.issues.length > 0) {
			issues.push(...result.issues);
		} else {
			outputs.set(task.name, result.value);
		}
	}
	if (issues.length > 0) {
		const lines = issues.map((i) => `  ${i.task}: ${i.path === "" ? "" : `${i.path} — `}${i.message}`);
		throw new DobunError("env-invalid", `Environment validation failed:\n${lines.join("\n")}`, {
			issues,
		});
	}
	return outputs;
}
