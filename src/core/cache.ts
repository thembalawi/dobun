/**
 * Fingerprint cache: skip a task when nothing it depends on has changed.
 *
 * fingerprint = hash(version, component hashes, sorted input content digests)
 * where the named components cover the task definition (incl. run body text
 * and a script task's command text), the mode, the env, args + rest, dep
 * fingerprints, and dep data outputs. The env is the schema output when `env`
 * is a schema, the listed keys when it is a list, and otherwise the keys the
 * env files define; never the rest of the process env.
 *
 * Component hashes, the mode and one digest per env key are persisted in the
 * manifest so `dobun explain` can name exactly what changed (env key names,
 * never values). Inputs are the file set of `expand` (git-aware, see globs).
 * Content hashing uses an mtime+size fast path per file. State lives in
 * .dobun/cache/ at the repo root.
 *
 * After a successful run the task's declared output files and its log are
 * stored next to the manifest (latest run only), so a hit whose outputs were
 * deleted restores them instead of re-running, and replays the log.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { layerEnvFiles, type ResolvedEnv, resolveEnv } from "~/core/envresolve";
import { allPatternsMatchSomething, expand, expandOnDisk } from "~/core/globs";
import { ENV_PREFIX, STATE_DIR } from "~/core/identity";
import { debugLog, stderrLine } from "~/core/logger";
import type { Task } from "~/core/model";

const CACHE_VERSION = 4;

/** Stored outputs above this total are not kept (the task just re-runs when they go missing). */
const MAX_STORED_BYTES = 256 * 1024 * 1024;
/** Replayed log lines kept per task. */
export const MAX_LOG_LINES = 2000;

interface FileEntry {
	m: number; // mtimeMs
	s: number; // size
	h: string; // content hash
}

/** Named fingerprint components — the diagnosable "why did this miss" units. */
export interface ComponentHashes {
	def: string;
	mode: string;
	env: string;
	args: string;
	rest: string;
	deps: string;
	depOutputs: string;
}

interface Manifest {
	version: number;
	fingerprint: string;
	components: ComponentHashes;
	/** Mode of the cached run ("" when the project declares none). */
	mode: string;
	/** One digest per env key in the fingerprint, so a miss can name the keys. */
	envDigests: Record<string, string>;
	files: Record<string, FileEntry>;
	/** JSON data output of the last successful run (replayed on a hit). */
	output?: unknown;
	/** Output files (relative to the task cwd) copied into the store by the last run. */
	stored?: string[];
	/** Log lines of the last piped run, replayed on a hit (a foreground run captures none). */
	log?: string[];
}

export interface CacheDecision {
	/** True when the task can be skipped. */
	hit: boolean;
	/** Fingerprint to store after a successful run. */
	fingerprint: string;
	components: ComponentHashes;
	/** Mode the fingerprint was computed for. */
	mode: string;
	/** One digest per env key in the fingerprint. */
	envDigests: Record<string, string>;
	files: Record<string, FileEntry>;
	/** Data output persisted by the previous run (defined only on a hit). */
	previousOutput: unknown;
	/** Log lines of the previous run (hits only). */
	previousLog?: string[];
	/** True when this hit restored missing outputs from the store. */
	restored?: boolean;
}

/**
 * Why a task would run again. Values never appear here: env reasons carry key
 * names only, so `explain --json` can be shared without leaking a secret.
 */
export type MissReason =
	| {
			kind: "no-manifest";
	  }
	| {
			kind: "forced";
	  }
	| {
			kind: "def-changed";
	  }
	| {
			kind: "mode-changed";
			/** Mode of the cached run ("" when the project declares none). */
			previous: string;
			current: string;
	  }
	| {
			kind: "env-changed";
			/** Names of the env keys whose value changed, when the manifest records them per key. */
			keys?: readonly string[];
	  }
	| {
			kind: "args-changed";
	  }
	| {
			kind: "rest-changed";
	  }
	| {
			kind: "deps-changed";
	  }
	| {
			kind: "dep-outputs-changed";
	  }
	| {
			kind: "inputs-changed";
			added: string[];
			removed: string[];
			modified: string[];
	  }
	| {
			kind: "outputs-missing";
	  };

