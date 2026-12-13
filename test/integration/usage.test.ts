import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Glob } from "bun";
import type { UsageEnd, UsageStart } from "~/core/usage";
import type { TaskUsage, UsageReport } from "~/core/usage-report";
import { copyFixture, runCli } from "./helpers";

/** A clean environment: no CI, no agent markers, not nested, recording on. */
const PERSON: Record<string, string> = {
	CI: "",
	DOBUN_NO_USAGE: "",
	DOBUN_NESTED: "",
	DOBUN_VIA: "",
	AI_AGENT: "",
	CLAUDECODE: "",
	CODEX_SANDBOX: "",
	CODEX_THREAD_ID: "",
	CURSOR_AGENT: "",
	GEMINI_CLI: "",
};

function readLog(dir: string): {
	starts: UsageStart[];
	ends: UsageEnd[];
} {
	const path = join(dir, ".dobun", "usage.jsonl");
	const records = existsSync(path)
		? readFileSync(path, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as UsageStart & UsageEnd)
		: [];
	return {
		starts: records.filter((r) => r.end === undefined),
		ends: records.filter((r) => r.end !== undefined),
	};
}

async function report(dir: string, env: Record<string, string> = PERSON): Promise<UsageReport> {
	const result = await runCli(
		dir,
		[
			"usage",
			"--json",
		],
		env,
	);
	expect(result.exitCode).toBe(0);
	return JSON.parse(result.stdout) as UsageReport;
}

const find = (r: UsageReport, name: string): TaskUsage => r.tasks.find((t) => t.name === name) as TaskUsage;

