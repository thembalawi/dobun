/** Loading a do.ts and validating task fields. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { findConfig, loadConfigFile, normalizeEntry } from "~/core/config";
import { DobunError } from "~/core/errors";

const INDEX = join(import.meta.dir, "..", "..", "src", "index.ts").replaceAll("\\", "/");
const scratch = mkdtempSync(join(tmpdir(), "dobun-core-"));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

function dir(name: string): string {
	const path = join(scratch, name);
	mkdirSync(path, {
		recursive: true,
	});
	return path;
}

describe("loading a do.ts", () => {
	test("commands, namespaces (siblings first), hooks and options", async () => {
		const project = dir("load");
		writeFileSync(
			join(project, "do.ts"),
			`import { defineTasks, ns } from "${INDEX}";
export default defineTasks({
	stop: "echo stop",
	db: ns({
		backup: "echo backup",
		reset: { deps: ["backup", "stop"], steps: ["backup"], finally: ["stop"], run: "echo reset" },
	}),
}, {
	modes: ["dev", "prod"],
	hooks: { "pre-commit": { steps: ["stop"], restage: true }, "pre-push": "echo push" },
});
`,
		);
		expect(findConfig(join(project))).toBe(join(project, "do.ts"));
		const file = await loadConfigFile(join(project, "do.ts"));
		expect([
			...file.tasks.keys(),
		]).toEqual([
			"stop",
			"db:backup",
			"db:reset",
			"hooks:pre-commit",
			"hooks:pre-push",
		]);
		const reset = file.tasks.get("db:reset");
		expect(reset?.group).toBe("db");
		expect(reset?.depEdges.map((e) => e.task)).toEqual([
			"db:backup",
			"stop",
		]);
		expect(reset?.steps).toEqual([
			"db:backup",
		]);
		expect(reset?.finally).toEqual([
			"stop",
		]);
		expect(file.tasks.get("hooks:pre-push")?.command).toEqual([
			"echo push",
		]);
		expect(file.hooks.get("pre-commit")).toEqual({
			task: "hooks:pre-commit",
			restage: true,
		});
		expect(file.options?.modes).toEqual([
			"dev",
			"prod",
		]);
	});

	test("bad files are config errors", async () => {
		const project = dir("bad");
		writeFileSync(join(project, "plain.ts"), "export default { a: {} };\n");
		await expect(loadConfigFile(join(project, "plain.ts"))).rejects.toThrow("must default-export defineTasks");
		writeFileSync(join(project, "broken.ts"), "export default ;\n");
		await expect(loadConfigFile(join(project, "broken.ts"))).rejects.toThrow("Failed to load");
		writeFileSync(
			join(project, "nested.ts"),
			`import { defineTasks, ns } from "${INDEX}";
export default defineTasks({ a: ns({ b: ns({ c: "x" }) }) } as never);
`,
		);
		await expect(loadConfigFile(join(project, "nested.ts"))).rejects.toThrow("cannot be nested");
	});

	test("a hook name git does not know is refused before it reaches the hooks directory", async () => {
		const project = dir("bad-hooks");
		for (const [file, hook] of [
			[
				"traversal.ts",
				"../../escape",
			],
			[
				"shell.ts",
				"pre-commit; rm -rf ~",
			],
			[
				"unknown.ts",
				"pre-anything",
			],
		] as const) {
			writeFileSync(
				join(project, file),
				`import { defineTasks } from "${INDEX}";
export default defineTasks({}, { hooks: { ${JSON.stringify(hook)}: "echo hi" } } as never);
`,
			);
			await expect(loadConfigFile(join(project, file))).rejects.toThrow(`Unknown git hook "${hook}"`);
		}
	});

	test("entry validation", () => {
		const ctx = {
			configPath: "do.ts",
			baseDir: scratch,
			kind: "task" as const,
		};
		const bad = (raw: unknown): void => {
			expect(() => normalizeEntry("t", raw, ctx)).toThrow(DobunError);
		};
		bad(42);
		bad([]);
		bad({
			run: 42,
		});
		bad({
			env: "nope",
		});
		bad({
			protect: 1,
		});
		bad({
			requires: "x",
		});
		bad({
			requires: {
				url: "ftp://x",
			},
		});
		bad({
			requires: {
				port: 99_999,
			},
		});
		bad({
			persistent: true,
			steps: [
				"x",
			],
		});
		bad({
			args: {
				a: {
					type: "string",
					short: "x",
				},
				b: {
					type: "string",
					short: "x",
				},
			},
		});
		bad({
			args: {
				a: z.array(z.string()),
				b: {
					type: "string",
				},
			},
			positional: [
				"a",
				"b",
			],
		});
		const ok = normalizeEntry(
			"t",
			{
				envFiles: [
					".env.platform",
				],
				requires: {
					bin: [
						"docker",
					],
					url: "http://localhost/health",
					port: 5432,
				},
				readonly: true,
				destructive: true,
				confirm: "sure?",
			},
			ctx,
		);
		expect(ok.envFiles).toEqual([
			join(scratch, ".env.platform"),
		]);
		expect(ok.readonly && ok.destructive).toBe(true);
		expect(ok.confirm).toBe("sure?");
	});
});

describe("task field validators", () => {
	const ctx = {
		configPath: "do.ts",
		baseDir: scratch,
		kind: "task" as const,
	};
	const bad = (raw: Record<string, unknown>, message: string): void => {
		expect(() => normalizeEntry("t", raw, ctx)).toThrow(message);
	};

	test("deps entries", () => {
		const t = normalizeEntry(
			"t",
			{
				deps: [
					"a",
					{
						task: "b",
						if: "CI",
					},
					{
						task: "c",
						optional: true,
						if: () => true,
					},
				],
			},
			ctx,
		);
		expect(
			t.depEdges.map((e) => [
				e.task,
				e.optional,
				typeof e.condition,
			]),
		).toEqual([
			[
				"a",
				false,
				"undefined",
			],
			[
				"b",
				false,
				"string",
			],
			[
				"c",
				true,
				"function",
			],
		]);
		bad(
			{
				deps: "a",
			},
			'"deps" must be an array',
		);
		bad(
			{
				deps: [
					{
						task: "a",
						if: 1,
					},
				],
			},
			'invalid "if"',
		);
		bad(
			{
				deps: [
					1,
				],
			},
			"deps entries must be",
		);
		bad(
			{
				inputs: "src/**",
			},
			'"inputs" must be an array of strings',
		);
	});

	test("ready probes", () => {
		const svc = (ready: unknown): Record<string, unknown> => ({
			persistent: true,
			ready,
		});
		expect(
			normalizeEntry(
				"t",
				svc({
					port: 80,
					host: "localhost",
					timeoutMs: 5,
				}),
				ctx,
			).ready?.port,
		).toBe(80);
		bad(svc("x"), '"ready" must be');
		bad(svc({}), "exactly one of");
		bad(
			svc({
				log: "",
			}),
			"non-empty string",
		);
		bad(
			svc({
				url: "nope",
			}),
			"valid http(s) URL",
		);
		bad(
			svc({
				port: 0,
			}),
			"between 1 and 65535",
		);
		bad(
			svc({
				log: "x",
				host: "h",
			}),
			"only valid with",
		);
		bad(
			svc({
				log: "x",
				timeoutMs: -1,
			}),
			"positive number",
		);
		bad(
			{
				ready: {
					log: "x",
				},
			},
			'requires "persistent: true"',
		);
	});

	test("retry and timeouts", () => {
		expect(
			normalizeEntry(
				"t",
				{
					retry: 3,
				},
				ctx,
			).retry,
		).toEqual({
			attempts: 3,
			delayMs: 0,
			backoff: "fixed",
		});
		expect(
			normalizeEntry(
				"t",
				{
					retry: {
						attempts: 2,
						delayMs: 10,
						backoff: "exponential",
					},
					timeoutMs: 100,
				},
				ctx,
			).retry?.backoff,
		).toBe("exponential");
		bad(
			{
				retry: "x",
			},
			'"retry" must be',
		);
		bad(
			{
				retry: 0,
			},
			"integer >= 1",
		);
		bad(
			{
				retry: {
					attempts: 1,
					delayMs: -1,
				},
			},
			"non-negative",
		);
		bad(
			{
				retry: {
					attempts: 1,
					backoff: "linear",
				},
			},
			'"fixed" or "exponential"',
		);
		bad(
			{
				timeoutMs: 0,
			},
			"positive number of ms",
		);
		bad(
			{
				persistent: true,
				retry: 2,
			},
			'cannot declare "retry"',
		);
		bad(
			{
				persistent: true,
				timeoutMs: 5,
			},
			'cannot declare "timeoutMs"',
		);
		bad(
			{
				persistent: true,
				outputs: [
					"dist/**",
				],
			},
			'cannot declare "outputs"',
		);
	});

	test("findConfig walks up, but stops at a workspace root", () => {
		const top = dir("find");
		writeFileSync(join(top, "do.ts"), "");
		mkdirSync(join(top, "a", "b"), {
			recursive: true,
		});
		writeFileSync(
			join(top, "a", "package.json"),
			JSON.stringify({
				name: "a",
			}),
		);
		expect(findConfig(join(top, "a", "b"))).toBe(join(top, "do.ts"));
		writeFileSync(
			join(top, "a", "package.json"),
			JSON.stringify({
				workspaces: [
					"b",
				],
			}),
		);
		expect(findConfig(join(top, "a", "b"))).toBeUndefined();
		writeFileSync(join(top, "a", "package.json"), "{ not json");
		expect(findConfig(join(top, "a", "b"))).toBe(join(top, "do.ts"));
	});
});
