import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { copyFixture, runCli } from "./helpers";

describe("dobun list", () => {
	test("renders the grouped task list", async () => {
		const { exitCode, stdout } = await runCli(copyFixture("basic"), []);
		expect(exitCode).toBe(0);
		expect(stdout).toMatchSnapshot();
	});

	test("ls --json emits the task model", async () => {
		const { exitCode, stdout } = await runCli(copyFixture("basic"), [
			"ls",
			"--json",
		]);
		expect(exitCode).toBe(0);
		const parsed = JSON.parse(stdout);
		expect(parsed.tasks.map((t: { name: string }) => t.name)).toEqual([
			"docker:up",
			"db:reset",
			"build",
			"rest:dep",
			"rest:echo",
			"greet",
		]);
		const greet = parsed.tasks.find((t: { name: string }) => t.name === "greet");
		expect(greet.args.name).toEqual({
			choices: null,
			schema: false,
			type: "string",
			short: null,
			default: "world",
			required: false,
			description: "Who to greet",
		});
		// Agents read each task's flags as JSON Schema.
		expect(greet.flags).toEqual({
			type: "object",
			properties: {
				name: {
					type: "string",
					description: "Who to greet",
					default: "world",
				},
			},
			additionalProperties: false,
		});
		expect(parsed.tasks.find((t: { name: string }) => t.name === "build").flags).toEqual({
			type: "object",
			properties: {},
			additionalProperties: false,
		});
		const dbReset = parsed.tasks.find((t: { name: string }) => t.name === "db:reset");
		expect(dbReset.deps).toEqual([
			"docker:up",
		]);
	});

	test("cycle fixture exits 3 with the cycle path", async () => {
		const { exitCode, stderr } = await runCli(copyFixture("cycle"), []);
		expect(exitCode).toBe(3);
		expect(stderr).toContain("a -> b -> c -> a");
	});

	test("missing do.ts exits 3 with guidance", async () => {
		const { mkdtempSync } = await import("node:fs");
		const { tmpdir } = await import("node:os");
		const empty = mkdtempSync(join(tmpdir(), "dobun-empty-"));
		const { exitCode, stderr } = await runCli(empty, []);
		expect(exitCode).toBe(3);
		expect(stderr).toContain("No do.ts found");
	});

	test("--help prints usage", async () => {
		const { exitCode, stdout } = await runCli(copyFixture("basic"), [
			"--help",
		]);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("Usage");
		expect(stdout).toContain("dobun <task>");
	});

	test("<command> --help prints that command's help", async () => {
		const { exitCode, stdout } = await runCli(copyFixture("basic"), [
			"bg",
			"--help",
		]);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("dobun bg logs <run>");
		expect(stdout).toContain("--follow");
		expect(stdout).not.toContain("--github-output");
	});

	test("ls --json: required and enum flags in the schema", async () => {
		const { copyFixture } = await import("./helpers");
		const { exitCode, stdout } = await runCli(copyFixture("release"), [
			"ls",
			"--json",
		]);
		expect(exitCode).toBe(0);
		const logs = JSON.parse(stdout).tasks.find((t: { name: string }) => t.name === "logs");
		expect(logs.flags.required).toEqual([
			"svc",
		]);
		expect(logs.flags.properties.svc).toEqual({
			type: "string",
			enum: [
				"api",
				"web",
			],
		});
	});

	test("--version prints the package version", async () => {
		const { exitCode, stdout } = await runCli(copyFixture("basic"), [
			"--version",
		]);
		expect(exitCode).toBe(0);
		expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
	});
});