export interface CacheDiagnosis extends CacheDecision {
	reasons: MissReason[];
}

function hashText(text: string): string {
	return Bun.hash.xxHash64(text).toString(16);
}

async function hashFile(path: string): Promise<string> {
	const buffer = await Bun.file(path).arrayBuffer();
	return Bun.hash.xxHash64(buffer).toString(16);
}

function cacheDir(rootDir: string): string {
	return join(rootDir, STATE_DIR, "cache");
}

/**
 * Create the state directory (and `sub` inside it) with a `.gitignore` of
 * `*`, so the project never has to ignore it. Throws what mkdir throws.
 */
export function ensureStateDir(rootDir: string, sub?: string): string {
	const state = join(rootDir, STATE_DIR);
	mkdirSync(state, {
		recursive: true,
	});
	const ignore = join(state, ".gitignore");
	if (!existsSync(ignore)) {
		writeFileSync(ignore, "*\n");
	}
	if (sub === undefined) {
		return state;
	}
	const dir = join(state, sub);
	mkdirSync(dir, {
		recursive: true,
	});
	return dir;
}

function manifestPath(rootDir: string, taskName: string): string {
	return join(cacheDir(rootDir), `${hashText(taskName)}.json`);
}

function storeDir(rootDir: string, taskName: string): string {
	return join(cacheDir(rootDir), hashText(taskName));
}

/** Whether every stored output file is still in the store. */
function storeComplete(rootDir: string, task: Task, stored: readonly string[] | undefined): boolean {
	if (stored === undefined || stored.length === 0) {
		return false;
	}
	const dir = storeDir(rootDir, task.name);
	return stored.every((rel) => existsSync(join(dir, rel)));
}

/** Copy stored outputs back into place. True only when every stored file came back. */
function restoreOutputs(rootDir: string, task: Task, stored: readonly string[]): boolean {
	const dir = storeDir(rootDir, task.name);
	try {
		for (const rel of stored) {
			const from = join(dir, rel);
			if (!existsSync(from)) {
				return false;
			}
		}
		for (const rel of stored) {
			const to = join(task.cwd, rel);
			mkdirSync(dirname(to), {
				recursive: true,
			});
			copyFileSync(join(dir, rel), to);
		}
		return true;
	} catch {
		return false;
	}
}

/** Replace the task's stored outputs with the current ones. Returns what was stored. */
async function storeOutputs(rootDir: string, task: Task): Promise<string[] | undefined> {
	if (task.outputs.length === 0) {
		return undefined;
	}
	const dir = storeDir(rootDir, task.name);
	rmSync(dir, {
		recursive: true,
		force: true,
	});
	const files = await expandOnDisk(task.outputs, task.cwd);
	let total = 0;
	for (const rel of files) {
		total += statSync(join(task.cwd, rel)).size;
	}
	if (total > MAX_STORED_BYTES) {
		debugLog(`cache: outputs of ${task.name} too large to store (${total} bytes)`);
		return undefined;
	}
	for (const rel of files) {
		const to = join(dir, rel);
		mkdirSync(dirname(to), {
			recursive: true,
		});
		copyFileSync(join(task.cwd, rel), to);
	}
	return files;
}

async function readManifest(rootDir: string, taskName: string): Promise<Manifest | undefined> {
	try {
		const manifest = (await Bun.file(manifestPath(rootDir, taskName)).json()) as Manifest;
		return manifest.version === CACHE_VERSION ? manifest : undefined;
	} catch {
		return undefined;
	}
}

/** A task participates in caching iff it declares inputs, has a body, and is not a service. */
export function cacheable(task: Task): boolean {
	return (
		task.inputs.length > 0
		&& !task.persistent
		&& (task.run !== undefined || task.command !== undefined || task.script !== undefined)
	);
}

