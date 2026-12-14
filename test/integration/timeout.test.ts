/** Timeouts that can be enforced. */

import { describe, expect, test } from "bun:test";
import { copyFixture, runCli } from "./helpers";

const TIMEOUT = copyFixture("timeout");
const INVALID_TIMEOUT = copyFixture("invalid-timeout");

describe("timeout enforceability", () => {
	test("timeoutMs forces the piped profile even for a chain", async () => {
		// No --isolate: a timeout needs the process-group kill, so the run is piped.
		const startedAt = Date.now();
		const result = await runCli(TIMEOUT, [
			"slow",
		]);
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("timed out after 300ms");
		expect(Date.now() - startedAt).toBeLessThan(10_000);
	}, 20_000);

	test("a task that ignores the signal is still killed (grace -> tree kill)", async () => {
		const startedAt = Date.now();
		const result = await runCli(TIMEOUT, [
			"stubborn",
		]);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).not.toContain("STUBBORN FINISHED");
		// 300ms budget + 5s grace + margin — far below the task's 60s sleep.
		expect(Date.now() - startedAt).toBeLessThan(15_000);
	}, 30_000);

	test("timeoutMs beyond the runtime timer cap is a config error", async () => {
		const result = await runCli(INVALID_TIMEOUT, [
			"forever",
		]);
		expect(result.exitCode).toBe(3);
		expect(result.stderr).toContain("timeoutMs");
	});
});
