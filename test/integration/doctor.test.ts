/** `requires` and `doctor`, end to end. */

import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, gitAvailable, initGit, runCli } from "./helpers";

const HAS_GIT = await gitAvailable();
const RELEASE = copyFixture("release");

describe("requires and doctor", () => {
	test("unmet requirements fail the task with the hint", async () => {
		const r = await runCli(RELEASE, [
			"needs",
		]);
		expect(r.exitCode).toBe(1);
		expect(r.stdout).not.toContain("NEEDS RAN");
		expect(r.stderr).toContain("bin definitely-not-a-real-binary-xyz");
		expect(r.stderr).toContain("install the thing first");
	});

	test("doctor checks everything at once", async () => {
		const r = await runCli(RELEASE, [
			"doctor",
			"--json",
		]);
		expect(r.exitCode).toBe(1);
		const report = JSON.parse(r.stdout);
		expect(report.ok).toBe(false);
		expect(report.tasks[0].task).toBe("needs");
	});

	test.skipIf(!HAS_GIT)("doctor sees hooks installed into core.hooksPath", async () => {
		const dir = copyFixture("release");
		expect(await initGit(dir)).toBe(true);
		const before = await runCli(dir, [
			"doctor",
		]);
		expect(before.stdout).toContain("git hooks not installed: pre-commit");
		mkdirSync(join(dir, ".githooks"));
		const config = Bun.spawnSync(
			[
				"git",
				"config",
				"core.hooksPath",
				".githooks",
			],
			{
				cwd: dir,
			},
		);
		expect(config.exitCode).toBe(0);
		expect(
			(
				await runCli(dir, [
					"hooks",
					"install",
				])
			).exitCode,
		).toBe(0);
		const after = await runCli(dir, [
			"doctor",
			"--json",
		]);
		expect(JSON.parse(after.stdout).hooks).toEqual({
			"pre-commit": true,
		});
	});
});
