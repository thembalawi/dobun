/** GitHub helpers: outputs, annotations, workflow YAML. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	annotationsFromOutput,
	appendStepSummary,
	formatAnnotation,
	githubBase,
	inGithubActions,
	outputKey,
	summaryMarkdown,
	writeGithubOutputs,
} from "~/core/github";
import type { RunReport } from "~/core/report";

const scratch = mkdtempSync(join(tmpdir(), "dobun-core-"));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

describe("GitHub output helpers", () => {
	const report: RunReport = {
		ok: false,
		startedAt: new Date(0).toISOString(),
		tasks: [
			{
				name: "lint",
				status: "ok",
				durationMs: 1200,
				cache: "hit",
			},
			{
				name: "test",
				status: "failed",
				durationMs: 30,
				cache: "miss",
			},
		],
		summary: {
			ok: 1,
			failed: 1,
			skipped: 0,
			cached: 1,
			running: 0,
		},
		timing: {
			totalMs: 1300,
			criticalPathMs: 1200,
			criticalPath: [
				"lint",
			],
			parallelism: 1,
		},
	};

	test("summary table, step summary file, outputs file", () => {
		const md = summaryMarkdown("dobun ci check", report);
		expect(md).toContain("### ❌ dobun ci check");
		expect(md).toContain("| ✅ `lint` | ok | cached |");
		expect(md).toContain("| ❌ `test` | failed | 30ms |");
		const summary = join(scratch, "summary.md");
		appendStepSummary(md, {
			GITHUB_STEP_SUMMARY: summary,
		});
		expect(readFileSync(summary, "utf8")).toContain("dobun ci check");
		appendStepSummary(md, {}); // no-op outside Actions
		const outputs = join(scratch, "outputs.txt");
		writeFileSync(outputs, "");
		expect(
			writeGithubOutputs(
				{
					deploy: "true",
				},
				{
					GITHUB_OUTPUT: outputs,
				},
			),
		).toBe(true);
		expect(readFileSync(outputs, "utf8")).toBe("deploy=true\n");
		expect(
			writeGithubOutputs(
				{
					a: "b",
				},
				{},
			),
		).toBe(false);
		expect(
			inGithubActions({
				GITHUB_ACTIONS: "true",
			}),
		).toBe(true);
		expect(inGithubActions({})).toBe(false);
	});
});

describe("GitHub helpers", () => {
	test("annotations escape data and properties", () => {
		expect(
			formatAnnotation({
				file: "src/a,b.ts",
				line: 3,
				title: "t: x",
				message: "50%\nnext",
			}),
		).toBe("::error file=src/a%2Cb.ts,line=3,title=t%3A x::50%25%0Anext");
	});

	test("tsc, biome and bun test failures become annotations", () => {
		const notes = annotationsFromOutput("check", [
			"src/a.ts(12,5): error TS2322: Type 'x' is not assignable to type 'y'.",
			"src/b.ts:3:7 lint/style/useConst FIXABLE ━━━━━━━━━━",
			"(fail) math > adds [1.20ms]",
			"just noise",
		]);
		expect(notes).toEqual([
			{
				file: "src/a.ts",
				line: 12,
				col: 5,
				title: "check: TS2322",
				message: "Type 'x' is not assignable to type 'y'.",
			},
			{
				file: "src/b.ts",
				line: 3,
				col: 7,
				title: "check: lint/style/useConst",
				message: "lint/style/useConst",
			},
			{
				title: "check: test failed",
				message: "math > adds",
			},
		]);
	});

	test("base: PR base branch, or the previous push", () => {
		expect(
			githubBase({
				GITHUB_BASE_REF: "main",
			}),
		).toEqual({
			branch: "origin/main",
		});
		const event = join(scratch, "event.json");
		writeFileSync(
			event,
			JSON.stringify({
				before: "0123456789abcdef0123456789abcdef01234567",
			}),
		);
		expect(
			githubBase({
				GITHUB_EVENT_NAME: "push",
				GITHUB_EVENT_PATH: event,
			}),
		).toEqual({
			commit: "0123456789abcdef0123456789abcdef01234567",
		});
		writeFileSync(
			event,
			JSON.stringify({
				before: "0000000000000000000000000000000000000000",
			}),
		);
		expect(
			githubBase({
				GITHUB_EVENT_NAME: "push",
				GITHUB_EVENT_PATH: event,
			}),
		).toBeUndefined();
		expect(githubBase({})).toBeUndefined();
	});

	test("output keys", () => {
		expect(outputKey("@acme/api#db:reset")).toBe("_acme_api_db_reset");
	});
});
