/** Runner flags: extraction and short forms. */

import { describe, expect, test } from "bun:test";
import { extractRunnerFlags, parseCli } from "~/cli/parse";
import { DobunError } from "~/core/errors";

describe("extractRunnerFlags", () => {
	test("pulls runner flags out of a task's argv", () => {
		expect(
			extractRunnerFlags(
				[
					"--mode",
					"prod",
					"--dry-run",
					"--yes",
					"--from=typegen",
				],
				new Set(),
			),
		).toEqual({
			argv: [
				"--dry-run",
			],
			mode: "prod",
			yes: true,
			from: "typegen",
		});
	});

	test("a task that declares the flag keeps it", () => {
		expect(
			extractRunnerFlags(
				[
					"--mode",
					"fast",
				],
				new Set([
					"mode",
				]),
			),
		).toEqual({
			argv: [
				"--mode",
				"fast",
			],
		});
	});

	test("a value-less --mode is a usage error", () => {
		expect(() =>
			extractRunnerFlags(
				[
					"--mode",
				],
				new Set(),
			),
		).toThrow(DobunError);
	});
});

describe("short runner flags and bg logs -f", () => {
	test("-y and -m after the task name, unless the task claims the alias", () => {
		expect(
			extractRunnerFlags(
				[
					"-m",
					"prod",
					"-y",
				],
				new Set(),
			),
		).toEqual({
			argv: [],
			mode: "prod",
			yes: true,
		});
		expect(
			extractRunnerFlags(
				[
					"-y",
				],
				new Set(),
				new Set([
					"y",
				]),
			),
		).toEqual({
			argv: [
				"-y",
			],
		});
	});

	test("bg logs -f follows", () => {
		expect(
			parseCli([
				"bg",
				"logs",
				"dev",
				"-f",
			]).command,
		).toEqual({
			kind: "bg-logs",
			task: "dev",
			follow: true,
		});
	});
});