export interface FingerprintInputs {
	/** The validated env schema output (tasks whose `env` is a schema). */
	envOutput: unknown;
	/** Active mode; defaults to the run's `DOBUN_MODE` ("" when unset). */
	mode?: string;
	/**
	 * The task's resolved env (cascade plus its env files). Defaults to the
	 * cascade resolved again from the process env, which the run has already
	 * merged the files into.
	 */
	resolvedEnv?: ResolvedEnv;
	args: Record<string, unknown>;
	rest: string[];
	/** Fingerprints of this task's dependencies (topo order guarantees presence). */
	depFingerprints: readonly string[];
	/** JSON-stringified dep data outputs, aligned with depFingerprints. */
	depOutputs: readonly string[];
}

interface Computed {
	fingerprint: string;
	components: ComponentHashes;
	mode: string;
	envDigests: Record<string, string>;
	files: Record<string, FileEntry>;
}

function modeOf(inputs: FingerprintInputs): string {
	return inputs.mode ?? process.env[`${ENV_PREFIX}MODE`] ?? "";
}

/** The task's env as the run resolved it: cascade for the mode, then the task's env files. */
function taskEnvOf(rootDir: string, task: Task, inputs: FingerprintInputs, mode: string): ResolvedEnv {
	if (inputs.resolvedEnv !== undefined) {
		return inputs.resolvedEnv;
	}
	return layerEnvFiles(resolveEnv(rootDir, process.env, mode === "" ? undefined : mode), task.envFiles, mode, rootDir);
}

/**
 * The env that belongs in the fingerprint, by key: the schema output when
 * `env` is a schema, the listed keys when it is a list (`env: []` is none),
 * otherwise every key the env files define, at the value the task gets.
 */
function envMaterial(rootDir: string, task: Task, inputs: FingerprintInputs, mode: string): Record<string, unknown> {
	if (task.env !== undefined) {
		const output = inputs.envOutput;
		return typeof output === "object" && output !== null && !Array.isArray(output)
			? {
					...(output as Record<string, unknown>),
				}
			: {
					"": output ?? null,
				};
	}
	const resolved = taskEnvOf(rootDir, task, inputs, mode);
	const names = task.envKeys ?? [
		...resolved.keys.keys(),
	];
	const material: Record<string, unknown> = {};
	for (const name of [
		...names,
	].sort()) {
		material[name] = resolved.env[name] ?? null;
	}
	return material;
}

/**
 * The command text of a script task, with the pre/post scripts `bun run`
 * also runs, from the package.json in its directory. Null for other tasks.
 */
function scriptText(task: Task): string[] | null {
	if (task.script === undefined) {
		return null;
	}
	for (const pkgPath of [
		join(task.cwd, "package.json"),
		join(dirname(task.sourceConfig), "package.json"),
	]) {
		try {
			const scripts = (
				JSON.parse(readFileSync(pkgPath, "utf8")) as {
					scripts?: Record<string, unknown>;
				}
			).scripts;
			const main = scripts?.[task.script];
			if (typeof main === "string") {
				return [
					`pre${task.script}`,
					task.script,
					`post${task.script}`,
				].map((name) => (typeof scripts?.[name] === "string" ? (scripts[name] as string) : ""));
			}
		} catch {
			// no readable package.json here; try the next
		}
	}
	return null;
}

