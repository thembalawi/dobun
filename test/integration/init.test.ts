/** `dun init`: a starter do.ts that loads, and the state directory ignored. */

import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rewriteImports, runCli } from "./helpers";

const empty = (): string => mkdtempSync(join(tmpdir(), "dun-init-"));

describe("dun init", () => {
	test("writes a do.ts that loads and a .gitignore with the state directory", async () => {
		const dir = empty();
		const result = await runCli(dir, [
			"init",
		]);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("created do.ts");
		expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe(".dun/\n");

		const doTs = readFileSync(join(dir, "do.ts"), "utf8");
		expect(doTs).toContain('from "@mbalawi/dun"');
		// The template imports the package; point it at this checkout to load it here.
		writeFileSync(join(dir, "do.ts"), rewriteImports(doTs.replace('"@mbalawi/dun"', '"../../../src/index"')));
		const listed = await runCli(dir, [
			"ls",
			"--json",
		]);
		expect(listed.exitCode).toBe(0);
		expect(JSON.parse(listed.stdout).tasks.map((task: { name: string }) => task.name)).toEqual([
			"fix",
			"tsc",
			"test",
			"dev",
			"build",
			"check",
		]);
	});

	test("appends to an existing .gitignore once", async () => {
		const dir = empty();
		writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
		expect(
			(
				await runCli(dir, [
					"init",
				])
			).exitCode,
		).toBe(0);
		expect(readFileSync(join(dir, ".gitignore"), "utf8")).toBe("node_modules/\n.dun/\n");
	});

	test("refuses to overwrite a do.ts", async () => {
		const dir = empty();
		writeFileSync(join(dir, "do.ts"), "// mine\n");
		const result = await runCli(dir, [
			"init",
		]);
		expect(result.exitCode).toBe(2);
		expect(result.stderr).toContain("already exists");
		expect(readFileSync(join(dir, "do.ts"), "utf8")).toBe("// mine\n");
	});
});