describe("usage log", () => {
	let dir: string;
	beforeAll(async () => {
		dir = copyFixture("usage");
		const runs: [
			string[],
			Record<string, string>,
		][] = [
			[
				[
					"feed",
					"C-1",
					"--source",
					"eco",
					"--verbose",
					"--mode",
					"prod",
				],
				PERSON,
			],
			[
				[
					"test",
				],
				{
					...PERSON,
					AI_AGENT: "claude-code_2-1-312",
				},
			],
			[
				[
					"nest",
				],
				PERSON,
			],
			[
				[
					"hooks",
					"run",
					"pre-commit",
				],
				PERSON,
			],
		];
		for (const [args, env] of runs) {
			const result = await runCli(dir, args, env);
			expect(result.exitCode).toBe(0);
		}
	});

	test("each run: what was asked for, the flags given (choice values only), mode, who", () => {
		const { starts, ends } = readLog(dir);
		const feed = starts.find((s) => s.tasks[0] === "feed");
		expect(feed).toMatchObject({
			via: "cli",
			tasks: [
				"feed",
			],
			ran: [
				"feed",
			],
			flags: [
				"source=eco",
				"id",
				"verbose",
			],
			mode: "prod",
		});
		expect(feed?.agent).toBeUndefined();
		expect(JSON.stringify(feed)).not.toContain("C-1");
		const end = ends.find((e) => e.end === feed?.id);
		expect(end?.ok).toBe(true);
		expect(typeof end?.ms?.feed).toBe("number");
		expect(starts.find((s) => s.tasks[0] === "test")).toMatchObject({
			agent: "claude-code",
			ran: [
				"build",
				"test",
			],
			mode: "dev",
		});
	});

	test("a dobun run inside a task is nested; a hook run names its hook", () => {
		const { starts } = readLog(dir);
		expect(starts.find((s) => s.via === "nested")?.tasks).toEqual([
			"build",
		]);
		expect(starts.find((s) => s.via === "hook")).toMatchObject({
			hook: "pre-commit",
			tasks: [
				"hooks:pre-commit",
			],
		});
	});

	test("not recorded: --dry, DOBUN_NO_USAGE=1, CI", async () => {
		const before = readLog(dir).starts.length;
		for (const [args, env] of [
			[
				[
					"--dry",
					"build",
				],
				PERSON,
			],
			[
				[
					"build",
				],
				{
					...PERSON,
					DOBUN_NO_USAGE: "1",
				},
			],
			[
				[
					"build",
				],
				{
					...PERSON,
					CI: "true",
				},
			],
		] as const) {
			expect(
				(
					await runCli(
						dir,
						[
							...args,
						],
						env,
					)
				).exitCode,
			).toBe(0);
		}
		expect(readLog(dir).starts.length).toBe(before);
	});

	test("dobun usage --json: every task, its runs, last run and flags; never-run tasks flagged", async () => {
		const r = await report(dir);
		// feed, test, nest, the build nest runs, the hook
		expect(r.runs).toBe(5);
		expect(r.tasks.map((t) => t.name).sort()).toEqual([
			"build",
			"deploy",
			"feed",
			"lint",
			"nest",
			"stale",
			"test",
		]);
		expect(find(r, "feed")).toMatchObject({
			runs: 1,
			you: 1,
			agent: 0,
			neverRun: false,
		});
		expect(typeof find(r, "feed").last).toBe("number");
		expect(find(r, "test")).toMatchObject({
			you: 0,
			agent: 1,
		});
		expect(find(r, "build")).toMatchObject({
			runs: 2,
			dep: 2,
		});
		// A CI workflow names deploy, but only runs dobun recorded count.
		for (const name of [
			"stale",
			"deploy",
			"lint",
		]) {
			expect(find(r, name)).toMatchObject({
				runs: 0,
				neverRun: true,
			});
		}
		expect(find(r, "feed").flags.find((f) => f.flag === "source")).toMatchObject({
			given: 1,
			values: {
				eco: 1,
			},
		});
		expect(r.modes).toEqual([
			{
				name: "dev",
				runs: 4,
			},
			{
				name: "prod",
				runs: 1,
			},
		]);
		expect(r.hooks).toEqual([
			{
				name: "pre-commit",
				runs: 1,
			},
		]);
	});

	test("the report, and one task's view", async () => {
		const text = await runCli(
			dir,
			[
				"usage",
			],
			PERSON,
		);
		expect(text.exitCode).toBe(0);
		expect(text.stdout).toContain("5 runs recorded since");
		expect(text.stdout).toContain("ran — 4 of 7 tasks");
		expect(text.stdout).toContain("never run — 3 of 7 tasks");
		expect(text.stdout).toMatch(/○ stale/);
		expect(text.stdout).toMatch(/○ deploy/);

		const one = await runCli(
			dir,
			[
				"usage",
				"feed",
			],
			PERSON,
		);
		expect(one.exitCode).toBe(0);
		expect(one.stdout).toContain("you 1 · agents 0");
		expect(one.stdout).toContain("--source");
		expect(one.stdout).toContain("eco 1");

		const json = await runCli(
			dir,
			[
				"usage",
				"stale",
				"--json",
			],
			PERSON,
		);
		expect(json.exitCode).toBe(0);
		expect(JSON.parse(json.stdout)).toMatchObject({
			name: "stale",
			runs: 0,
			neverRun: true,
		});

		const unknown = await runCli(
			dir,
			[
				"usage",
				"nope",
			],
			PERSON,
		);
		expect(unknown.exitCode).toBe(2);
		expect(unknown.stderr).toContain('Unknown task "nope"');

		const badSince = await runCli(
			dir,
			[
				"usage",
				"--since",
				"soon",
			],
			PERSON,
		);
		expect(badSince.exitCode).toBe(2);
	});

	test("shell history is never read: a task typed there is still never run", async () => {
		const home = mkdtempSync(join(tmpdir(), "dobun-usage-home-"));
		const history = join(home, "zsh_history");
		const line = ": 1787472697:0;cd somewhere && bunx dobun stale\n";
		writeFileSync(history, line);
		for (const name of [
			".zsh_history",
			".bash_history",
		]) {
			writeFileSync(join(home, name), line);
		}
		const result = await runCli(
			dir,
			[
				"usage",
				"--json",
			],
			{
				...PERSON,
				HISTFILE: history,
				HOME: home,
				USERPROFILE: home,
				APPDATA: home,
				XDG_DATA_HOME: home,
			},
		);
		expect(result.exitCode).toBe(0);
		const r = JSON.parse(result.stdout) as Record<string, unknown> & UsageReport;
		expect(find(r, "stale")).toMatchObject({
			runs: 0,
			neverRun: true,
		});
		expect(r.history).toBeUndefined();
	});
});

describe("no shell history anywhere", () => {
	test("no source file names a shell history file or variable", () => {
		const src = join(import.meta.dir, "..", "..", "src");
		const offenders: string[] = [];
		for (const rel of new Glob("**/*.ts").scanSync({
			cwd: src,
		})) {
			const text = readFileSync(join(src, rel), "utf8");
			if (/HISTFILE|_history\b|ConsoleHost_history|fish_history|readShellHistory/.test(text)) {
				offenders.push(rel);
			}
		}
		expect(offenders).toEqual([]);
		expect(existsSync(join(src, "core", "history.ts"))).toBe(false);
	});
});
