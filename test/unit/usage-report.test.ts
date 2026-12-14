import { describe, expect, test } from "bun:test";
import type { HookSpec } from "~/core/model";
import type { UsageEnd, UsageStart } from "~/core/usage";
import type { UsageInput } from "~/core/usage-report";
import { analyzeUsage, YOUNG_MS } from "~/core/usage-report";
import { doTask, project } from "./usage-helpers";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;

let ids = 0;
function run(tasks: string[], extra: Partial<UsageStart> = {}): UsageStart {
	ids++;
	return {
		id: `r${ids}`,
		t: NOW - DAY,
		via: "cli",
		tasks,
		ran: tasks,
		...extra,
	};
}

const tasks = [
	doTask("build", "echo build"),
	doTask("test", {
		deps: [
			"build",
		],
		run: "echo test",
	}),
	doTask("feed", {
		args: {
			source: {
				type: "string",
				choices: [
					"eco",
					"all",
					"none",
				],
				default: "all",
			},
			verbose: {
				type: "boolean",
			},
			late: {
				type: "boolean",
			},
		},
		run: "echo feed",
	}),
	doTask("deploy", "echo deploy"),
	doTask("certs", "echo certs"),
	doTask("dev", {
		deps: [
			"certs",
		],
		persistent: true,
		run: "echo dev",
	}),
	doTask("old", {
		deps: [
			"older",
		],
		run: "echo old",
	}),
	doTask("older", "echo older"),
	doTask("hooks:pre-commit", {
		steps: [
			"lintfix",
		],
	}),
	doTask("lintfix", "echo fix"),
];
tasks[8] = {
	...(tasks[8] as (typeof tasks)[number]),
	kind: "hook",
};

function input(over: Partial<UsageInput> = {}): UsageInput {
	return {
		project: project(tasks, {
			modes: [
				"dev",
				"prod",
			],
			hooks: new Map<string, HookSpec>([
				[
					"pre-commit",
					{
						task: "hooks:pre-commit",
						restage: false,
					},
				],
			]),
		}),
		starts: [],
		ends: new Map(),
		seen: {},
		now: NOW,
		...over,
	};
}

