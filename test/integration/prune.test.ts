/** `prune --docker`, end to end. */

import { describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, runCli } from "./helpers";

describe("prune --docker", () => {
	test("copies package.json files and the lockfile", async () => {
		const dir = copyFixture("scripts-ws");
		writeFileSync(join(dir, "bun.lock"), "{}\n");
		const r = await runCli(dir, [
			"prune",
			"--docker",
		]);
		expect(r.exitCode).toBe(0);
		for (const rel of [
			"package.json",
			"bun.lock",
			"packages/app/package.json",
			"packages/lib/package.json",
		]) {
			expect(existsSync(join(dir, "out", "json", rel))).toBe(true);
		}
		expect(existsSync(join(dir, "out", "json", "do.ts"))).toBe(false);
	});
});
