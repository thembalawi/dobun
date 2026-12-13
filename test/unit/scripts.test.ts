/** package.json scripts as tasks. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readScripts } from "~/cli/load";

const scratch = mkdtempSync(join(tmpdir(), "dobun-helpers-"));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

describe("package.json scripts", () => {
	test("lifecycle hooks, pre/post scripts and dobun calls are not tasks", () => {
		const pkg = join(scratch, "package.json");
		writeFileSync(
			pkg,
			JSON.stringify({
				scripts: {
					build: "tsc",
					prebuild: "rm -rf dist",
					postbuild: "echo done",
					preview: "vite preview",
					prepare: "git config core.hooksPath .githooks",
					postinstall: "patch",
					gate: "bunx dobun gate",
					check: "dobun check",
					dobun: "bun src/cli.ts",
					lint: "biome check .",
				},
			}),
		);
		expect(readScripts(pkg)).toEqual({
			build: "tsc",
			preview: "vite preview",
			lint: "biome check .",
		});
	});
});
