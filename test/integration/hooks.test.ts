/** git: affected and hooks, end to end. */

import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hookScript } from "~/core/hookfiles";
import { copyFixture, gitAvailable, initGit, runCli } from "./helpers";

async function git(
	dir: string,
	...args: string[]
): Promise<{
	code: number;
	out: string;
}> {
	const proc = Bun.spawn(
		[
			"git",
			...args,
		],
		{
			cwd: dir,
			stdout: "pipe",
			stderr: "ignore",
		},
	);
	const out = (await new Response(proc.stdout).text()).trim();
	return {
		code: await proc.exited,
		out,
	};
}

/** Run an installed hook file with sh, in `dir`, with only the system PATH. */
async function runHook(
	dir: string,
	file: string,
): Promise<{
	code: number;
	stdout: string;
	stderr: string;
}> {
	const proc = Bun.spawn(
		[
			"sh",
			file,
			"msg-file",
		],
		{
			cwd: dir,
			env: {
				PATH: "/usr/bin:/bin",
				HOME: dir,
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr, code] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return {
		code,
		stdout,
		stderr,
	};
}

describe.skipIf(!(await gitAvailable()))("git: affected, hooks", () => {
	test("affected answers per task and writes $GITHUB_OUTPUT", async () => {
		const dir = copyFixture("release");
		expect(await initGit(dir)).toBe(true);
		const output = join(dir, "gh-output.txt");
		writeFileSync(output, "");
		const r = await runCli(
			dir,
			[
				"affected",
				"gate",
				"db:reset",
				"--github-output",
			],
			{
				GITHUB_OUTPUT: output,
				// Under GitHub Actions the base would be the PR base, which this
				// throwaway repo does not have.
				GITHUB_BASE_REF: "",
				GITHUB_EVENT_NAME: "",
			},
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("gate=true");
		expect(readFileSync(output, "utf8")).toContain("db_reset=true");
	});

	test("hooks install, list, run (with restage)", async () => {
		const dir = copyFixture("release");
		expect(await initGit(dir)).toBe(true);
		const install = await runCli(dir, [
			"hooks",
			"install",
		]);
		expect(install.exitCode).toBe(0);
		const hookFile = join(dir, ".git", "hooks", "pre-commit");
		expect(readFileSync(hookFile, "utf8")).toContain("dobun hooks run pre-commit");
		const list = await runCli(dir, [
			"hooks",
			"list",
		]);
		expect(list.stdout).toContain("installed");
		const run = await runCli(dir, [
			"hooks",
			"run",
			"pre-commit",
		]);
		expect(run.exitCode).toBe(0);
		expect(run.stdout).toContain("STEP fix");
		expect(run.stdout).toContain("STEP test");
		const uninstall = await runCli(dir, [
			"hooks",
			"uninstall",
		]);
		expect(uninstall.stdout).toContain("removed pre-commit");
		expect(existsSync(hookFile)).toBe(false);
	});

	test("install leaves git config alone: hooks go into core.hooksPath, foreign hooks are backed up and restored", async () => {
		const dir = copyFixture("release");
		expect(await initGit(dir)).toBe(true);
		mkdirSync(join(dir, ".githooks"));
		writeFileSync(join(dir, ".githooks", "pre-commit"), "#!/bin/sh\necho mine\n");
		expect((await git(dir, "config", "core.hooksPath", ".githooks")).code).toBe(0);
		const configBefore = readFileSync(join(dir, ".git", "config"), "utf8");

		const install = await runCli(dir, [
			"hooks",
			"install",
		]);
		expect(install.exitCode).toBe(0);
		expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(configBefore);
		expect((await git(dir, "config", "--get", "core.hooksPath")).out).toBe(".githooks");
		expect(install.stdout).toContain("in .githooks");
		expect(install.stdout).toContain("git config is unchanged");
		expect(install.stdout).toContain("kept as pre-commit.pre-dobun");
		expect(readFileSync(join(dir, ".githooks", "pre-commit"), "utf8")).toContain("dobun hooks run pre-commit");
		expect(readFileSync(join(dir, ".githooks", "pre-commit.pre-dobun"), "utf8")).toContain("echo mine");
		expect(existsSync(join(dir, ".git", "hooks", "pre-commit"))).toBe(false);

		const list = await runCli(dir, [
			"hooks",
			"list",
		]);
		expect(list.stdout).toContain("installed");

		const uninstall = await runCli(dir, [
			"hooks",
			"uninstall",
		]);
		expect(uninstall.stdout).toContain("removed pre-commit");
		expect(uninstall.stdout).toContain("put back your old pre-commit");
		expect(readFileSync(join(dir, ".githooks", "pre-commit"), "utf8")).toContain("echo mine");
		expect(readFileSync(join(dir, ".git", "config"), "utf8")).toBe(configBefore);
	});

	test.skipIf(process.platform === "win32")(
		"an installed hook runs the project's dobun, and fails with one line when there is none",
		async () => {
			const dir = copyFixture("release");
			expect(await initGit(dir)).toBe(true);
			expect(
				(
					await runCli(dir, [
						"hooks",
						"install",
					])
				).exitCode,
			).toBe(0);
			const hook = join(dir, ".git", "hooks", "pre-commit");

			// No dobun anywhere: one clear line, a failing exit, nothing fetched.
			const missing = await runHook(dir, hook);
			expect(missing.code).toBe(1);
			expect(missing.stdout).toBe("");
			expect(missing.stderr.trim().split("\n")).toHaveLength(1);
			expect(missing.stderr).toContain("the pre-commit hook needs dobun");
			expect(missing.stderr.trim()).toBe(
				"dobun: the pre-commit hook needs dobun, which is not installed here: run 'bun install' (or 'dobun hooks uninstall' to drop the hook)",
			);
			expect(readFileSync(hook, "utf8")).not.toContain("bunx");

			// The project's own install is used, with the hook's arguments.
			const bin = join(dir, "node_modules", ".bin");
			mkdirSync(bin, {
				recursive: true,
			});
			writeFileSync(join(bin, "dobun"), '#!/bin/sh\necho "local dobun: $*"\n');
			chmodSync(join(bin, "dobun"), 0o755);
			const local = await runHook(dir, hook);
			expect(local.code).toBe(0);
			expect(local.stdout.trim()).toBe("local dobun: hooks run pre-commit -- msg-file");
		},
	);

	test("install from a project below the git top writes a hook that changes into it", async () => {
		const top = copyFixture("release");
		const sub = join(top, "tool");
		mkdirSync(sub);
		for (const name of [
			"do.ts",
			"package.json",
		]) {
			if (existsSync(join(top, name))) {
				writeFileSync(join(sub, name), readFileSync(join(top, name)));
			}
		}
		expect(await initGit(top)).toBe(true);
		const install = await runCli(sub, [
			"hooks",
			"install",
		]);
		expect(install.exitCode).toBe(0);
		expect(readFileSync(join(top, ".git", "hooks", "pre-commit"), "utf8")).toContain("cd 'tool' || exit 1");
	});

	test("a project below the git top changes into its directory first", () => {
		expect(hookScript("pre-push", "apps/tool")).toContain("cd 'apps/tool' || exit 1\n");
		expect(hookScript("pre-push", "it's here")).toContain(`cd 'it'\\''s here'`);
		expect(hookScript("pre-push")).not.toContain("cd ");
	});
});
