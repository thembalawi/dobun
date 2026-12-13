/** The env cascade with provenance, task env files layered on top, and env schema validation. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { cascadeFileNames, layerEnvFiles, resolveEnv, validateAll, validateTaskEnv } from "~/core/envresolve";
import { DobunError } from "~/core/errors";
import type { Task } from "~/core/model";

const root = realpathSync(mkdtempSync(join(tmpdir(), "dobun-envresolve-")));
// The launch dir holds no env files, so nothing counts as preloaded by Bun.
const launch = realpathSync(mkdtempSync(join(tmpdir(), "dobun-envresolve-launch-")));
afterAll(() => {
	for (const dir of [
		root,
		launch,
	]) {
		rmSync(dir, {
			recursive: true,
			force: true,
		});
	}
});

writeFileSync(join(root, ".env"), "APP=base\nSHARED=from-env\nURL=http://$APP/api\n");
writeFileSync(join(root, ".env.prod"), "SHARED=from-prod\n");
writeFileSync(join(root, ".env.platform"), "PLATFORM=base\nSHARED=from-platform\nFROM_FILE=$APP-x\n");
writeFileSync(join(root, ".env.platform.prod"), "PLATFORM=production\nSHELL_SET=file-value\n");

describe("cascadeFileNames", () => {
	test("NODE_ENV=test skips .env.local", () => {
		expect(cascadeFileNames("development")).toEqual([
			".env",
			".env.development",
			".env.local",
			".env.development.local",
		]);
		expect(cascadeFileNames("test")).toEqual([
			".env",
			".env.test",
			".env.test.local",
		]);
	});
});

describe("resolveEnv", () => {
	test("a mode file overrides .env and records what it overrode; values expand", () => {
		const env = resolveEnv(
			root,
			{
				NODE_ENV: "development",
			},
			"prod",
			launch,
		);
		expect(env.loadedFiles).toEqual([
			".env",
			".env.prod",
		]);
		expect(env.keys.get("SHARED")).toEqual({
			value: "from-prod",
			source: ".env.prod",
			overrides: [
				".env",
			],
		});
		expect(env.env.URL).toBe("http://base/api");
	});

	test("the process env wins over every file", () => {
		const env = resolveEnv(
			root,
			{
				NODE_ENV: "development",
				SHARED: "from-shell",
			},
			"prod",
			launch,
		);
		expect(env.env.SHARED).toBe("from-shell");
		expect(env.keys.get("SHARED")?.source).toBe("process");
		expect(env.keys.get("SHARED")?.overrides).toEqual([
			".env",
			".env.prod",
		]);
	});
});

describe("$VAR expands against final values", () => {
	const project = (files: Record<string, string>): string => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "dobun-envresolve-refs-")));
		for (const [name, text] of Object.entries(files)) {
			writeFileSync(join(dir, name), text);
		}
		return dir;
	};
	const resolve = (dir: string, processEnv: Record<string, string> = {}, mode = "prod") =>
		resolveEnv(
			dir,
			{
				NODE_ENV: "development",
				...processEnv,
			},
			mode,
			launch,
		);

	test("a forward reference works, in one file and across files (as in Bun)", () => {
		const dir = project({
			".env": "URL=http://$HOST/api\nHOST=from-env\nFIRST=$SECOND\nSECOND=two\n",
			".env.prod": "HOST=from-prod\n",
		});
		try {
			const env = resolve(dir);
			expect(env.env.URL).toBe("http://from-prod/api");
			expect(env.env.FIRST).toBe("two");
			expect(env.keys.get("URL")).toEqual({
				value: "http://from-prod/api",
				source: ".env",
				overrides: [],
			});
		} finally {
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	});

	test("a higher file may use a lower file's key, chains resolve fully, the process env wins", () => {
		const dir = project({
			".env": "DOMAIN=example.com\nA=$B-a\nB=$C-b\nC=c\n",
			".env.prod": "ORIGIN=https://$DOMAIN\nPORTED=$DOMAIN:$PORT\n",
		});
		try {
			const env = resolve(dir, {
				PORT: "8080",
			});
			expect(env.env.ORIGIN).toBe("https://example.com");
			expect(env.env.A).toBe("c-b-a");
			expect(env.env.PORTED).toBe("example.com:8080");
			const shell = resolve(dir, {
				DOMAIN: "shell.test",
			});
			expect(shell.env.ORIGIN).toBe("https://shell.test");
		} finally {
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	});

	test("a reference that closes a cycle is empty", () => {
		const dir = project({
			".env": "P=$R-p\nR=$P-r\nSELF=$SELF-s\n",
		});
		try {
			const env = resolve(dir, {}, "");
			expect(env.env.P).toBe("-r-p");
			expect(env.env.R).toBe("-r");
			expect(env.env.SELF).toBe("-s");
		} finally {
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	});
});

describe("layerEnvFiles", () => {
	const base = (processEnv: Record<string, string | undefined> = {}) =>
		resolveEnv(
			root,
			{
				NODE_ENV: "development",
				...processEnv,
			},
			"prod",
			launch,
		);

	test("no task files: the cascade itself", () => {
		const cascade = base();
		expect(layerEnvFiles(cascade, [], "prod", root)).toBe(cascade);
	});

	test("a file and its mode variant layer over the cascade, with provenance relative to the root", () => {
		const layered = layerEnvFiles(
			base(),
			[
				join(root, ".env.platform"),
				join(root, ".env.missing"),
			],
			"prod",
			root,
		);
		expect(layered.loadedFiles).toEqual([
			".env",
			".env.prod",
			".env.platform",
			".env.platform.prod",
		]);
		expect(layered.env.PLATFORM).toBe("production");
		expect(layered.keys.get("PLATFORM")).toEqual({
			value: "production",
			source: ".env.platform.prod",
			overrides: [
				".env.platform",
			],
		});
		expect(layered.keys.get("SHARED")?.overrides).toEqual([
			".env",
			".env.prod",
		]);
		expect(layered.env.FROM_FILE).toBe("base-x");
	});

	test("without a mode only the plain file is read", () => {
		const layered = layerEnvFiles(
			base(),
			[
				join(root, ".env.platform"),
			],
			"",
			root,
		);
		expect(layered.env.PLATFORM).toBe("base");
		expect(layered.loadedFiles).not.toContain(".env.platform.prod");
	});

	test("the process env still wins over task files; provenance keeps the files it beat", () => {
		const layered = layerEnvFiles(
			base({
				SHARED: "from-shell",
				SHELL_SET: "from-shell",
			}),
			[
				join(root, ".env.platform"),
			],
			"prod",
			root,
		);
		expect(layered.env.SHARED).toBe("from-shell");
		expect(layered.keys.get("SHARED")).toEqual({
			value: "from-shell",
			source: "process",
			overrides: [
				".env",
				".env.prod",
				".env.platform",
			],
		});
		expect(layered.env.SHELL_SET).toBe("from-shell");
		expect(layered.keys.get("SHELL_SET")).toEqual({
			value: "from-shell",
			source: "process",
			overrides: [
				".env.platform.prod",
			],
		});
	});

	test("a shell value equal to the file value keeps the file as the source", () => {
		const layered = layerEnvFiles(
			base({
				PLATFORM: "production",
			}),
			[
				join(root, ".env.platform"),
			],
			"prod",
			root,
		);
		expect(layered.keys.get("PLATFORM")?.source).toBe(".env.platform.prod");
	});

	test("a cascade value that refers to a key a task file sets sees the task file's value", () => {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "dobun-envresolve-layer-")));
		try {
			writeFileSync(join(dir, ".env"), "URL=http://$HOST\nHOST=cascade\n");
			writeFileSync(join(dir, ".env.task"), "HOST=task\n");
			const cascade = resolveEnv(
				dir,
				{
					NODE_ENV: "development",
				},
				"",
				launch,
			);
			expect(cascade.env.URL).toBe("http://cascade");
			const layered = layerEnvFiles(
				cascade,
				[
					join(dir, ".env.task"),
				],
				"",
				dir,
			);
			expect(layered.env.URL).toBe("http://task");
			expect(layered.filePaths).toEqual([
				join(dir, ".env"),
				join(dir, ".env.task"),
			]);
		} finally {
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	});
});

type EnvTask = Pick<Task, "name" | "env" | "envKeys">;

function envTask(name: string, env: Task["env"], envKeys?: readonly string[]): Task {
	return {
		name,
		env,
		envKeys,
	} satisfies EnvTask as unknown as Task;
}

describe("validateTaskEnv", () => {
	test("no declaration: the whole env is the value", async () => {
		const env = {
			A: "1",
		};
		expect(await validateTaskEnv(envTask("t", undefined), env)).toEqual({
			value: env,
			issues: [],
		});
	});

	test("a schema's output is the value", async () => {
		const result = await validateTaskEnv(
			envTask(
				"t",
				z.object({
					PORT: z.coerce.number(),
				}),
			),
			{
				PORT: "3000",
			},
		);
		expect(result).toEqual({
			value: {
				PORT: 3000,
			},
			issues: [],
		});
	});

	test("schema issues name the key path, never the value", async () => {
		const result = await validateTaskEnv(
			envTask(
				"t",
				z.object({
					DB: z.object({
						URL: z.string(),
					}),
					PORT: z.coerce.number().int(),
				}),
			),
			{
				PORT: "secret-not-a-number",
			},
		);
		expect(result.value).toBeUndefined();
		expect(result.issues.map((issue) => issue.path).sort()).toEqual([
			"DB",
			"PORT",
		]);
		expect(JSON.stringify(result.issues)).not.toContain("secret-not-a-number");
	});

	test("path segments given as { key } objects are read", async () => {
		const schema = {
			"~standard": {
				version: 1 as const,
				vendor: "test",
				validate: () => ({
					issues: [
						{
							message: "bad",
							path: [
								{
									key: "OUTER",
								},
								"INNER",
							],
						},
						{
							message: "no path",
						},
					],
				}),
			},
		};
		const result = await validateTaskEnv(envTask("t", schema), {});
		expect(result.issues).toEqual([
			{
				task: "t",
				path: "OUTER.INNER",
				message: "bad",
			},
			{
				task: "t",
				path: "",
				message: "no path",
			},
		]);
	});
});

describe("validateAll", () => {
	test("collects every task's output", async () => {
		const outputs = await validateAll(
			[
				envTask("raw", undefined),
				envTask("listed", undefined, [
					"A",
				]),
			],
			() => ({
				A: "1",
				B: "2",
			}),
		);
		expect(outputs.get("listed")).toEqual({
			A: "1",
		});
		expect(outputs.get("raw")).toEqual({
			A: "1",
			B: "2",
		});
	});

	test("one error aggregates the issues of every task, keys only", async () => {
		const run = validateAll(
			[
				envTask("one", undefined, [
					"MISSING",
				]),
				envTask(
					"two",
					z.object({
						N: z.coerce.number(),
					}),
				),
			],
			() => ({
				N: "not-a-number",
			}),
		);
		await expect(run).rejects.toBeInstanceOf(DobunError);
		const error = (await run.catch((e: unknown) => e)) as DobunError;
		expect(error.code).toBe("env-invalid");
		expect(error.message).toContain("one: MISSING — not set");
		expect(error.message).toContain("two: N — ");
		expect(error.message).not.toContain("not-a-number");
	});

	test("an issue without a path is listed by its message alone", async () => {
		const schema = {
			"~standard": {
				version: 1 as const,
				vendor: "test",
				validate: () => ({
					issues: [
						{
							message: "whole env rejected",
						},
					],
				}),
			},
		};
		const error = (await validateAll(
			[
				envTask("t", schema),
			],
			() => ({}),
		).catch((e: unknown) => e)) as DobunError;
		expect(error.message).toContain("  t: whole env rejected");
	});
});
