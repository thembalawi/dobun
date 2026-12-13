import { describe, expect, test } from "bun:test";
import type { Task } from "~/core/model";
import type { ReportTask } from "~/core/report";
import {
	assignLanes,
	buildReport,
	criticalPath,
	formatMs,
	formatResumeHint,
	formatSummary,
	resumeCommand,
	toChromeTrace,
} from "~/core/report";
import type { TaskResult } from "~/core/scheduler";
import { TASK_EXTRAS } from "./task-extras";

function makeTask(name: string, deps: string[] = [], persistent = false): Task {
	return {
		name,
		desc: undefined,
		group: undefined,
		...TASK_EXTRAS,
		deps,
		depEdges: deps.map((dep) => ({
			task: dep,
			optional: false,
			condition: undefined,
		})),
		env: undefined,
		args: {},
		inputs: [],
		outputs: [],
		watch: [],
		persistent,
		ready: undefined,
		retry: undefined,
		timeoutMs: undefined,
		cwd: process.cwd(),
		run: () => {},
		sourceConfig: "do.ts",
		localName: name,
	};
}

describe("criticalPath", () => {
	test("diamond: picks the slower branch", () => {
		// a -> (b: 300ms, c: 100ms) -> d
		const planned = [
			makeTask("a"),
			makeTask("b", [
				"a",
			]),
			makeTask("c", [
				"a",
			]),
			makeTask("d", [
				"b",
				"c",
			]),
		];
		const durations: Record<string, number> = {
			a: 50,
			b: 300,
			c: 100,
			d: 20,
		};
		const result = criticalPath(planned, (name) => durations[name]);
		expect(result.path).toEqual([
			"a",
			"b",
			"d",
		]);
		expect(result.totalMs).toBe(370);
	});

	test("skipped tasks do not participate", () => {
		const planned = [
			makeTask("a"),
			makeTask("b", [
				"a",
			]),
		];
		const result = criticalPath(planned, (name) => (name === "a" ? 100 : undefined));
		expect(result.path).toEqual([
			"a",
		]);
		expect(result.totalMs).toBe(100);
	});
});

describe("assignLanes", () => {
	test("overlapping tasks get distinct lanes; sequential reuse lane 0", () => {
		const tasks: ReportTask[] = [
			{
				name: "a",
				status: "ok",
				durationMs: 100,
				startMs: 0,
				endMs: 100,
				cache: "disabled",
			},
			{
				name: "b",
				status: "ok",
				durationMs: 100,
				startMs: 100,
				endMs: 200,
				cache: "disabled",
			},
			{
				name: "c",
				status: "ok",
				durationMs: 150,
				startMs: 120,
				endMs: 270,
				cache: "disabled",
			},
		];
		const lanes = assignLanes(tasks);
		expect(lanes.get("a")).toBe(0);
		expect(lanes.get("b")).toBe(0);
		expect(lanes.get("c")).toBe(1);
	});
});

describe("toChromeTrace", () => {
	test("emits X slices in microseconds", () => {
		const results = new Map<string, TaskResult>([
			[
				"a",
				{
					name: "a",
					status: "ok",
					durationMs: 100,
					startedAt: 1000,
					endedAt: 1100,
				},
			],
		]);
		const report = buildReport({
			planned: [
				makeTask("a"),
			],
			results,
			services: new Set(),
			runStart: 1000,
			runEnd: 1100,
			wallStart: Date.now(),
		});
		const events = toChromeTrace(report) as {
			ph: string;
			ts?: number;
			dur?: number;
			name: string;
		}[];
		const slice = events.find((e) => e.ph === "X");
		expect(slice?.name).toBe("a");
		expect(slice?.ts).toBe(0);
		expect(slice?.dur).toBe(100_000);
	});
});

describe("buildReport", () => {
	test("services map to running; cache hits counted", () => {
		const results = new Map<string, TaskResult>([
			[
				"svc",
				{
					name: "svc",
					status: "ok",
					durationMs: 0,
					startedAt: 0,
				},
			],
			[
				"cached",
				{
					name: "cached",
					status: "ok",
					durationMs: 0,
					startedAt: 5,
					endedAt: 5,
					cached: true,
				},
			],
		]);
		const report = buildReport({
			planned: [
				makeTask("svc", [], true),
				makeTask("cached"),
			],
			results,
			services: new Set([
				"svc",
			]),
			runStart: 0,
			runEnd: 100,
			wallStart: Date.now(),
		});
		const svc = report.tasks.find((t) => t.name === "svc");
		expect(svc?.status).toBe("running");
		expect(svc?.endMs).toBeUndefined();
		const cached = report.tasks.find((t) => t.name === "cached");
		expect(cached?.cache).toBe("hit");
		expect(report.summary).toEqual({
			ok: 1,
			failed: 0,
			skipped: 0,
			cached: 1,
			running: 1,
		});
		expect(report.ok).toBe(true);
	});
});

describe("formatMs", () => {
	test("ms below a second, decimal seconds above", () => {
		expect(formatMs(412)).toBe("412ms");
		expect(formatMs(3200)).toBe("3.2s");
	});
});

function result(
	name: string,
	status: TaskResult["status"],
	extra: Partial<TaskResult> = {},
): [
	string,
	TaskResult,
] {
	return [
		name,
		{
			name,
			status,
			durationMs: 100,
			...(status === "ok" || status === "failed"
				? {
						startedAt: 0,
						endedAt: 100,
					}
				: {}),
			...extra,
		},
	];
}

