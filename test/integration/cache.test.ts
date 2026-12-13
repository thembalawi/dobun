import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initGit, rewriteImports, runCli, tempProject } from "./helpers";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "cache");

let dir: string;

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "dobun-cache-"));
	cpSync(FIXTURE, dir, {
		recursive: true,
	});
	// The fixture's relative and package imports break once copied out of the repo.
	const doTs = join(dir, "do.ts");
	writeFileSync(doTs, rewriteImports(await Bun.file(doTs).text()));
});

afterEach(() => {
	rmSync(dir, {
		recursive: true,
		force: true,
	});
});

describe("fingerprint cache", () => {
	test("second run skips; --force reruns; edits invalidate", async () => {
		const first = await runCli(dir, [
			"compile",
		]);
		expect(first.exitCode).toBe(0);
		expect(first.stdout).toContain("COMPILED");

		const second = await runCli(dir, [
			"compile",
		]);
		expect(second.exitCode).toBe(0);
		expect(second.stderr).toContain("(cached)");

		// touch without content change -> still cached (content hash)
		const now = new Date();
		utimesSync(join(dir, "src", "a.txt"), now, now);
		const touched = await runCli(dir, [
			"compile",
		]);
		expect(touched.stderr).toContain("(cached)");

		// content edit -> rerun
		writeFileSync(join(dir, "src", "a.txt"), "alpha-changed\n");
		const edited = await runCli(dir, [
			"compile",
		]);
		expect(edited.stdout).toContain("COMPILED");

		// --force bypasses the cache
		const forced = await runCli(dir, [
			"--force",
			"compile",
		]);
		expect(forced.stdout).toContain("COMPILED");
	});

	test("deleting a declared output restores it from the cache instead of rerunning", async () => {
		await runCli(dir, [
			"compile",
		]);
		rmSync(join(dir, "out"), {
			recursive: true,
			force: true,
		});
		const restored = await runCli(dir, [
			"compile",
		]);
		expect(restored.exitCode).toBe(0);
		expect(restored.stderr).toContain("outputs restored");
		expect(existsSync(join(dir, "out"))).toBe(true);

		const forced = await runCli(dir, [
			"--force",
			"compile",
		]);
		expect(forced.stdout).toContain("COMPILED");
	});

	test("upstream fingerprint change cascades to dependents", async () => {
		await runCli(dir, [
			"bundle",
		]);
		const cachedRun = await runCli(dir, [
			"bundle",
		]);
		expect(cachedRun.stderr).toContain("bundle (cached)");
		// change compile's input -> compile reruns -> new output -> bundle reruns
		writeFileSync(join(dir, "src", "a.txt"), "cascade\n");
		const rerun = await runCli(dir, [
			"bundle",
		]);
		expect(rerun.stdout).toContain("COMPILED");
		expect(rerun.stdout).toContain("BUNDLED");
	});

	test("changed args invalidate", async () => {
		await runCli(dir, [
			"flagged",
		]);
		const cached = await runCli(dir, [
			"flagged",
		]);
		expect(cached.stderr).toContain("flagged (cached)");
		const changed = await runCli(dir, [
			"flagged",
			"--mode",
			"prod",
		]);
		expect(changed.stdout).toContain("FLAGGED mode=prod");
	});

	test("changed env schema output invalidates", async () => {
		await runCli(dir, [
			"enved",
		]);
		const cached = await runCli(dir, [
			"enved",
		]);
		expect(cached.stderr).toContain("enved (cached)");
		const changed = await runCli(
			dir,
			[
				"enved",
			],
			{
				CACHE_SALT: "different",
			},
		);
		expect(changed.stdout).toContain("ENVED salt=different");
	});

	test("--dry reports would-skip status", async () => {
		await runCli(dir, [
			"compile",
		]);
		const dry = await runCli(dir, [
			"--dry=json",
			"compile",
		]);
		const plan = JSON.parse(dry.stdout).plan;
		expect(plan[0].cached).toBe(true);
	});
});

/** A project with modes, env files and three cacheable tasks: no env, an env list, and env: []. */
const MODES_DO_TS = `import { defineTasks } from "{{dobun}}";

export default defineTasks(
	{
		plain: {
			inputs: ["src/**"],
			run: () => console.log("PLAIN RAN"),
		},
		listed: {
			inputs: ["src/**"],
			env: ["API_URL"],
			run: ({ env }) => console.log(\`LISTED RAN \${env.API_URL}\`),
		},
		none: {
			inputs: ["src/**"],
			env: [],
			run: () => console.log("NONE RAN"),
		},
	},
	{ modes: ["dev", "prod"] },
);
`;

/** The test runner's own env must not leak these keys into the spawned CLI. */
const CLEAN = {
	API_URL: undefined,
	OTHER: undefined,
	DOBUN_MODE: undefined,
} as unknown as Record<string, string>;

