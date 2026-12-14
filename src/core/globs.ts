/**
 * Globs and the file set they select. `expand` is the one function that says
 * which files an input pattern covers; the cache, `explain` and watch all use
 * it, so they agree.
 *
 * Inside a git repo a pattern matches the files `git ls-files -co
 * --exclude-standard` lists (tracked plus untracked, minus ignored), read once
 * and kept until `invalidateFileLists` or a `fresh` read. A pattern whose
 * fixed prefix is inside an ignored directory (`dist/**`) is matched on disk
 * instead, and so is every pattern outside a git repo. `node_modules`, `.git`
 * and the state directory never match unless the pattern names them, and a
 * dot segment matches only a pattern that names one.
 *
 * Leading-`!` patterns subtract. Outputs (`expandOnDisk`) are always read
 * from disk: they are usually ignored build files.
 */

import { type Dirent, existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { Glob } from "bun";
import { STATE_DIR } from "~/core/identity";

/** Directories a pattern never reaches unless one of its segments names them. */
export const EXCLUDED_DIRS: readonly string[] = [
	"node_modules",
	".git",
	STATE_DIR,
];

const GLOB_CHARS = /[*?[\]{}!]/;

/** One positive pattern, analysed once. */
interface Pattern {
	glob: Glob;
	segments: string[];
	/** The fixed leading segments: the directory (or, for a literal pattern, the file) it starts from. */
	prefix: string;
	/** No glob characters at all: the pattern names one file. */
	literal: boolean;
	/** Contains `**`, so it reaches any depth. */
	deep: boolean;
	/** Names a dot segment (".env", ".github/**"), so dot paths may match. */
	allowDot: boolean;
	/** Excluded directory names the pattern names. */
	named: ReadonlySet<string>;
}

export interface GlobSet {
	positive: readonly Pattern[];
	negative: readonly Glob[];
	/** Whether some positive pattern explicitly targets dotfiles (".env", ".github/**"). */
	allowDot: boolean;
}

function isDotSegment(segment: string): boolean {
	return segment.startsWith(".") && segment !== "." && segment !== "..";
}

function toPosix(path: string): string {
	return path.replaceAll("\\", "/");
}

function stripDotSlash(pattern: string): string {
	let out = pattern;
	while (out.startsWith("./")) {
		out = out.slice(2);
	}
	return out;
}

function analyse(raw: string): Pattern {
	const text = stripDotSlash(raw);
	const segments = text.split("/");
	const fixed: string[] = [];
	for (const segment of segments) {
		if (GLOB_CHARS.test(segment)) {
			break;
		}
		fixed.push(segment);
	}
	return {
		glob: new Glob(text),
		segments,
		prefix: fixed.join("/"),
		literal: fixed.length === segments.length,
		deep: segments.includes("**"),
		allowDot: segments.some(isDotSegment),
		named: new Set(segments.filter((segment) => EXCLUDED_DIRS.includes(segment))),
	};
}

export function compile(patterns: readonly string[]): GlobSet {
	const positive: Pattern[] = [];
	const negative: Glob[] = [];
	for (const pattern of patterns) {
		if (pattern.startsWith("!")) {
			negative.push(new Glob(stripDotSlash(pattern.slice(1))));
		} else {
			positive.push(analyse(pattern));
		}
	}
	return {
		positive,
		negative,
		allowDot: positive.some((p) => p.allowDot),
	};
}

/** Whether `rel` (relative to the pattern's base, forward slashes) may match `pattern` at all. */
function reachable(pattern: Pattern, rel: string): boolean {
	const segments = rel.split("/");
	for (let i = 0; i < segments.length; i++) {
		const segment = segments[i] as string;
		if (!pattern.allowDot && isDotSegment(segment)) {
			return false;
		}
		if (i < segments.length - 1 && EXCLUDED_DIRS.includes(segment) && !pattern.named.has(segment)) {
			return false;
		}
	}
	return true;
}

function accepts(set: GlobSet, pattern: Pattern, rel: string): boolean {
	return reachable(pattern, rel) && pattern.glob.match(rel) && !set.negative.some((g) => g.match(rel));
}

/**
 * Whether a path (relative to the patterns' base) is in the set. Pure: it
 * cannot know what git ignores, so watch filters events through `expand`.
 */
export function matches(set: GlobSet, path: string): boolean {
	const rel = toPosix(path);
	return set.positive.some((p) => accepts(set, p, rel));
}

// --- git listing ----------------------------------------------------------------

async function git(
	args: readonly string[],
	cwd: string,
): Promise<
	| {
			code: number;
			stdout: string;
	  }
	| undefined
> {
	try {
		const proc = Bun.spawn(
			[
				"git",
				"-c",
				"core.quotepath=false",
				...args,
			],
			{
				cwd,
				stdin: "ignore",
				stdout: "pipe",
				stderr: "ignore",
			},
		);
		const [stdout, code] = await Promise.all([
			new Response(proc.stdout).text(),
			proc.exited,
		]);
		return {
			code,
			stdout,
		};
	} catch {
		return undefined; // no git on PATH, or the directory is gone
	}
}

/** Work tree root per directory; undefined outside git. Never changes during a run. */
const topLevels = new Map<string, Promise<string | undefined>>();
/** File list per work tree root, relative to it, forward slashes. */
const listings = new Map<string, Promise<string[] | undefined>>();
/** `git check-ignore` answers per work tree root and path. */
const ignoredPaths = new Map<string, Promise<boolean>>();

function topLevelOf(dir: string): Promise<string | undefined> {
	let found = topLevels.get(dir);
	if (found === undefined) {
		found = git(
			[
				"rev-parse",
				"--show-toplevel",
			],
			dir,
		).then((out) => {
			const line = out?.code === 0 ? out.stdout.trim() : "";
			return line === "" ? undefined : canonical(line);
		});
		topLevels.set(dir, found);
	}
	return found;
}

function listingOf(top: string, fresh: boolean): Promise<string[] | undefined> {
	let found = fresh ? undefined : listings.get(top);
	if (found === undefined) {
		found = git(
			[
				"ls-files",
				"-z",
				"--cached",
				"--others",
				"--exclude-standard",
			],
			top,
		).then((out) =>
			out?.code === 0 ? out.stdout.split("\0").filter((entry) => entry !== "" && !entry.endsWith("/")) : undefined,
		);
		listings.set(top, found);
	}
	return found;
}

function isIgnored(top: string, rel: string): Promise<boolean> {
	const key = `${top}\0${rel}`;
	let found = ignoredPaths.get(key);
	if (found === undefined) {
		found = git(
			[
				"check-ignore",
				"-q",
				"--",
				rel,
			],
			top,
		).then((out) => out?.code === 0);
		ignoredPaths.set(key, found);
	}
	return found;
}

/**
 * Forget the git file lists and ignore answers, so the next `expand` reads
 * the work tree again (new untracked files, a changed .gitignore).
 */
export function invalidateFileLists(): void {
	listings.clear();
	ignoredPaths.clear();
}

function canonical(path: string): string {
	try {
		return realpathSync.native(path);
	} catch {
		return resolve(path);
	}
}

function inside(root: string, path: string): boolean {
	const rel = relative(root, path);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

// --- disk scan -------------------------------------------------------------------

/** Files on disk a pattern can match, relative to `base`, pruning what it can never reach. */
function* scanDisk(pattern: Pattern, base: string): Generator<string> {
	const start = resolve(base, pattern.prefix);
	if (pattern.literal) {
		try {
			if (statSync(start).isFile()) {
				yield toPosix(relative(base, start));
			}
		} catch {
			// missing
		}
		return;
	}
	const walk = function* (dir: string): Generator<string> {
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, {
				withFileTypes: true,
			});
		} catch {
			return;
		}
		for (const entry of entries) {
			const abs = join(dir, entry.name);
			const rel = toPosix(relative(base, abs));
			if (entry.isDirectory()) {
				const depth = rel.split("/").length;
				const prunable = EXCLUDED_DIRS.includes(entry.name) && !pattern.named.has(entry.name);
				if (prunable || (!pattern.allowDot && isDotSegment(entry.name))) {
					continue;
				}
				if (pattern.deep || depth < pattern.segments.length) {
					yield* walk(abs);
				}
			} else if (entry.isFile()) {
				yield rel;
			} else if (entry.isSymbolicLink()) {
				try {
					if (statSync(abs).isFile()) {
						yield rel;
					}
				} catch {
					// dangling link
				}
			}
		}
	};
	yield* walk(start);
}

