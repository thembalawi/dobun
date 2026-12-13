/** dobun writes stderr through `stderrLine`, never `console.error` (Bun paints that red under FORCE_COLOR). */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

const SRC = join(import.meta.dir, "..", "..", "src");

describe("stderr", () => {
	test("no source file calls console.error", () => {
		const offenders = [
			...new Glob("**/*.ts").scanSync({
				cwd: SRC,
			}),
		].filter((file) => /console\.error\(/.test(readFileSync(join(SRC, file), "utf8")));
		expect(offenders).toEqual([]);
	});
});