async function computeFingerprint(
	rootDir: string,
	task: Task,
	inputs: FingerprintInputs,
	previous: Manifest | undefined,
): Promise<Computed> {
	const files: Record<string, FileEntry> = {};
	const digests: string[] = [];
	// A predecessor may have just written new (untracked) input files.
	const fresh = task.deps.length > 0 || task.after.length > 0;

	for (const relPath of await expand(task.inputs, task.cwd, {
		fresh,
	})) {
		const absPath = join(task.cwd, relPath);
		let stat: ReturnType<typeof statSync>;
		try {
			stat = statSync(absPath);
		} catch {
			continue; // deleted between scan and stat
		}
		const prior = previous?.files[relPath];
		let entry: FileEntry;
		if (prior !== undefined && prior.m === stat.mtimeMs && prior.s === stat.size) {
			entry = prior;
		} else {
			try {
				entry = {
					m: stat.mtimeMs,
					s: stat.size,
					h: await hashFile(absPath),
				};
			} catch {
				continue; // deleted/locked between stat and read — treat like the stat race
			}
		}
		files[relPath] = entry;
		digests.push(`${relPath} ${entry.h}`);
	}

	const defText = JSON.stringify({
		name: task.name,
		deps: task.deps,
		inputs: task.inputs,
		outputs: task.outputs,
		cwd: task.cwd,
		run: task.run?.toString() ?? "",
		command: task.command ?? null,
		script: task.script ?? null,
		scriptText: scriptText(task),
	});
	const mode = modeOf(inputs);
	const env = envMaterial(rootDir, task, inputs, mode);
	const envDigests: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		envDigests[key] = hashText(
			JSON.stringify([
				key,
				value,
			]),
		);
	}
	const components: ComponentHashes = {
		def: hashText(defText),
		mode: hashText(mode),
		env: hashText(JSON.stringify(envDigests)),
		args: hashText(JSON.stringify(inputs.args)),
		rest: hashText(JSON.stringify(inputs.rest)),
		deps: hashText(inputs.depFingerprints.join("\n")),
		depOutputs: hashText(inputs.depOutputs.join("\n")),
	};
	// JSON-encode the pre-image: every part is unambiguously delimited, so no
	// crafted filename or hash prefix can collide two different states into
	// the same fingerprint (join("") had constructible collisions).
	const fingerprint = hashText(
		JSON.stringify([
			CACHE_VERSION,
			components,
			digests,
		]),
	);
	return {
		fingerprint,
		components,
		mode,
		envDigests,
		files,
	};
}

/**
 * Compute the current fingerprint and decide hit/miss. `previous` manifests'
 * mtime+size fast path avoids re-hashing unchanged files.
 */
export async function checkCache(
	rootDir: string,
	task: Task,
	inputs: FingerprintInputs,
	force: boolean,
	/** Copy missing outputs back from the store (false for previews like --dry). */
	restore = true,
): Promise<CacheDecision> {
	const previous = force ? undefined : await readManifest(rootDir, task.name);
	const current = await computeFingerprint(rootDir, task, inputs, previous);

	let hit = previous !== undefined && previous.fingerprint === current.fingerprint;
	let restored = false;
	if (hit && task.outputs.length > 0 && !(await allPatternsMatchSomething(task.outputs, task.cwd))) {
		const stored = previous?.stored;
		if (
			stored !== undefined
			&& storeComplete(rootDir, task, stored)
			&& (!restore || restoreOutputs(rootDir, task, stored))
		) {
			restored = true;
		} else {
			hit = false;
			debugLog(`cache: outputs missing for ${task.name}`);
		}
	}
	return {
		hit,
		fingerprint: current.fingerprint,
		components: current.components,
		mode: current.mode,
		envDigests: current.envDigests,
		files: current.files,
		previousOutput: hit ? previous?.output : undefined,
		...(hit && previous?.log !== undefined
			? {
					previousLog: previous.log,
				}
			: {}),
		...(restored
			? {
					restored,
				}
			: {}),
	};
}

/**
 * Like checkCache, but explains a miss: reads the manifest even under --force
 * and names every changed component. Used by `dobun explain`; the run path
 * stays on the leaner checkCache.
 */