// --- expansion -------------------------------------------------------------------

export interface ExpandOptions {
	/** Read the git file list again instead of reusing this run's copy. */
	fresh?: boolean;
}

/**
 * The input file set: every existing file the patterns select, relative to
 * `cwd`, sorted. See the module comment for what git and the disk contribute.
 */
export async function expand(patterns: readonly string[], cwd: string, options: ExpandOptions = {}): Promise<string[]> {
	const set = compile(patterns);
	if (set.positive.length === 0) {
		return [];
	}
	const base = canonical(cwd);
	const top = await topLevelOf(base);
	const files = top === undefined ? undefined : await listingOf(top, options.fresh === true);
	const baseRel = top === undefined ? "" : toPosix(relative(top, base));
	const seen = new Set<string>();
	const fromGit = new Set<string>();

	for (const pattern of set.positive) {
		const start = resolve(base, pattern.prefix);
		let viaGit = top !== undefined && files !== undefined && inside(top, start);
		const startRel = viaGit ? toPosix(relative(top as string, start)) : "";
		if (viaGit && startRel !== "" && (await isIgnored(top as string, startRel))) {
			viaGit = false;
		}
		if (!viaGit) {
			for (const rel of scanDisk(pattern, base)) {
				if (accepts(set, pattern, rel)) {
					seen.add(rel);
				}
			}
			continue;
		}
		for (const entry of files as string[]) {
			if (startRel !== "" && entry !== startRel && !entry.startsWith(`${startRel}/`)) {
				continue;
			}
			const rel =
				baseRel === ""
					? entry
					: entry.startsWith(`${baseRel}/`)
						? entry.slice(baseRel.length + 1)
						: toPosix(relative(base, join(top as string, entry)));
			if (accepts(set, pattern, rel)) {
				seen.add(rel);
				fromGit.add(rel);
			}
		}
	}
	// A tracked file deleted from the work tree is still listed by git.
	return [
		...seen,
	]
		.filter((rel) => !fromGit.has(rel) || existsSync(join(base, rel)))
		.sort();
}

