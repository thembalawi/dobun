/** Workspace discovery. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DobunError } from "~/core/errors";
import { applyFilters, enumerateMembers, findWorkspaceRoot, workspacePatternsOf } from "~/core/workspaces";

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

describe("workspaces", () => {
	const root = dir("ws");
	const write = (rel: string, data: unknown): void => {
		mkdirSync(join(root, rel, ".."), {
			recursive: true,
		});
		writeFileSync(join(root, rel), JSON.stringify(data));
	};
	write("package.json", {
		name: "root",
		workspaces: [
			"packages/*",
			"!packages/ignored",
		],
	});
	write("packages/a/package.json", {
		name: "@x/a",
	});
	write("packages/b/package.json", {
		name: "@x/b",
		dependencies: {
			"@x/a": "workspace:*",
			react: "^19",
		},
	});
	write("packages/c/package.json", {
		name: "@x/c",
		devDependencies: {
			"@x/b": "workspace:*",
		},
	});
	write("packages/ignored/package.json", {
		name: "@x/ignored",
	});
	mkdirSync(join(root, "packages", "noname"), {
		recursive: true,
	});
	writeFileSync(join(root, "packages", "noname", "package.json"), "{}");

	test("patterns, root detection and members", async () => {
		expect(
			workspacePatternsOf({
				workspaces: {
					packages: [
						"apps/*",
					],
				},
			}),
		).toEqual([
			"apps/*",
		]);
		expect(
			workspacePatternsOf({
				workspaces: "nope",
			}),
		).toBeUndefined();
		const ws = findWorkspaceRoot(join(root, "packages", "a"));
		expect(ws?.rootDir).toBe(root);
		const members = await enumerateMembers(ws as NonNullable<typeof ws>);
		expect(members.map((m) => m.name)).toEqual([
			"@x/a",
			"@x/b",
			"@x/c",
		]);
		expect(members.find((m) => m.name === "@x/b")?.deps).toEqual([
			"@x/a",
		]);
	});

	test("filters: name, glob, path, dependencies, dependents", async () => {
		const ws = findWorkspaceRoot(root) as NonNullable<ReturnType<typeof findWorkspaceRoot>>;
		const members = await enumerateMembers(ws);
		const names = (filters: string[]): string[] => applyFilters(members, filters, root).map((m) => m.name);
		expect(
			names([
				"@x/a",
			]),
		).toEqual([
			"@x/a",
		]);
		expect(
			names([
				"@x/*",
			]),
		).toHaveLength(3);
		expect(
			names([
				"./packages/c",
			]),
		).toEqual([
			"@x/c",
		]);
		expect(
			names([
				"...@x/c",
			]),
		).toEqual([
			"@x/a",
			"@x/b",
			"@x/c",
		]);
		expect(
			names([
				"@x/a...",
			]),
		).toEqual([
			"@x/a",
			"@x/b",
			"@x/c",
		]);
		expect(names([])).toHaveLength(3);
		expect(() =>
			names([
				"nothing",
			]),
		).toThrow(DobunError);
	});
});

describe("the member scan", () => {
	const root = dir("ws-deep");
	const write = (rel: string, name: string): void => {
		mkdirSync(join(root, rel), {
			recursive: true,
		});
		writeFileSync(
			join(root, rel, "package.json"),
			JSON.stringify({
				name,
			}),
		);
	};
	write("", "root");
	write("packages/a", "@x/a");
	write("packages/group/b", "@x/b");
	write("packages/a/node_modules/dep", "dep");
	write("node_modules/other", "other");
	write("packages/.cache/c", "@x/c");
	write("tools/lint", "@x/lint");

	test("a ** pattern never reaches into node_modules or a dot directory", async () => {
		const members = await enumerateMembers({
			rootDir: root,
			patterns: [
				"packages/**",
				"./tools/lint/",
			],
		});
		expect(members.map((m) => m.name)).toEqual([
			"@x/a",
			"@x/b",
			"@x/lint",
		]);
	});

	test("a pattern that names node_modules may reach it", async () => {
		const members = await enumerateMembers({
			rootDir: root,
			patterns: [
				"node_modules/*",
			],
		});
		expect(members.map((m) => m.name)).toEqual([
			"other",
		]);
	});
});
