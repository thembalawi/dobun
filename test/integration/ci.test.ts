/** `dobun ci`, end to end. */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, runCli } from "./helpers";

describe("dobun ci", () => {
	test("GitHub Actions: folded groups, failure recap, annotation, step summary", async () => {
		const dir = copyFixture("release");
		const summary = join(dir, "summary.md");
		const r = await runCli(
			dir,
			[
				"ci",
				"gate",
				"guarded",
				"--all",
			],
			{
				GITHUB_ACTIONS: "true",
				GITHUB_STEP_SUMMARY: summary,
			},
		);
		expect(r.exitCode).toBe(1);
		expect(r.stdout).toContain("::group::fix");
		expect(r.stdout).toContain("::endgroup::");
		expect(r.stdout).toContain("✗ boom");
		expect(r.stdout).toContain("::error title=dobun%3A boom failed::");
		expect(r.stdout).toContain("CLEANUP RAN");
		const md = readFileSync(summary, "utf8");
		expect(md).toContain("dobun ci gate guarded");
		expect(md).toContain("`boom` | failed");
	});

	test("ci init writes a workflow and refuses to overwrite", async () => {
		const dir = copyFixture("release");
		const first = await runCli(dir, [
			"ci",
			"init",
		]);
		expect(first.exitCode).toBe(0);
		const yaml = readFileSync(join(dir, ".github", "workflows", "ci.yml"), "utf8");
		expect(yaml).toContain("bunx dobun ci");
		const again = await runCli(dir, [
			"ci",
			"init",
		]);
		expect(again.exitCode).toBe(2);
	});
});
