import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, expectExit, gitAvailable, initGit, runCli } from "./helpers";

const hasGit = await gitAvailable();

/**
 * Each test here builds a git repo (six git processes) and runs the CLI, whose
 * function tasks each start a Bun worker that loads the do.ts. Process start
 * and module loading are several times slower on Windows runners, where these
 * tests take 2 to 6 s, past Bun's 5 s default.
 */
const GIT_PROJECT_MS = 20_000;

describe.skipIf(!hasGit)("--affected", () => {
	test(
		"no changes vs HEAD: nothing runs, exit 0",
		async () => {
			const dir = copyFixture("cache");
			expect(await initGit(dir)).toBe(true);
			const result = await runCli(dir, [
				"--affected=HEAD",
				"bundle",
			]);
			expectExit(result, 0);
			expect(result.stdout).not.toContain("COMPILED");
			expect(result.stderr).toContain("running 0 of 1");
		},
		GIT_PROJECT_MS,
	);

	test(
		"an input edit affects the task and its dependents",
		async () => {
			const dir = copyFixture("cache");
			expect(await initGit(dir)).toBe(true);
			writeFileSync(join(dir, "src", "a.txt"), "changed\n");
			const result = await runCli(dir, [
				"--affected=HEAD",
				"bundle",
			]);
			expectExit(result, 0);
			expect(result.stderr).toContain("running 1 of 1");
			expect(result.stdout).toContain("COMPILED");
			expect(result.stdout).toContain("BUNDLED");
		},
		GIT_PROJECT_MS,
	);

	test(
		"untracked files count as changes",
		async () => {
			const dir = copyFixture("cache");
			expect(await initGit(dir)).toBe(true);
			writeFileSync(join(dir, "src", "new-input.txt"), "brand new\n");
			const result = await runCli(dir, [
				"--affected=HEAD",
				"compile",
			]);
			expectExit(result, 0);
			expect(result.stdout).toContain("COMPILED");
		},
		GIT_PROJECT_MS,
	);

	test(
		"workspace propagation: a lib change affects dependent packages only",
		async () => {
			const dir = copyFixture("workspaces");
			expect(await initGit(dir)).toBe(true);

			// Change only the api package: lib and web stay unaffected.
			writeFileSync(join(dir, "packages", "api", "extra.txt"), "x\n");
			const apiOnly = await runCli(dir, [
				"--affected=HEAD",
				"-F",
				"*",
				"build",
			]);
			expectExit(apiOnly, 0);
			expect(apiOnly.stderr).toContain("running 1 of 3");
			expect(apiOnly.stdout).toContain("BUILD in api");
			expect(apiOnly.stdout).not.toContain("BUILD in lib");
			expect(apiOnly.stdout).not.toContain("BUILD in web");
		},
		GIT_PROJECT_MS,
	);

	test(
		"workspace propagation: changing lib affects its dependents",
		async () => {
			const dir = copyFixture("workspaces");
			expect(await initGit(dir)).toBe(true);
			writeFileSync(join(dir, "packages", "lib", "extra.txt"), "x\n");
			const result = await runCli(dir, [
				"--affected=HEAD",
				"-F",
				"*",
				"build",
			]);
			expectExit(result, 0);
			expect(result.stderr).toContain("running 3 of 3");
			expect(result.stdout).toContain("BUILD in lib");
			expect(result.stdout).toContain("BUILD in api");
			expect(result.stdout).toContain("BUILD in web");
		},
		GIT_PROJECT_MS,
	);

	test(
		"--dry=json carries the affected block",
		async () => {
			const dir = copyFixture("cache");
			expect(await initGit(dir)).toBe(true);
			writeFileSync(join(dir, "src", "a.txt"), "changed\n");
			const result = await runCli(dir, [
				"--affected=HEAD",
				"--dry=json",
				"bundle",
				"flagged",
			]);
			expectExit(result, 0);
			const parsed = JSON.parse(result.stdout) as {
				affected?: {
					base: string;
					kept: string[];
					dropped: string[];
				};
			};
			expect(parsed.affected?.base).toBe("HEAD");
			expect(parsed.affected?.kept).toContain("bundle");
		},
		GIT_PROJECT_MS,
	);

	test(
		"unknown base rev is a clear error",
		async () => {
			const dir = copyFixture("cache");
			expect(await initGit(dir)).toBe(true);
			const result = await runCli(dir, [
				"--affected=no-such-rev",
				"compile",
			]);
			expectExit(result, 2);
			expect(result.stderr).toContain("unknown revision");
		},
		GIT_PROJECT_MS,
	);

	test(
		"--affected --watch is a usage error",
		async () => {
			const dir = copyFixture("cache");
			expect(await initGit(dir)).toBe(true);
			const result = await runCli(dir, [
				"--affected=HEAD",
				"--watch",
				"compile",
			]);
			expectExit(result, 2);
		},
		GIT_PROJECT_MS,
	);

	test("outside a git repo: clear error", async () => {
		const dir = copyFixture("cache");
		const result = await runCli(dir, [
			"--affected=HEAD",
			"compile",
		]);
		expectExit(result, 2);
		expect(result.stderr.toLowerCase()).toContain("git");
	});
});
