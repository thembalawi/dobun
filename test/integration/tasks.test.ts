/** Task forms: one-line tasks, steps, finally, flags and namespaces, end to end. */

import { describe, expect, test } from "bun:test";
import { copyFixture, runCli } from "./helpers";

const RELEASE = copyFixture("release");

describe("one-line tasks", () => {
	test("a string is a command", async () => {
		const r = await runCli(RELEASE, [
			"hello",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("hello-from-command");
	});

	test("a list runs in order", async () => {
		const r = await runCli(RELEASE, [
			"pair",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout.indexOf("first-command")).toBeLessThan(r.stdout.indexOf("second-command"));
	});

	test("args after -- are appended to the command", async () => {
		const r = await runCli(RELEASE, [
			"echoargs",
			"--",
			"one",
			"two words",
		]);
		expect(r.stdout).toContain("got one two words");
	});

	test("the piped profile runs commands too (--isolate)", async () => {
		const r = await runCli(RELEASE, [
			"--isolate",
			"hello",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("hello-from-command");
	});
});

describe("steps", () => {
	test("run in order, each with its deps", async () => {
		const r = await runCli(RELEASE, [
			"gate",
		]);
		expect(r.exitCode).toBe(0);
		const order = [
			"STEP fix",
			"STEP typegen",
			"STEP tsc",
			"STEP test",
		].map((line) => r.stdout.indexOf(line));
		expect(order.every((at) => at >= 0)).toBe(true);
		expect(
			[
				...order,
			].sort((a, b) => a - b),
		).toEqual(order);
	});

	test("--from and --until (after the task name) pick a range", async () => {
		const from = await runCli(RELEASE, [
			"gate",
			"--from",
			"tsc",
		]);
		expect(from.stdout).not.toContain("STEP fix");
		expect(from.stdout).toContain("STEP tsc");
		expect(from.stdout).toContain("STEP test");
		const until = await runCli(RELEASE, [
			"gate",
			"--until=fix",
		]);
		expect(until.stdout).toContain("STEP fix");
		expect(until.stdout).not.toContain("STEP tsc");
	});

	test("--dry shows the step order", async () => {
		const r = await runCli(RELEASE, [
			"--dry=json",
			"gate",
		]);
		const plan = JSON.parse(r.stdout).plan as {
			name: string;
			after?: string[];
		}[];
		expect(plan.find((t) => t.name === "test")?.after).toEqual([
			"tsc",
		]);
	});
});

describe("finally", () => {
	test("cleanup runs after a failure and the run still fails", async () => {
		const r = await runCli(RELEASE, [
			"guarded",
		]);
		expect(r.exitCode).toBe(1);
		expect(r.stdout).toContain("CLEANUP RAN");
		expect(r.stderr).toContain("boom failed");
		expect(r.stderr).toContain("finally: cleanup");
	});
});

describe("flags", () => {
	test("schema flags are validated and typed", async () => {
		const ok = await runCli(RELEASE, [
			"feed",
			"--source",
			"eco",
			"--runs",
			"3",
			"--id",
			"C-0001",
		]);
		expect(ok.stdout).toContain("FEED eco x3 id=C-0001");
		const defaults = await runCli(RELEASE, [
			"feed",
		]);
		expect(defaults.stdout).toContain("FEED all x1 id=-");
		const bad = await runCli(RELEASE, [
			"feed",
			"--id",
			"X",
		]);
		expect(bad.exitCode).toBe(2);
		expect(bad.stderr).toContain("--id");
	});

	test("positional values", async () => {
		const r = await runCli(RELEASE, [
			"logs",
			"web",
			"-f",
		]);
		expect(r.stdout).toContain("LOGS web follow=true");
		const bad = await runCli(RELEASE, [
			"logs",
			"db",
		]);
		expect(bad.exitCode).toBe(2);
		expect(bad.stderr).toContain("Expected one of: api, web");
	});

	test("task help shows usage, choices and steps", async () => {
		const logs = await runCli(RELEASE, [
			"logs",
			"--help",
		]);
		expect(logs.stdout).toContain("Usage: dobun logs <svc> [flags]");
		expect(logs.stdout).toContain("api | web");
		const gate = await runCli(RELEASE, [
			"gate",
			"--help",
		]);
		expect(gate.stdout).toContain("Steps: fix → tsc → test");
	});
});

describe("namespaces", () => {
	test("dobun db reset == dobun db:reset; siblings resolve first", async () => {
		const spaced = await runCli(RELEASE, [
			"db",
			"reset",
		]);
		expect(spaced.exitCode).toBe(0);
		expect(spaced.stdout).toContain("DB BACKUP");
		expect(spaced.stdout).toContain("DB RESET in dev");
		const joined = await runCli(RELEASE, [
			"db:reset",
		]);
		expect(joined.stdout).toContain("DB RESET in dev");
	});

	test("dobun db lists the namespace", async () => {
		const r = await runCli(RELEASE, [
			"db",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("db:reset");
		expect(r.stdout).not.toContain("hello");
	});

	test("a typo inside a namespace suggests the right name", async () => {
		const r = await runCli(RELEASE, [
			"db",
			"rest",
		]);
		expect(r.exitCode).toBe(2);
		expect(r.stderr).toContain('Did you mean "db:reset"?');
	});
});
