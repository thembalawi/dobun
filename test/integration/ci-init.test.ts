/** `ci init`: the workflow it writes pins every action to a commit SHA. */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ciWorkflow, PINNED_ACTIONS } from "~/cli/ci-init";
import { copyFixture, runCli } from "./helpers";

describe("ci init", () => {
	test("every uses: line is pinned to a full commit SHA, with its release in a comment", () => {
		const yaml = ciWorkflow("check", "main");
		const uses = [
			...yaml.matchAll(/uses: (\S+)@(\S+)(?: # (\S+))?/g),
		];
		expect(uses.length).toBe(Object.keys(PINNED_ACTIONS).length);
		for (const [, , ref, tag] of uses) {
			expect(ref).toMatch(/^[0-9a-f]{40}$/);
			expect(tag).toMatch(/^v\d+\.\d+\.\d+$/);
		}
		expect(yaml).not.toMatch(/@v\d/);
		expect(yaml).toContain("permissions:\n  contents: read");
		expect(yaml).toContain("fetch-depth: 0");
		expect(yaml).toContain("branches: [main]");
		expect(yaml).toContain("bunx --no-install dun ci check");
	});

	test("job ids are made safe; the task name stays as written in the command", () => {
		const yaml = ciWorkflow("ci:all", "trunk");
		expect(yaml).toContain("  ci-all:\n");
		expect(yaml).toContain("bunx --no-install dun ci ci:all");
		expect(yaml).toContain("branches: [trunk]");
	});

	test("writes .github/workflows/ci.yml with the pinned workflow, and refuses to overwrite without --force", async () => {
		const dir = copyFixture("release");
		const first = await runCli(dir, [
			"ci",
			"init",
		]);
		expect(first.exitCode).toBe(0);
		const yaml = readFileSync(join(dir, ".github", "workflows", "ci.yml"), "utf8");
		expect(yaml).toContain(`actions/checkout@${PINNED_ACTIONS.checkout.sha}`);
		expect(yaml).toContain(`oven-sh/setup-bun@${PINNED_ACTIONS.setupBun.sha}`);
		expect(yaml).toContain("bunx --no-install dun ci gate");
		const again = await runCli(dir, [
			"ci",
			"init",
		]);
		expect(again.exitCode).toBe(2);
		const forced = await runCli(dir, [
			"ci",
			"init",
			"--force",
		]);
		expect(forced.exitCode).toBe(0);
	});
});
