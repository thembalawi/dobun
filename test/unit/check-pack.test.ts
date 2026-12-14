/** scripts/check-pack.ts: a tarball must hold every file its package.json exports or bins name. */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { packProblems, packTargets } from "../../scripts/check-pack";

const pkg = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8")) as {
	bin: Record<string, string>;
	exports: unknown;
};

describe("check-pack", () => {
	test("names every exports condition and every bin of this package", () => {
		const targets = packTargets(pkg);
		expect(targets).toContain("dist/reference.json");
		expect(targets).toContain("dist/cli.js");
		expect(targets).toContain("dist/ssh.d.ts");
		expect(targets).toContain("dist/compose.js");
		expect(targets).toContain("package.json");
	});

	test("a tarball without reference.json fails; a complete one passes", () => {
		const complete = packTargets(pkg).map((path) => `package/${path}`);
		expect(packProblems(pkg, complete)).toEqual([]);
		expect(
			packProblems(
				pkg,
				complete.filter((entry) => entry !== "package/dist/reference.json"),
			),
		).toEqual([
			"missing dist/reference.json (named by package.json exports or bin)",
		]);
	});

	test("a source map in the tarball fails", () => {
		const complete = packTargets(pkg).map((path) => `package/${path}`);
		expect(
			packProblems(pkg, [
				...complete,
				"package/dist/cli.js.map",
			]),
		).toEqual([
			"ships the source map dist/cli.js.map",
		]);
	});

	test("a string bin counts too", () => {
		expect(
			packTargets({
				bin: "./bin/x.js",
				exports: {
					".": {
						import: {
							types: "./a.d.ts",
							default: "./a.js",
						},
					},
				},
			}),
		).toEqual([
			"a.d.ts",
			"a.js",
			"bin/x.js",
		]);
	});
});
