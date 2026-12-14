/**
 * Shared integration-test helpers. Lives OUTSIDE any *.test.ts file on
 * purpose: importing a test file re-registers its describe blocks in the
 * importer, which duplicates tests and races snapshots under `bun test
 * --parallel`.
 */

import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Glob } from "bun";

export const CLI = join(import.meta.dir, "..", "..", "src", "cli.ts");

/** Absolute path of the library entry, for do.ts files written outside the repo. */
export const INDEX = join(import.meta.dir, "..", "..", "src", "index.ts").replaceAll("\\", "/");

/**
 * Absolute path of the repo's zod entry. A do.ts copied out of the repo can
 * no longer resolve the bare "zod" through node_modules; Bun would then
 * auto-install it on every run, which is slow on Windows and fails on
 * runners without the package cached.
 */
export const ZOD = Bun.resolveSync("zod", import.meta.dir).replaceAll("\\", "/");

/** Point a copied do.ts at absolute paths: the relative `src/index` import (any depth) and "zod". */
export function rewriteImports(text: string): string {
	return text.replace(/(["'])(?:\.\.\/)+src\/index\1/, `"${INDEX}"`).replace(/(["'])zod\1/g, `"${ZOD}"`);
}

/**
 * Write a throwaway project into a fresh temp dir and return its path. Keys
 * are relative file paths; `{{dun}}` in any file becomes the absolute
 * library entry, so `import { defineTasks } from "{{dun}}"` works anywhere.
 */
export function tempProject(name: string, files: Readonly<Record<string, string>>): string {
	const dir = mkdtempSync(join(tmpdir(), `dun-${name.replaceAll(/[^a-z0-9]/gi, "-")}-`));
	for (const [rel, text] of Object.entries(files)) {
		const file = join(dir, rel);
		mkdirSync(dirname(file), {
			recursive: true,
		});
		writeFileSync(file, text.replaceAll("{{dun}}", INDEX));
	}
	return dir;
}

/**
 * Copy a fixture into a fresh temp dir and rewrite every do.ts relative
 * `src/index` import (any depth — workspace members too) and "zod" to
 * absolute paths.
 */
export function copyFixture(fixtureName: string): string {
	const fixture = join(import.meta.dir, "..", "fixtures", fixtureName);
	const dir = mkdtempSync(join(tmpdir(), `dun-${fixtureName.replaceAll(/[^a-z0-9]/gi, "-")}-`));
	cpSync(fixture, dir, {
		recursive: true,
		// State from in-place fixture runs (cache, completion) must not leak into copies.
		filter: (src) => !/[\\/]\.dun([\\/]|$)/.test(src),
	});
	for (const rel of [
		...new Glob("**/do.ts").scanSync({
			cwd: dir,
		}),
	]) {
		const file = join(dir, rel);
		writeFileSync(file, rewriteImports(readFileSync(file, "utf8")));
	}
	return dir;
}

/**
 * Turn a directory into a one-commit git repo. Returns false when git is
 * unavailable (suites skip via describe.skipIf).
 */
export async function initGit(dir: string): Promise<boolean> {
	const git = async (...args: string[]): Promise<boolean> => {
		try {
			const proc = Bun.spawn(
				[
					"git",
					...args,
				],
				{
					cwd: dir,
					stdout: "ignore",
					stderr: "ignore",
				},
			);
			return (await proc.exited) === 0;
		} catch {
			return false;
		}
	};
	if (!(await git("init", "-q"))) {
		return false;
	}
	await git("config", "user.email", "tests@dun.local");
	await git("config", "user.name", "dun tests");
	await git("config", "commit.gpgsign", "false");
	writeFileSync(join(dir, ".gitignore"), ".dun/\nout/\n");
	if (!(await git("add", "-A"))) {
		return false;
	}
	return await git("commit", "-q", "-m", "init");
}

/** Whether the git CLI is available at all (for describe.skipIf). */
export async function gitAvailable(): Promise<boolean> {
	try {
		const proc = Bun.spawn(
			[
				"git",
				"--version",
			],
			{
				stdout: "ignore",
				stderr: "ignore",
			},
		);
		return (await proc.exited) === 0;
	} catch {
		return false;
	}
}

export interface CliResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

/** Fail on an unexpected exit code with the CLI's own output, so a CI-only failure explains itself. */
export function expectExit(result: CliResult, code: number): void {
	if (result.exitCode !== code) {
		throw new Error(
			`expected exit ${code}, got ${result.exitCode}\n--- stderr\n${result.stderr}\n--- stdout\n${result.stdout}`,
		);
	}
}

/**
 * The env a spawned CLI starts from: this process's env without the DUN_*
 * keys a surrounding dun run sets (DUN_NESTED, DUN_MODE, ...). The repo
 * runs its own suite through `dun ci check`, and a test project must not
 * believe it is nested in that run or inherit its mode.
 */
export function cliEnv(): Record<string, string | undefined> {
	return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("DUN_")));
}

export async function runCli(cwd: string, args: string[], env?: Record<string, string>): Promise<CliResult> {
	const proc = Bun.spawn(
		[
			process.execPath,
			CLI,
			"--color=never",
			...args,
		],
		{
			cwd,
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...cliEnv(),
				NO_COLOR: "1",
				...env,
			},
		},
	);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return {
		exitCode,
		stdout,
		stderr,
	};
}

/** Run the CLI with text on stdin (for confirmation prompts). */
export async function runWithInput(
	cwd: string,
	args: string[],
	input: string,
	env: Record<string, string> = {},
): Promise<{
	exitCode: number;
	stdout: string;
	stderr: string;
}> {
	const proc = Bun.spawn(
		[
			process.execPath,
			CLI,
			"--color=never",
			...args,
		],
		{
			cwd,
			stdin: "pipe",
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...cliEnv(),
				NO_COLOR: "1",
				...env,
			},
		},
	);
	proc.stdin.write(input);
	await proc.stdin.end();
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return {
		exitCode,
		stdout,
		stderr,
	};
}