export async function diagnoseCache(
	rootDir: string,
	task: Task,
	inputs: FingerprintInputs,
	force: boolean,
): Promise<CacheDiagnosis> {
	const previous = await readManifest(rootDir, task.name);
	const current = await computeFingerprint(rootDir, task, inputs, previous);
	const reasons: MissReason[] = [];

	if (force) {
		reasons.push({
			kind: "forced",
		});
	}
	if (previous === undefined) {
		reasons.push({
			kind: "no-manifest",
		});
	} else {
		if (previous.components.def !== current.components.def) {
			reasons.push({
				kind: "def-changed",
			});
		}
		if (previous.components.mode !== current.components.mode) {
			reasons.push({
				kind: "mode-changed",
				previous: previous.mode,
				current: current.mode,
			});
		}
		if (previous.components.env !== current.components.env) {
			const keys = changedKeys(previous.envDigests, current.envDigests);
			reasons.push(
				keys.length > 0
					? {
							kind: "env-changed",
							keys,
						}
					: {
							kind: "env-changed",
						},
			);
		}
		for (const key of [
			"args",
			"rest",
			"deps",
			"depOutputs",
		] as const) {
			if (previous.components[key] !== current.components[key]) {
				reasons.push({
					kind:
						key === "depOutputs"
							? "dep-outputs-changed"
							: (`${key}-changed` as "args-changed" | "rest-changed" | "deps-changed"),
				});
			}
		}
		const added: string[] = [];
		const removed: string[] = [];
		const modified: string[] = [];
		for (const [rel, entry] of Object.entries(current.files)) {
			const prior = previous.files[rel];
			if (prior === undefined) {
				added.push(rel);
			} else if (prior.h !== entry.h) {
				modified.push(rel);
			}
		}
		for (const rel of Object.keys(previous.files)) {
			if (current.files[rel] === undefined) {
				removed.push(rel);
			}
		}
		if (added.length > 0 || removed.length > 0 || modified.length > 0) {
			reasons.push({
				kind: "inputs-changed",
				added,
				removed,
				modified,
			});
		}
	}

	let outputsOk = true;
	const fingerprintMatch = previous !== undefined && previous.fingerprint === current.fingerprint;
	if (fingerprintMatch && task.outputs.length > 0) {
		// Restorable outputs count as present: a run would copy them back.
		outputsOk =
			(await allPatternsMatchSomething(task.outputs, task.cwd)) || storeComplete(rootDir, task, previous?.stored);
		if (!outputsOk) {
			reasons.push({
				kind: "outputs-missing",
			});
		}
	}
	const hit = !force && fingerprintMatch && outputsOk;
	return {
		hit,
		fingerprint: current.fingerprint,
		components: current.components,
		mode: current.mode,
		envDigests: current.envDigests,
		files: current.files,
		previousOutput: hit ? previous?.output : undefined,
		reasons,
	};
}

/** Env key names whose digest differs, appeared or disappeared ("" is a non-object schema output). */
function changedKeys(previous: Record<string, string>, current: Record<string, string>): string[] {
	const names = new Set([
		...Object.keys(previous),
		...Object.keys(current),
	]);
	return [
		...names,
	]
		.filter((name) => name !== "" && previous[name] !== current[name])
		.sort();
}

/**
 * Persist the manifest after a successful run. Never throws: an unwritable
 * .dobun (read-only checkout, full disk) must not turn a green task into a
 * failure — the task simply stays uncached.
 */
export async function writeCache(
	rootDir: string,
	task: Task,
	decision: CacheDecision,
	output?: unknown,
	log?: readonly string[],
): Promise<void> {
	try {
		ensureStateDir(rootDir, "cache");
		const stored = await storeOutputs(rootDir, task);
		const manifest: Manifest = {
			...(stored !== undefined
				? {
						stored,
					}
				: {}),
			...(log !== undefined && log.length > 0
				? {
						log: log.slice(-MAX_LOG_LINES),
					}
				: {}),
			version: CACHE_VERSION,
			fingerprint: decision.fingerprint,
			components: decision.components,
			mode: decision.mode,
			envDigests: decision.envDigests,
			files: decision.files,
			...(output === undefined
				? {}
				: {
						output,
					}),
		};
		await Bun.write(manifestPath(rootDir, task.name), JSON.stringify(manifest));
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		stderrLine(`warning: could not write cache for ${task.name} (${message}) — result not cached`);
	}
}
