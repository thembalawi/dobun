import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	allPatternsMatchSomething,
	compile,
	expand,
	expandOnDisk,
	invalidateFileLists,
	matches,
	staticRoots,
} from "~/core/globs";
import { initGit } from "../integration/helpers";

let dir: string;

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "dobun-globs-"));
	mkdirSync(join(dir, "src", "sub"), {
		recursive: true,
	});
	writeFileSync(join(dir, "src", "a.txt"), "a");
	writeFileSync(join(dir, "src", "sub", "b.txt"), "b");
	writeFileSync(join(dir, "src", "skip.txt"), "s");
	writeFileSync(join(dir, ".env"), "X=1");
	writeFileSync(join(dir, "src", ".hidden.txt"), "h");
});

afterAll(() => {
	rmSync(dir, {
		recursive: true,
		force: true,
	});
});

function write(root: string, rel: string, text = rel): void {
	const file = join(root, rel);
	mkdirSync(join(file, ".."), {
		recursive: true,
	});
	writeFileSync(file, text);
}

describe("compile + matches", () => {
	test("positive and negative patterns partition", () => {
		const set = compile([
			"src/**/*.txt",
			"!src/skip.txt",
		]);
		expect(matches(set, "src/a.txt")).toBe(true);
		expect(matches(set, "src/sub/b.txt")).toBe(true);
		expect(matches(set, "src/skip.txt")).toBe(false);
		expect(matches(set, "other/a.txt")).toBe(false);
	});

	test("backslashes normalize before matching", () => {
		const set = compile([
			"src/**/*.txt",
		]);
		expect(matches(set, "src\\sub\\b.txt")).toBe(true);
	});

	test("dotfiles are excluded unless a pattern names a dot segment", () => {
		// Aligned with expand()'s dot:false — a wildcard must not match what the
		// fingerprint would never hash.
		const wild = compile([
			"src/**",
		]);
		expect(matches(wild, "src/.hidden.txt")).toBe(false);
		expect(matches(wild, "src/.cache/x.txt")).toBe(false);

		const explicit = compile([
			".env",
		]);
		expect(explicit.allowDot).toBe(true);
		expect(matches(explicit, ".env")).toBe(true);
	});

	test("node_modules, .git and the state dir never match unless the pattern names them", () => {
		const wild = compile([
			"**/*.ts",
		]);
		expect(matches(wild, "node_modules/pkg/index.ts")).toBe(false);
		expect(matches(wild, "packages/a/node_modules/x.ts")).toBe(false);
		expect(matches(wild, "src/index.ts")).toBe(true);
		expect(
			matches(
				compile([
					"node_modules/pkg/**",
				]),
				"node_modules/pkg/index.ts",
			),
		).toBe(true);
	});

	test("a leading ./ is the same pattern", () => {
		expect(
			matches(
				compile([
					"./src/**",
				]),
				"src/a.txt",
			),
		).toBe(true);
	});
});

describe("expand", () => {
	test("returns sorted relative paths, honoring negation and dot:false", async () => {
		const files = await expand(
			[
				"src/**/*.txt",
				"!src/skip.txt",
			],
			dir,
		);
		expect(files).toEqual([
			"src/a.txt",
			"src/sub/b.txt",
		]);
	});
});

describe("expand outside git", () => {
	test("never descends into node_modules or the state dir unless named", async () => {
		const root = mkdtempSync(join(tmpdir(), "dobun-globs-disk-"));
		try {
			write(root, "src/a.ts");
			write(root, "node_modules/pkg/b.ts");
			write(root, "src/node_modules/c.ts");
			write(root, ".dobun/cache/d.ts");
			expect(
				await expand(
					[
						"**/*.ts",
					],
					root,
				),
			).toEqual([
				"src/a.ts",
			]);
			expect(
				await expand(
					[
						"node_modules/**/*.ts",
					],
					root,
				),
			).toEqual([
				"node_modules/pkg/b.ts",
			]);
			expect(
				await expandOnDisk(
					[
						"**/*.ts",
					],
					root,
				),
			).toEqual([
				"src/a.ts",
			]);
		} finally {
			rmSync(root, {
				recursive: true,
				force: true,
			});
		}
	});

	test("a pattern may reach a sibling directory with ../", async () => {
		const root = mkdtempSync(join(tmpdir(), "dobun-globs-up-"));
		try {
			write(root, "shared/x.ts");
			write(root, "app/main.ts");
			expect(
				await expand(
					[
						"../shared/**/*.ts",
						"*.ts",
					],
					join(root, "app"),
				),
			).toEqual([
				"../shared/x.ts",
				"main.ts",
			]);
		} finally {
			rmSync(root, {
				recursive: true,
				force: true,
			});
		}
	});
});