describe("mode and env in the fingerprint", () => {
	let project: string;
	beforeEach(() => {
		project = tempProject("cache-modes", {
			"do.ts": MODES_DO_TS,
			"src/a.txt": "a\n",
			".env": "API_URL=http://dev.test\nOTHER=one\n",
			".env.prod": "API_URL=https://prod.test\n",
		});
	});
	afterEach(() => {
		rmSync(project, {
			recursive: true,
			force: true,
		});
	});

	test("a mode change misses, and explain names it", async () => {
		expect(
			(
				await runCli(
					project,
					[
						"plain",
					],
					CLEAN,
				)
			).stdout,
		).toContain("PLAIN RAN");
		expect(
			(
				await runCli(
					project,
					[
						"plain",
					],
					CLEAN,
				)
			).stderr,
		).toContain("plain (cached)");
		const explained = await runCli(
			project,
			[
				"--json",
				"--mode",
				"prod",
				"explain",
				"plain",
			],
			CLEAN,
		);
		expect(explained.stdout).toContain("mode-changed");
		expect(
			(
				await runCli(
					project,
					[
						"--mode",
						"prod",
						"plain",
					],
					CLEAN,
				)
			).stdout,
		).toContain("PLAIN RAN");
		expect(
			(
				await runCli(
					project,
					[
						"--mode",
						"prod",
						"plain",
					],
					CLEAN,
				)
			).stderr,
		).toContain("plain (cached)");
	});

	test("an .env change misses for a task without env; explain names the key, not the value", async () => {
		await runCli(
			project,
			[
				"plain",
			],
			CLEAN,
		);
		expect(
			(
				await runCli(
					project,
					[
						"plain",
					],
					CLEAN,
				)
			).stderr,
		).toContain("plain (cached)");
		writeFileSync(join(project, ".env"), "API_URL=http://dev.test\nOTHER=two-secret-value\n");
		const explained = await runCli(
			project,
			[
				"--json",
				"explain",
				"plain",
			],
			CLEAN,
		);
		expect(explained.stdout).toContain("env-changed");
		expect(explained.stdout).toContain("OTHER");
		expect(explained.stdout).not.toContain("two-secret-value");
		expect(
			(
				await runCli(
					project,
					[
						"plain",
					],
					CLEAN,
				)
			).stdout,
		).toContain("PLAIN RAN");
	});

	test("an env list ignores other keys; env: [] ignores every key", async () => {
		await runCli(
			project,
			[
				"listed",
				"none",
			],
			CLEAN,
		);
		writeFileSync(join(project, ".env"), "API_URL=http://dev.test\nOTHER=changed\n");
		const unrelated = await runCli(
			project,
			[
				"listed",
				"none",
			],
			CLEAN,
		);
		expect(unrelated.stderr).toContain("listed (cached)");
		expect(unrelated.stderr).toContain("none (cached)");
		writeFileSync(join(project, ".env"), "API_URL=http://dev2.test\nOTHER=changed\n");
		const related = await runCli(
			project,
			[
				"listed",
				"none",
			],
			CLEAN,
		);
		expect(related.stdout).toContain("LISTED RAN http://dev2.test");
		expect(related.stderr).toContain("none (cached)");
	});

	test("the state directory gets its own .gitignore", async () => {
		await runCli(
			project,
			[
				"plain",
			],
			CLEAN,
		);
		expect(readFileSync(join(project, ".dobun", ".gitignore"), "utf8")).toBe("*\n");
	});
});

describe("the input file set in a git repo", () => {
	test("node_modules is never hashed; a new untracked input file misses", async () => {
		const project = tempProject("cache-git", {
			"do.ts": `import { defineTasks } from "{{dobun}}";

export default defineTasks({
	scan: { inputs: ["**/*.txt"], run: () => console.log("SCAN RAN") },
});
`,
			"src/a.txt": "a\n",
		});
		try {
			expect(await initGit(project)).toBe(true);
			expect(
				(
					await runCli(project, [
						"scan",
					])
				).stdout,
			).toContain("SCAN RAN");
			mkdirSync(join(project, "node_modules", "pkg"), {
				recursive: true,
			});
			writeFileSync(join(project, "node_modules", "pkg", "notes.txt"), "dependency\n");
			expect(
				(
					await runCli(project, [
						"scan",
					])
				).stderr,
			).toContain("scan (cached)");
			writeFileSync(join(project, "src", "new.txt"), "untracked\n");
			expect(
				(
					await runCli(project, [
						"scan",
					])
				).stdout,
			).toContain("SCAN RAN");
			expect(
				(
					await runCli(project, [
						"scan",
					])
				).stderr,
			).toContain("scan (cached)");
		} finally {
			rmSync(project, {
				recursive: true,
				force: true,
			});
		}
	});
});
