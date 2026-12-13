/**
 * Git hook files for hooks declared in do.ts. Each installed hook is a tiny
 * sh script that calls `dobun hooks run <name>`: the project's own install
 * first, then a global dobun, else it fails with one line saying what to do.
 * It never downloads anything.
 *
 * Hooks go into the directory git already runs hooks from (`core.hooksPath`
 * when set, else `.git/hooks`). Git config is never changed. A hook file
 * dobun did not write is backed up to `<hook>.pre-dobun` and restored on
 * uninstall.
 */

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { isGitHook } from "~/core/config";
import { DobunError } from "~/core/errors";

export const HOOK_MARKER = "# installed by dobun";

async function git(
	args: string[],
	cwd: string,
): Promise<{
	ok: boolean;
	out: string;
}> {
	try {
		const proc = Bun.spawn(
			[
				"git",
				...args,
			],
			{
				cwd,
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [out, , code] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return {
			ok: code === 0,
			out: out.trim(),
		};
	} catch {
		return {
			ok: false,
			out: "",
		};
	}
}

/** Absolute hooks directory git uses for this repo (honours core.hooksPath). */
export async function hooksDir(cwd: string): Promise<string> {
	const result = await git(
		[
			"rev-parse",
			"--git-path",
			"hooks",
		],
		cwd,
	);
	if (!result.ok) {
		throw new DobunError("git", "git hooks need a git repository (git rev-parse failed).");
	}
	return isAbsolute(result.out) ? result.out : join(cwd, result.out);
}

/** `core.hooksPath` as configured, or undefined when git uses `.git/hooks`. Read only. */
export async function customHooksPath(cwd: string): Promise<string | undefined> {
	const result = await git(
		[
			"config",
			"--get",
			"core.hooksPath",
		],
		cwd,
	);
	return result.ok && result.out !== "" ? result.out : undefined;
}

/** Quote a value for sh: single quotes, with embedded ones closed and escaped. */
function shQuote(value: string): string {
	return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The hook script. Git runs hooks from the top of the work tree; `projectDir`
 * is the dobun project's directory relative to it ("" when they are the same),
 * so a project in a subdirectory still finds its do.ts and its own install.
 */
export function hookScript(hook: string, projectDir = ""): string {
	const dir = projectDir.replaceAll("\\", "/");
	const cd = dir === "" ? "" : `cd ${shQuote(dir)} || exit 1\n`;
	return `#!/bin/sh
${HOOK_MARKER} — edit hooks in do.ts, then run "dobun hooks install"
${cd}if [ -x node_modules/.bin/dobun ]; then exec node_modules/.bin/dobun hooks run ${hook} -- "$@"; fi
if [ -x node_modules/.bin/dobun.exe ]; then exec node_modules/.bin/dobun.exe hooks run ${hook} -- "$@"; fi
if command -v dobun >/dev/null 2>&1; then exec dobun hooks run ${hook} -- "$@"; fi
echo "dobun: the ${hook} hook needs dobun, which is not installed here: run 'bun install' (or 'dobun hooks uninstall' to drop the hook)" >&2
exit 1
`;
}

function isOurs(path: string): boolean {
	try {
		return readFileSync(path, "utf8").includes(HOOK_MARKER);
	} catch {
		return false;
	}
}

export interface InstallResult {
	/** Absolute directory the hooks were written to. */
	dir: string;
	/** `core.hooksPath` when git is configured to use it (left as it is). */
	hooksPath: string | undefined;
	installed: string[];
	/** Hooks whose existing, foreign file was kept as `<hook>.pre-dobun`. */
	backedUp: string[];
}

/**
 * The project's directory relative to the top of the git work tree, as git
 * itself reports it ("" at the top or outside a work tree). Asking git avoids
 * comparing paths that differ only in spelling (Windows 8.3 short names,
 * drive-letter case, symlinked temp dirs).
 */
async function projectPrefix(cwd: string): Promise<string> {
	const result = await git(
		[
			"rev-parse",
			"--show-prefix",
		],
		cwd,
	);
	return result.ok ? result.out.replace(/\/$/, "") : "";
}

/** Write the hook files into the directory git uses. Never changes git config. */
export async function installHooks(cwd: string, hooks: readonly string[]): Promise<InstallResult> {
	const hooksPath = await customHooksPath(cwd);
	const dir = await hooksDir(cwd);
	const projectDir = await projectPrefix(cwd);
	mkdirSync(dir, {
		recursive: true,
	});
	const backedUp: string[] = [];
	for (const hook of hooks) {
		// Config loading already refused other names; a hook name becomes a path and a script word.
		if (!isGitHook(hook)) {
			throw new DobunError("config-invalid", `Unknown git hook "${hook}".`);
		}
		const path = join(dir, hook);
		if (existsSync(path) && !isOurs(path)) {
			renameSync(path, `${path}.pre-dobun`);
			backedUp.push(hook);
		}
		writeFileSync(path, hookScript(hook, projectDir));
		try {
			chmodSync(path, 0o755);
		} catch {
			// Windows: git for Windows runs hooks through sh regardless
		}
	}
	return {
		dir,
		hooksPath,
		installed: [
			...hooks,
		],
		backedUp,
	};
}

export interface UninstallResult {
	removed: string[];
	/** Hooks whose `.pre-dobun` backup was put back. */
	restored: string[];
}

export async function uninstallHooks(cwd: string): Promise<UninstallResult> {
	const dir = await hooksDir(cwd);
	const removed: string[] = [];
	const restored: string[] = [];
	for (const name of existsSync(dir) ? readdirSync(dir) : []) {
		const path = join(dir, name);
		if (name.endsWith(".pre-dobun") || !isOurs(path)) {
			continue;
		}
		rmSync(path);
		removed.push(name);
		if (existsSync(`${path}.pre-dobun`)) {
			renameSync(`${path}.pre-dobun`, path);
			restored.push(name);
		}
	}
	return {
		removed,
		restored,
	};
}

/** Which declared hooks are currently installed (dobun-written files). */
export async function installedHooks(cwd: string, hooks: readonly string[]): Promise<Map<string, boolean>> {
	const out = new Map<string, boolean>();
	let dir: string | undefined;
	try {
		dir = await hooksDir(cwd);
	} catch {
		dir = undefined;
	}
	for (const hook of hooks) {
		out.set(hook, dir !== undefined && isOurs(join(dir, hook)));
	}
	return out;
}

/** Files staged with no further unstaged edits — safe to re-add after a formatter. */
export async function fullyStagedFiles(cwd: string): Promise<string[]> {
	const staged = await git(
		[
			"-c",
			"core.quotepath=false",
			"diff",
			"--cached",
			"--name-only",
			"--diff-filter=ACMR",
		],
		cwd,
	);
	const unstaged = await git(
		[
			"-c",
			"core.quotepath=false",
			"diff",
			"--name-only",
		],
		cwd,
	);
	const dirty = new Set(unstaged.out.split("\n").filter((l) => l !== ""));
	return staged.out.split("\n").filter((l) => l !== "" && !dirty.has(l));
}

/** Re-stage the fully staged files a hook modified. Returns the files re-added. */
export async function restage(cwd: string, fullyStaged: readonly string[]): Promise<string[]> {
	if (fullyStaged.length === 0) {
		return [];
	}
	const unstaged = await git(
		[
			"-c",
			"core.quotepath=false",
			"diff",
			"--name-only",
		],
		cwd,
	);
	const changed = new Set(unstaged.out.split("\n").filter((l) => l !== ""));
	const files = fullyStaged.filter((file) => changed.has(file));
	if (files.length > 0) {
		const top = await git(
			[
				"rev-parse",
				"--show-toplevel",
			],
			cwd,
		);
		await git(
			[
				"add",
				"--",
				...files,
			],
			top.ok ? top.out : cwd,
		);
	}
	return files;
}