describe("buildReport statuses", () => {
	test("failed, skipped, aborted and never-reached tasks; errors and attempts are kept", () => {
		const planned = [
			makeTask("a"),
			makeTask("b", [
				"a",
			]),
			makeTask("c", [
				"b",
			]),
			makeTask("d"),
			makeTask("e"),
		];
		const report = buildReport({
			planned,
			results: new Map([
				result("a", "ok", {
					attempts: 2,
				}),
				result("b", "failed", {
					error: "boom",
				}),
				result("c", "skipped"),
				result("d", "aborted"),
			]),
			services: new Set(),
			runStart: 0,
			runEnd: 250,
			wallStart: 0,
		});
		expect(report.ok).toBe(false);
		expect(report.summary).toEqual({
			ok: 1,
			failed: 1,
			skipped: 3,
			cached: 0,
			running: 0,
		});
		const byName = new Map(
			report.tasks.map((t) => [
				t.name,
				t,
			]),
		);
		expect(byName.get("a")?.attempts).toBe(2);
		expect(byName.get("b")?.error).toBe("boom");
		expect(byName.get("e")?.status).toBe("aborted");
		expect(byName.get("e")?.startMs).toBeUndefined();
	});

	test("an empty run has parallelism 1 and no critical path", () => {
		const report = buildReport({
			planned: [],
			results: new Map(),
			services: new Set(),
			runStart: 5,
			runEnd: 5,
			wallStart: 0,
		});
		expect(report.timing.parallelism).toBe(1);
		expect(report.timing.criticalPath).toEqual([]);
		expect(report.ok).toBe(true);
	});
});

describe("formatSummary", () => {
	const planned = [
		makeTask("a"),
		makeTask("b", [
			"a",
		]),
		makeTask("svc", [], true),
		makeTask("c"),
		makeTask("d"),
	];

	test("counts every status and names the critical path", () => {
		const report = buildReport({
			planned,
			results: new Map([
				result("a", "ok", {
					cached: true,
				}),
				result("b", "ok", {
					startedAt: 100,
					endedAt: 1600,
					durationMs: 1500,
				}),
				result("svc", "ok"),
				result("c", "failed"),
				result("d", "skipped"),
			]),
			services: new Set([
				"svc",
			]),
			runStart: 0,
			runEnd: 1600,
			wallStart: 0,
		});
		const line = formatSummary(report);
		expect(line).toContain("2 ok (1 cached)");
		expect(line).toContain("1 failed");
		expect(line).toContain("1 skipped");
		expect(line).toContain("1 running");
		expect(line).toContain("1.6s total");
		expect(line).toContain("critical path");
		expect(line).toContain("a → b");
	});

	test("a single task has no critical path part", () => {
		const report = buildReport({
			planned: [
				makeTask("solo"),
			],
			results: new Map([
				result("solo", "ok"),
			]),
			services: new Set(),
			runStart: 0,
			runEnd: 100,
			wallStart: 0,
		});
		expect(formatSummary(report)).toContain("— 1 ok · 100ms total");
		expect(formatSummary(report)).not.toContain("critical path");
	});
});

describe("resumeCommand", () => {
	const gate = {
		name: "gate",
		steps: [
			"lint",
			"test",
			"build",
		],
	};
	const base = {
		bin: "dobun",
		target: gate,
		mode: "dev",
		defaultMode: "dev",
		until: undefined,
		targetArgv: [] as string[],
		rest: [] as string[],
	};
	const failedAtTest = new Map([
		result("lint", "ok"),
		result("test", "failed"),
		result("build", "skipped"),
		result("gate", "skipped"),
	]);

	test("resumes at the first step that did not succeed", () => {
		expect(
			resumeCommand({
				...base,
				results: failedAtTest,
			}),
		).toBe("dobun --from test gate");
	});

	test("keeps a non-default mode, --until, task argv and passthrough args, quoted", () => {
		expect(
			resumeCommand({
				...base,
				results: failedAtTest,
				mode: "prod",
				until: "build",
				targetArgv: [
					"--tag",
					"v 1",
				],
				rest: [
					"--watch",
					"it's",
				],
			}),
		).toBe("dobun --mode prod --from test --until build gate --tag 'v 1' -- --watch 'it'\\''s'");
	});

	test("a failure inside a step's dependency resumes at that step", () => {
		expect(
			resumeCommand({
				...base,
				results: new Map([
					result("lint", "ok"),
					result("test-dep", "failed"),
					result("test", "skipped"),
				]),
			}),
		).toBe("dobun --from test gate");
	});

	test("nothing to resume: no target, no steps, nothing failed, or the first step failed", () => {
		expect(
			resumeCommand({
				...base,
				target: undefined,
				results: failedAtTest,
			}),
		).toBeUndefined();
		expect(
			resumeCommand({
				...base,
				target: {
					name: "gate",
					steps: [],
				},
				results: failedAtTest,
			}),
		).toBeUndefined();
		expect(
			resumeCommand({
				...base,
				results: new Map([
					result("lint", "ok"),
					result("test", "aborted"),
				]),
			}),
		).toBeUndefined();
		expect(
			resumeCommand({
				...base,
				results: new Map([
					result("lint", "failed"),
				]),
			}),
		).toBeUndefined();
		expect(
			resumeCommand({
				...base,
				results: new Map([
					result("lint", "ok"),
					result("test", "ok"),
					result("build", "ok"),
					result("other", "failed"),
				]),
			}),
		).toBeUndefined();
	});

	test("formatResumeHint labels the command", () => {
		expect(formatResumeHint("dobun --from test gate")).toContain("resume:");
		expect(formatResumeHint("dobun --from test gate")).toContain("dobun --from test gate");
	});
});
