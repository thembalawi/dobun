/** protect, confirm and the read-only guard, end to end. */

import { describe, expect, test } from "bun:test";
import { copyFixture, runCli, runWithInput } from "./helpers";

const RELEASE = copyFixture("release");

describe("protect / confirm", () => {
	test("without a terminal, a protected task is refused", async () => {
		const r = await runCli(RELEASE, [
			"db",
			"reset",
			"--mode",
			"prod",
		]);
		expect(r.exitCode).toBe(2);
		expect(r.stdout).not.toContain("DB BACKUP"); // asked before any dep started
		expect(r.stderr).toContain("--yes");
	});

	test("--yes confirms", async () => {
		const r = await runCli(RELEASE, [
			"--mode",
			"prod",
			"--yes",
			"db:reset",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("DB RESET in prod");
	});

	test("protect only applies in its modes", async () => {
		const r = await runCli(RELEASE, [
			"db:reset",
		]);
		expect(r.exitCode).toBe(0);
	});

	test("confirm asks every time; y runs, anything else does not", async () => {
		const yes = await runWithInput(
			RELEASE,
			[
				"nuke",
			],
			"y\n",
			{
				DOBUN_ASSUME_TTY: "1",
			},
		);
		expect(yes.exitCode).toBe(0);
		expect(yes.stdout).toContain("Really nuke everything?");
		expect(yes.stdout).toContain("NUKED");
		const no = await runWithInput(
			RELEASE,
			[
				"nuke",
			],
			"n\n",
			{
				DOBUN_ASSUME_TTY: "1",
			},
		);
		expect(no.exitCode).toBe(2);
		expect(no.stdout).not.toContain("NUKED");
	});
});

describe("readonly guard", () => {
	test("DOBUN_READONLY=1 refuses tasks not marked readonly", async () => {
		const refused = await runCli(
			RELEASE,
			[
				"hello",
			],
			{
				DOBUN_READONLY: "1",
			},
		);
		expect(refused.exitCode).toBe(2);
		expect(refused.stderr).toContain("DOBUN_READONLY");
		const allowed = await runCli(
			RELEASE,
			[
				"audit",
			],
			{
				DOBUN_READONLY: "1",
			},
		);
		expect(allowed.exitCode).toBe(0);
		expect(allowed.stdout).toContain("AUDIT OK");
	});

	test("ls --json exposes the tags", async () => {
		const r = await runCli(RELEASE, [
			"ls",
			"--json",
		]);
		const tasks = JSON.parse(r.stdout).tasks as {
			name: string;
			readonly: boolean;
			destructive: boolean;
		}[];
		expect(tasks.find((t) => t.name === "audit")?.readonly).toBe(true);
		expect(tasks.find((t) => t.name === "nuke")?.destructive).toBe(true);
	});
});
