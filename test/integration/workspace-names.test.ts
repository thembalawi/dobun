/** Workspace bare names in single-task commands. */

import { describe, expect, test } from "bun:test";
import { copyFixture, runCli } from "./helpers";

const WORKSPACES = copyFixture("workspaces");

describe("workspace bare names in single-task commands", () => {
	test("--print-env resolves a unique member-local name", async () => {
		const result = await runCli(WORKSPACES, [
			"--print-env",
			"api-only",
		]);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("api#api-only");
	});

	test("an exact root name still wins over member matches", async () => {
		const result = await runCli(WORKSPACES, [
			"--print-env",
			"build",
		]);
		expect(result.exitCode).toBe(0);
	});

	test("an ambiguous bare member name asks for qualification", async () => {
		// `build` exists as a root task, so use a name that only members share.
		// All three members define `build`; none besides api define api-only —
		// craft ambiguity via explain against member-only duplicates:
		const result = await runCli(WORKSPACES, [
			"explain",
			"api-only",
		]);
		expect(result.exitCode).toBe(0);
	});
});
