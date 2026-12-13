/** The task keys `modes`, `help` and `env` as a key list: loading and env checks. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { KNOWN_KEYS, loadConfigFile, normalizeEntry } from "~/core/config";
import { validateAll, validateTaskEnv } from "~/core/envresolve";
import { DobunError } from "~/core/errors";

const INDEX = join(import.meta.dir, "..", "..", "src", "index.ts").replaceAll("\\", "/");
// realpath: on macOS the temp dir is a symlink (/var -> /private/var), and Bun reports module paths resolved.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "dobun-task-keys-")));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

function load(raw: unknown) {
	return normalizeEntry("t", raw, {
		configPath: join(scratch, "do.ts"),
		baseDir: scratch,
		kind: "task",
	});
}

function configError(raw: unknown): string {
	try {
		load(raw);
	} catch (error) {
		expect(error).toBeInstanceOf(DobunError);
		return (error as DobunError).message;
	}
	throw new Error("expected a config error");
}

describe("modes and help", () => {
	test("are known keys, normalized, and default to every mode and no help", () => {
		expect(KNOWN_KEYS.has("modes")).toBe(true);
		expect(KNOWN_KEYS.has("help")).toBe(true);
		const plain = load({
			run: "echo",
		});
		expect(plain.modes).toEqual([]);
		expect(plain.help).toBeUndefined();
		const task = load({
			desc: "Deploy",
			help: "Deploys the stack.\nNeeds a clean tree.",
			modes: [
				"prod",
				"prod",
				"staging",
			],
			run: "echo",
		});
		expect(task.modes).toEqual([
			"prod",
			"staging",
		]);
		expect(task.help).toBe("Deploys the stack.\nNeeds a clean tree.");
		expect(task.desc).toBe("Deploy");
	});

	test("bad shapes are config errors", () => {
		expect(
			configError({
				modes: [],
			}),
		).toContain('"modes" must be a non-empty list');
		expect(
			configError({
				modes: "prod",
			}),
		).toContain('"modes"');
		expect(
			configError({
				modes: [
					"",
				],
			}),
		).toContain('"modes"');
		expect(
			configError({
				help: 3,
			}),
		).toContain('"help" must be a string');
	});

	test("a task's modes must be modes the file declares", async () => {
		// Both files exist before the first import: Bun 1.4.0 on macOS caches a
		// directory's entries on first resolve and misses files written later.
		const file = join(scratch, "modes.ts");
		writeFileSync(
			file,
			`import { defineTasks } from "${INDEX}";
export default defineTasks({ up: { modes: ["prod"], run: "echo" } }, { modes: ["dev", "prod"] });`,
		);
		const bad = join(scratch, "bad-modes.ts");
		writeFileSync(
			bad,
			`import { defineTasks } from "${INDEX}";
export default defineTasks({ up: { modes: ["staging"], run: "echo" } } as never, { modes: ["dev", "prod"] });`,
		);
		expect((await loadConfigFile(file)).tasks.get("up")?.modes).toEqual([
			"prod",
		]);
		await expect(loadConfigFile(bad)).rejects.toThrow('"modes" names "staging", not declared');
	});
});

describe("env as a list of key names", () => {
	test("loads as envKeys; a schema still loads as env", () => {
		const listed = load({
			env: [
				"API_URL",
				"TOKEN",
			],
			run: "echo",
		});
		expect(listed.envKeys).toEqual([
			"API_URL",
			"TOKEN",
		]);
		expect(listed.env).toBeUndefined();
		const none = load({
			env: [],
			run: "echo",
		});
		expect(none.envKeys).toEqual([]);
		const schema = load({
			env: z.object({}),
			run: "echo",
		});
		expect(schema.env).toBeDefined();
		expect(schema.envKeys).toBeUndefined();
	});

	test("invalid names, duplicates and other shapes are config errors", () => {
		expect(
			configError({
				env: [
					"9BAD",
				],
			}),
		).toContain("not an env variable name");
		expect(
			configError({
				env: [
					"A",
					"A",
				],
			}),
		).toContain('lists "A" twice');
		expect(
			configError({
				env: "API_URL",
			}),
		).toContain("a list of env key names");
	});

	test("the value is exactly the listed keys", async () => {
		const task = load({
			env: [
				"API_URL",
			],
			run: "echo",
		});
		expect(
			await validateTaskEnv(task, {
				API_URL: "https://example.com",
				OTHER: "x",
			}),
		).toEqual({
			value: {
				API_URL: "https://example.com",
			},
			issues: [],
		});
		expect(
			await validateTaskEnv(
				load({
					env: [],
					run: "echo",
				}),
				{
					OTHER: "x",
				},
			),
		).toEqual({
			value: {},
			issues: [],
		});
	});

	test("a missing or empty key fails before anything runs, naming keys and never values", async () => {
		const task = load({
			env: [
				"API_URL",
				"TOKEN",
			],
			run: "echo",
		});
		expect(
			await validateTaskEnv(task, {
				TOKEN: "",
			}),
		).toEqual({
			issues: [
				{
					task: "t",
					path: "API_URL",
					message: "not set",
				},
				{
					task: "t",
					path: "TOKEN",
					message: "empty",
				},
			],
		});
		await expect(
			validateAll(
				[
					task,
				],
				() => ({
					API_URL: "secret-looking-value",
				}),
			),
		).rejects.toThrow("t: TOKEN — not set");
	});
});
