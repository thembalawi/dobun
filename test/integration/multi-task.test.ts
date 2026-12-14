/** Multi-task runs and task argv. */

import { describe, expect, test } from "bun:test";
import { copyFixture, runCli } from "./helpers";

const BASIC = copyFixture("basic");

describe("multi-task runs and task argv", () => {
	test("multi-task runs keep declared arg defaults (was: empty args)", async () => {
		const result = await runCli(BASIC, [
			"greet",
			"build",
		]);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("hello world");
		expect(result.stdout).not.toContain("hello undefined");
	});

	test("global-looking tokens after the task name reach the task untouched", async () => {
		// --no-color / --dry=json / bare --affected used to be rewritten by
		// normalizeToken before parseTaskArgs saw them.
		const result = await runCli(BASIC, [
			"greet",
			"--no-color",
		]);
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain("--no-color"); // the task's own unknown-flag error, un-rewritten
		expect(result.stderr).not.toContain("--color=never");
	});
});