describe("analyzeUsage", () => {
	const starts = [
		run(
			[
				"test",
			],
			{
				ran: [
					"build",
					"test",
				],
				mode: "dev",
			},
		),
		run(
			[
				"test",
			],
			{
				ran: [
					"build",
					"test",
				],
				agent: "claude-code",
				mode: "dev",
				t: NOW - 2 * DAY,
			},
		),
		run(
			[
				"hooks:pre-commit",
			],
			{
				via: "hook",
				hook: "pre-commit",
				ran: [
					"lintfix",
					"hooks:pre-commit",
				],
			},
		),
		run(
			[
				"build",
			],
			{
				via: "nested",
				t: NOW - 3 * DAY,
			},
		),
		run(
			[
				"dev",
			],
			{
				ran: [
					"certs",
					"dev",
				],
				mode: "prod",
			},
		),
	];
	const ends = new Map<string, UsageEnd>([
		[
			starts[0]?.id as string,
			{
				end: starts[0]?.id as string,
				t: NOW,
				ok: false,
				ms: {
					build: 100,
					test: 300,
				},
				failed: [
					"test",
				],
			},
		],
		[
			starts[1]?.id as string,
			{
				end: starts[1]?.id as string,
				t: NOW,
				ok: true,
				ms: {
					test: 100,
				},
				cached: [
					"build",
				],
			},
		],
	]);
	const report = analyzeUsage(
		input({
			starts,
			ends,
		}),
	);
	const byName = (name: string) => report.tasks.find((t) => t.name === name);

	test("every task is listed with its run count and last run", () => {
		expect(report.tasks.map((t) => t.name).sort()).toEqual([
			"build",
			"certs",
			"deploy",
			"dev",
			"feed",
			"lintfix",
			"old",
			"older",
			"test",
		]);
		expect(byName("test")).toMatchObject({
			runs: 2,
			you: 1,
			agent: 1,
			dep: 0,
			neverRun: false,
			avgMs: 200,
			fails: 1,
			last: NOW - DAY,
		});
		// Twice as test's dep, once as a nested run.
		expect(byName("build")).toMatchObject({
			runs: 3,
			you: 0,
			dep: 3,
			avgMs: 100,
			last: NOW - DAY,
		});
		expect(byName("lintfix")).toMatchObject({
			runs: 1,
			dep: 1,
		});
		expect(byName("dev")?.service).toBe(true);
		expect(report.tasks.some((t) => t.name === "hooks:pre-commit")).toBe(false);
		expect(report.runs).toBe(5);
		expect(report.firstRun).toBe(NOW - 3 * DAY);
	});

	test("tasks no run planned are never run, however they relate to others", () => {
		const never = report.tasks.filter((t) => t.neverRun).map((t) => t.name);
		expect(never.sort()).toEqual([
			"deploy",
			"feed",
			"old",
			"older",
		]);
		expect(byName("deploy")).toMatchObject({
			runs: 0,
			you: 0,
			fails: 0,
		});
		expect(byName("deploy")?.last).toBeUndefined();
	});

	test("most runs first, never-run tasks last", () => {
		expect(report.tasks[0]?.name).toBe("build");
		const firstNever = report.tasks.findIndex((t) => t.neverRun);
		expect(report.tasks.slice(firstNever).every((t) => t.neverRun)).toBe(true);
	});

	test("modes and hooks", () => {
		expect(report.modes).toEqual([
			{
				name: "dev",
				runs: 2,
			},
			{
				name: "prod",
				runs: 1,
			},
		]);
		expect(report.hooks).toEqual([
			{
				name: "pre-commit",
				runs: 1,
			},
		]);
		expect(byName("hooks:pre-commit")).toBeUndefined();
	});

	test("--since drops older runs", () => {
		const recent = analyzeUsage(
			input({
				starts,
				ends,
				since: NOW - 1.5 * DAY,
			}),
		);
		expect(recent.runs).toBe(3);
		expect(recent.since).toBe(NOW - 1.5 * DAY);
		expect(recent.tasks.find((t) => t.name === "test")).toMatchObject({
			runs: 1,
			you: 1,
			agent: 0,
		});
		expect(recent.tasks.find((t) => t.name === "build")?.runs).toBe(1);
	});

	test("an empty log: every task never run", () => {
		const empty = analyzeUsage(input());
		expect(empty.runs).toBe(0);
		expect(empty.firstRun).toBeUndefined();
		expect(empty.tasks.every((t) => t.neverRun)).toBe(true);
	});
});

describe("flag usage", () => {
	const feedRuns = (count: number, flags: string[][]): UsageStart[] =>
		Array.from(
			{
				length: count,
			},
			(_, i) =>
				run(
					[
						"feed",
					],
					{
						t: NOW - (i + 1) * 1000,
						flags: flags[i] ?? [],
					},
				),
		);

	test("times given, runs since the flag appeared, choice values", () => {
		const report = analyzeUsage(
			input({
				starts: feedRuns(4, [
					[
						"source=eco",
					],
					[
						"source=eco",
						"verbose",
					],
				]),
				seen: {
					"feed --late": NOW - 2500,
				},
			}),
		);
		const feed = report.tasks.find((t) => t.name === "feed");
		const flag = (name: string) => feed?.flags.find((f) => f.flag === name);
		expect(flag("verbose")).toEqual({
			flag: "verbose",
			given: 1,
			runs: 4,
		});
		// Added after two of the runs: only the later runs count.
		expect(flag("late")).toMatchObject({
			given: 0,
			runs: 2,
		});
		expect(flag("source")).toEqual({
			flag: "source",
			given: 2,
			runs: 4,
			values: {
				eco: 2,
			},
		});
	});

	test("tracking age comes from the oldest seen mark", () => {
		const report = analyzeUsage(
			input({
				seen: {
					build: NOW - YOUNG_MS,
					test: NOW,
				},
			}),
		);
		expect(report.trackedSince).toBe(NOW - YOUNG_MS);
		expect(report.tasks.find((t) => t.name === "test")?.firstSeen).toBe(NOW);
	});
});
