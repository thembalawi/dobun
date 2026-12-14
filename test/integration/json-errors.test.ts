/** The JSON error envelope. */

import { describe, expect, test } from "bun:test";
import { copyFixture, runCli } from "./helpers";

const BASIC = copyFixture("basic");

describe("json error envelope scoping", () => {
	test("--json after -- does not switch errors to JSON", async () => {
		const result = await runCli(BASIC, [
			"nope-task",
			"--",
			"--json",
		]);
		expect(result.exitCode).toBe(2);
		expect(result.stderr).not.toContain('"error"');
		expect(result.stderr).toContain("Unknown task");
	});

	test("--json before the task still produces the JSON envelope", async () => {
		const result = await runCli(BASIC, [
			"--json",
			"nope-task",
		]);
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain('"error"');
	});
});
