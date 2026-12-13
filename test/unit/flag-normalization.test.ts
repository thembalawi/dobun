/** Flag normalization edge cases. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { jsonSchemaOf, normalizeArgs, renderTaskHelp, wantsTaskHelp } from "~/core/argspec";
import { normalizeEntry } from "~/core/config";
import { DobunError } from "~/core/errors";

const scratch = mkdtempSync(join(tmpdir(), "dobun-core-"));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

describe("flag normalization edge cases", () => {
	test("schemas without JSON Schema fall back to string flags", () => {
		const transformed = z.string().transform((s) => s.length);
		expect(jsonSchemaOf(transformed)).toMatchObject({
			type: "string",
		});
		const args = normalizeArgs(
			{
				len: transformed,
				pick: z.union([
					z.literal("a"),
					z.literal("b"),
				]),
				nums: z.array(z.number()),
			},
			"t",
		);
		expect(args.pick?.choices).toEqual([
			"a",
			"b",
		]);
		expect(args.nums?.type).toBe("array");
		expect(() => normalizeArgs("x", "t")).toThrow(DobunError);
		expect(() =>
			normalizeArgs(
				{
					a: {
						type: "number",
					},
				},
				"t",
			),
		).toThrow(DobunError);
		expect(() =>
			normalizeArgs(
				{
					a: {
						type: "string",
						choices: [
							1,
						],
					},
				},
				"t",
			),
		).toThrow(DobunError);
		expect(() =>
			normalizeArgs(
				{
					a: {},
				},
				"t",
			),
		).toThrow(DobunError);
	});

	test("help notes and --help detection", () => {
		const ctx = {
			configPath: "do.ts",
			baseDir: scratch,
			kind: "task" as const,
		};
		const t = normalizeEntry(
			"deploy",
			{
				desc: "Ship",
				protect: "prod",
				readonly: true,
				destructive: true,
				finally: [
					"cleanup",
				],
				env: z.object({}),
				run: "bun deploy.ts",
				args: {
					help: {
						type: "boolean",
					},
				},
			},
			ctx,
		);
		const help = renderTaskHelp(t);
		expect(help).toContain("Runs:  bun deploy.ts");
		expect(help).toContain("asks before running in prod");
		expect(help).toContain("read-only");
		expect(help).toContain("always runs afterwards: cleanup");
		expect(help).toContain("--print-env deploy");
		expect(
			wantsTaskHelp(t, [
				"--help",
			]),
		).toBe(false);
		expect(
			wantsTaskHelp(t, [
				"-h",
			]),
		).toBe(true);
	});
});
