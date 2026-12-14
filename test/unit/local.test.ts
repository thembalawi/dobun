/** Global-to-local install hand-over. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localInstall } from "~/cli/local";

const scratch = mkdtempSync(join(tmpdir(), "dun-helpers-"));
afterAll(() => {
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

describe("local install hand-over", () => {
	const project = join(scratch, "project");
	const local = join(project, "node_modules", "@mbalawi", "dun", "dist");
	mkdirSync(local, {
		recursive: true,
	});
	writeFileSync(join(local, "cli.js"), "// local copy\n");
	const globalBin = join(scratch, "global", "cli.js");
	mkdirSync(join(scratch, "global"), {
		recursive: true,
	});
	writeFileSync(globalBin, "// global copy\n");
	mkdirSync(join(project, "src", "deep"), {
		recursive: true,
	});

	test("a global build hands over to the project's copy (from any subdirectory)", () => {
		const found = localInstall(globalBin, join(project, "src", "deep"), {});
		expect(found?.replaceAll("\\", "/").endsWith("node_modules/@mbalawi/dun/dist/cli.js")).toBe(true);
	});

	test("never from source, from itself, or when disabled", () => {
		expect(localInstall(join(scratch, "src", "cli.ts"), project, {})).toBeUndefined();
		expect(localInstall(join(local, "cli.js"), project, {})).toBeUndefined();
		expect(
			localInstall(globalBin, project, {
				DUN_NO_LOCAL: "1",
			}),
		).toBeUndefined();
		expect(localInstall(globalBin, scratch, {})).toBeUndefined();
	});
});
