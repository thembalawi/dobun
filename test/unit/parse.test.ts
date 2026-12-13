import { describe, expect, test } from "bun:test";
import { parseCli } from "~/cli/parse";
import { DobunError } from "~/core/errors";

describe("parseCli", () => {
	test("no args -> list", () => {
		expect(parseCli([]).command).toEqual({
			kind: "list",
		});
	});

	test("ls --json", () => {
		const { command, flags } = parseCli([
			"ls",
			"--json",
		]);
		expect(command.kind).toBe("list");
		expect(flags.json).toBe(true);
	});

	test("single task run", () => {
		const { command } = parseCli([
			"build",
		]);
		expect(command).toEqual({
			kind: "run",
			tasks: [
				"build",
			],
			taskArgv: [],
			rest: [],
		});
	});

	test("multiple tasks", () => {
		const { command } = parseCli([
			"build",
			"test",
		]);
		expect(command).toEqual({
			kind: "run",
			tasks: [
				"build",
				"test",
			],
			taskArgv: [],
			rest: [],
		});
	});

	test("task flags stay unparsed for the task", () => {
		const { command } = parseCli([
			"deploy",
			"--dry-run",
			"-v",
			"value",
		]);
		expect(command).toEqual({
			kind: "run",
			tasks: [
				"deploy",
			],
			taskArgv: [
				"--dry-run",
				"-v",
				"value",
			],
			rest: [],
		});
	});

	test("rest after -- is captured verbatim", () => {
		const { command } = parseCli([
			"exec",
			"--",
			"--raw",
			"-x",
			"pos",
		]);
		expect(command).toEqual({
			kind: "run",
			tasks: [
				"exec",
			],
			taskArgv: [],
			rest: [
				"--raw",
				"-x",
				"pos",
			],
		});
	});

	test("global flags before the task", () => {
		const { command, flags } = parseCli([
			"--watch",
			"-j",
			"4",
			"--continue",
			"dev",
		]);
		expect(command.kind).toBe("run");
		expect(flags.watch).toBe(true);
		expect(flags.concurrency).toBe(4);
		expect(flags.continueOnError).toBe(true);
	});

	test("--dry and --dry=json", () => {
		expect(
			parseCli([
				"--dry",
				"build",
			]).flags.dry,
		).toBe("text");
		expect(
			parseCli([
				"--dry=json",
				"build",
			]).flags.dry,
		).toBe("json");
	});

	test("--no-color maps to color=never", () => {
		expect(
			parseCli([
				"--no-color",
			]).flags.color,
		).toBe("never");
	});

	test("--print-env <task>", () => {
		const { command } = parseCli([
			"--print-env",
			"deploy",
		]);
		expect(command).toEqual({
			kind: "print-env",
			task: "deploy",
		});
	});

	test("graph --dot", () => {
		expect(
			parseCli([
				"graph",
				"--dot",
			]).command,
		).toEqual({
			kind: "graph",
			dot: true,
		});
	});

	test("completion shell positional", () => {
		expect(
			parseCli([
				"completion",
				"zsh",
			]).command,
		).toEqual({
			kind: "completion",
			shell: "zsh",
		});
	});

	test("__complete words pass through raw", () => {
		const { command } = parseCli([
			"__complete",
			"dobun",
			"de",
			"--flag",
		]);
		expect(command).toEqual({
			kind: "complete",
			words: [
				"dobun",
				"de",
				"--flag",
			],
		});
	});

	test("unknown global flag before task is a usage error", () => {
		expect(() =>
			parseCli([
				"--nope",
				"build",
			]),
		).toThrow(DobunError);
	});

	test("invalid concurrency is a usage error", () => {
		expect(() =>
			parseCli([
				"-j",
				"zero",
				"build",
			]),
		).toThrow("--concurrency");
	});

	test("filter is repeatable", () => {
		expect(
			parseCli([
				"-F",
				"api",
				"--filter",
				"web",
				"build",
			]).flags.filter,
		).toEqual([
			"api",
			"web",
		]);
	});

	test("--reveal goes with --print-env, and only there", () => {
		const parsed = parseCli([
			"--print-env",
			"deploy",
			"--reveal",
		]);
		expect(parsed.command.kind).toBe("print-env");
		expect(parsed.flags.reveal).toBe(true);
		expect(
			parseCli([
				"--print-env",
				"deploy",
			]).flags.reveal,
		).toBe(false);
		expect(() =>
			parseCli([
				"--reveal",
				"build",
			]),
		).toThrow("--reveal only works with --print-env");
	});

	test("choices are enforced from the registry", () => {
		expect(() =>
			parseCli([
				"--color=loud",
			]),
		).toThrow('Invalid value "loud" for --color. Expected one of: auto, always, never.');
		expect(() =>
			parseCli([
				"--dry=yaml",
				"build",
			]),
		).toThrow('Invalid value "yaml" for --dry. Expected one of: json.');
		expect(
			parseCli([
				"--log-order",
				"grouped",
				"--output-logs=errors-only",
				"build",
			]).flags,
		).toMatchObject({
			logOrder: "grouped",
			outputLogs: "errors-only",
		});
	});

	test("--help: global, or the help of the command it follows", () => {
		expect(
			parseCli([
				"--help",
			]).command,
		).toEqual({
			kind: "help",
		});
		expect(
			parseCli([
				"bg",
				"--help",
			]).command,
		).toEqual({
			kind: "help",
			command: "bg",
		});
		expect(
			parseCli([
				"usage",
				"-h",
			]).command,
		).toEqual({
			kind: "help",
			command: "usage",
		});
		expect(
			parseCli([
				"ci",
				"--help",
			]).command,
		).toEqual({
			kind: "help",
			command: "ci",
		});
		// After a task name, --help belongs to the task (its own help).
		const task = parseCli([
			"build",
			"--help",
		]);
		expect(task.command).toMatchObject({
			kind: "run",
			tasks: [
				"build",
			],
			taskArgv: [
				"--help",
			],
		});
	});

	test("usage takes no shell-history flag", () => {
		expect(() =>
			parseCli([
				"usage",
				"--no-history",
			]),
		).toThrow("Unknown option");
		expect(
			parseCli([
				"usage",
				"db",
				"reset",
			]).command,
		).toMatchObject({
			kind: "usage",
			task: [
				"db",
				"reset",
			],
		});
	});
});