describe("expand inside git", () => {
	let repo: string;
	beforeAll(async () => {
		repo = mkdtempSync(join(tmpdir(), "dobun-globs-git-"));
		write(repo, "src/tracked.ts");
		write(repo, "src/gone.ts");
		write(repo, "pkg/sub/inner.ts");
		expect(await initGit(repo)).toBe(true);
		// initGit ignores .dobun/ and out/; add the usual suspects.
		writeFileSync(join(repo, ".gitignore"), ".dobun/\nout/\ndist/\n.env\n*.tmp.ts\n");
		write(repo, "src/untracked.ts");
		write(repo, "src/scratch.tmp.ts");
		write(repo, "dist/bundle.ts");
		write(repo, "dist/deep/chunk.ts");
		write(repo, ".env", "SECRET=1");
		write(repo, "node_modules/pkg/index.ts");
		rmSync(join(repo, "src", "gone.ts"));
		invalidateFileLists();
	});
	afterAll(() => {
		rmSync(repo, {
			recursive: true,
			force: true,
		});
	});

	test("tracked and untracked files count; ignored, deleted and node_modules files do not", async () => {
		expect(
			await expand(
				[
					"**/*.ts",
				],
				repo,
			),
		).toEqual([
			"pkg/sub/inner.ts",
			"src/tracked.ts",
			"src/untracked.ts",
		]);
	});

	test("a pattern whose fixed prefix is ignored is read from disk", async () => {
		expect(
			await expand(
				[
					"dist/**",
				],
				repo,
			),
		).toEqual([
			"dist/bundle.ts",
			"dist/deep/chunk.ts",
		]);
		expect(
			await expand(
				[
					".env",
				],
				repo,
			),
		).toEqual([
			".env",
		]);
	});

	test("patterns are relative to a subdirectory cwd", async () => {
		expect(
			await expand(
				[
					"**/*.ts",
					"../src/tracked.ts",
				],
				join(repo, "pkg"),
			),
		).toEqual([
			"../src/tracked.ts",
			"sub/inner.ts",
		]);
	});

	test("the git list is read once until invalidated or read fresh", async () => {
		const pattern = [
			"src/*.ts",
		];
		await expand(pattern, repo);
		write(repo, "src/later.ts");
		expect(await expand(pattern, repo)).not.toContain("src/later.ts");
		expect(
			await expand(pattern, repo, {
				fresh: true,
			}),
		).toContain("src/later.ts");
		rmSync(join(repo, "src", "later.ts"));
		invalidateFileLists();
		expect(await expand(pattern, repo)).not.toContain("src/later.ts");
	});
});

describe("allPatternsMatchSomething", () => {
	test("true when every positive pattern hits at least one file", async () => {
		expect(
			await allPatternsMatchSomething(
				[
					"src/**/*.txt",
					"!ignored/**",
				],
				dir,
			),
		).toBe(true);
	});

	test("false when any positive pattern is empty", async () => {
		expect(
			await allPatternsMatchSomething(
				[
					"src/**/*.txt",
					"missing/**",
				],
				dir,
			),
		).toBe(false);
	});
});

describe("staticRoots", () => {
	test("takes the static prefix of each pattern", () => {
		expect(
			staticRoots([
				"src/**/*.ts",
				"!dist/**",
			]),
		).toEqual([
			"src",
		]);
	});

	test("drops a trailing filename component", () => {
		expect(
			staticRoots([
				"a/b/file.txt",
			]),
		).toEqual([
			"a/b",
		]);
	});

	test("deduplicates nested roots, keeping the outermost", () => {
		expect(
			staticRoots([
				"src/**",
				"src/sub/**",
			]),
		).toEqual([
			"src",
		]);
	});

	test("fully-dynamic patterns watch the cwd", () => {
		expect(
			staticRoots([
				"*.ts",
			]),
		).toEqual([
			".",
		]);
	});
});
