/** Output flags. */

import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, runCli } from "./helpers";

describe("output flags get a real backend", () => {
	test("--profile on a pure chain writes the trace (was: silently inert)", async () => {
		const dir = copyFixture("cache");
		const result = await runCli(dir, [
			"--profile=trace.json",
			"bundle",
		]);
		expect(result.exitCode).toBe(0);
		expect(existsSync(join(dir, "trace.json"))).toBe(true);
	});
});
