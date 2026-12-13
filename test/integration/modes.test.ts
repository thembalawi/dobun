/** Modes and their env files, end to end. */

import { describe, expect, test } from "bun:test";
import { copyFixture, runCli } from "./helpers";

const RELEASE = copyFixture("release");

describe("modes and env files", () => {
	test("the first mode is the default; --mode switches env files", async () => {
		const dev = await runCli(RELEASE, [
			"whereami",
		]);
		expect(dev.stdout).toContain("MODE=dev PLATFORM=base ROOTOK=true");
		const prod = await runCli(RELEASE, [
			"whereami",
			"--mode",
			"prod",
		]);
		expect(prod.stdout).toContain("MODE=prod PLATFORM=production");
	});

	test("an undeclared mode is a usage error", async () => {
		const r = await runCli(RELEASE, [
			"--mode",
			"staging",
			"hello",
		]);
		expect(r.exitCode).toBe(2);
		expect(r.stderr).toContain("Modes: dev, prod");
	});

	test("--print-env shows the task's env files for the mode", async () => {
		const r = await runCli(RELEASE, [
			"--mode",
			"prod",
			"--print-env",
			"whereami",
		]);
		expect(r.stdout).toContain(".env.platform.prod");
		expect(r.stdout).toContain("production");
	});
});