/** Every existing file on disk the patterns select (outputs), relative to `cwd`, sorted. */
export async function expandOnDisk(patterns: readonly string[], cwd: string): Promise<string[]> {
	const set = compile(patterns);
	const base = canonical(cwd);
	const seen = new Set<string>();
	for (const pattern of set.positive) {
		for (const rel of scanDisk(pattern, base)) {
			if (accepts(set, pattern, rel)) {
				seen.add(rel);
			}
		}
	}
	return [
		...seen,
	].sort();
}

/** True when every positive pattern matches at least one file on disk (outputs). */
export async function allPatternsMatchSomething(patterns: readonly string[], cwd: string): Promise<boolean> {
	const set = compile(patterns);
	const base = canonical(cwd);
	return set.positive.every((pattern) => {
		for (const rel of scanDisk(pattern, base)) {
			if (accepts(set, pattern, rel)) {
				return true;
			}
		}
		return false;
	});
}

/** Static directory prefixes of patterns — the roots a watcher should observe. */
export function staticRoots(patterns: readonly string[]): string[] {
	const roots = new Set<string>();
	for (const pattern of patterns) {
		if (pattern.startsWith("!")) {
			continue;
		}
		const parts = toPosix(pattern).split("/");
		const staticParts: string[] = [];
		for (const part of parts) {
			if (GLOB_CHARS.test(part)) {
				break;
			}
			staticParts.push(part);
		}
		// Drop a trailing filename component (last static part with an extension).
		if (staticParts.length === parts.length && staticParts.length > 0) {
			staticParts.pop();
		}
		roots.add(staticParts.join("/") || ".");
	}
	// Deduplicate nested roots (keep outermost).
	const sorted = [
		...roots,
	].sort();
	const out: string[] = [];
	for (const root of sorted) {
		if (!out.some((existing) => root === existing || root.startsWith(`${existing}/`))) {
			out.push(root);
		}
	}
	return out;
}
