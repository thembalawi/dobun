/**
 * Bun loads `.env` into the runner's own process.env before any dobun code
 * runs (the bin starts under `#!/usr/bin/env bun`, which is the same as
 * `bun src/cli.ts`). Those keys must not count as real process env, or
 * `--mode prod` silently runs with the dev value of every key that both
 * `.env` and `.env.prod` define. A variable genuinely exported by the shell
 * still wins over every file.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { expectExit, runCli, tempProject } from "./helpers";

const dir = tempProject("env-preload", {
	"do.ts": `import { defineTasks } from "{{dobun}}";

export default defineTasks(
	{
		fn: {
			run: ({ env }) => {
				console.log(\`fn FOO=\${env.FOO} BASE=\${env.BASE} DERIVED=\${env.DERIVED}\`);
			},
		},
		cmd: "echo cmd FOO=$FOO DERIVED=$DERIVED",
		penv: {
			run: () => {
				console.log(\`penv FOO=\${process.env.FOO} DERIVED=\${process.env.DERIVED}\`);
			},
		},
	},
	{ modes: ["dev", "prod"] },
);
`,
	".env": "FOO=dev\nBASE=base\nDERIVED=$BASE-dev\n",
	".env.prod": "FOO=prod\nDERIVED=prod-only\n",
});

afterAll(() => {
	rmSync(dir, {
		recursive: true,
		force: true,
	});
});

/** The spawned runner must not inherit a FOO from the test's own environment. */
const CLEAN = {
	FOO: undefined,
	BASE: undefined,
	DERIVED: undefined,
} as unknown as Record<string, string>;

describe("env preloaded by Bun", () => {
	test("--mode prod gives a function task the .env.prod value of a key both files define", async () => {
		const r = await runCli(
			dir,
			[
				"--mode",
				"prod",
				"fn",
			],
			CLEAN,
		);
		expect(r.stderr).not.toContain("error");
		expect(r.stdout).toContain("fn FOO=prod BASE=base DERIVED=prod-only");
	});

	test("--mode prod gives a command task the .env.prod value", async () => {
		const r = await runCli(
			dir,
			[
				"--mode",
				"prod",
				"cmd",
			],
			CLEAN,
		);
		expect(r.stdout).toContain("cmd FOO=prod DERIVED=prod-only");
	});

	test("the piped profile sees the same values", async () => {
		const r = await runCli(
			dir,
			[
				"--isolate",
				"--mode",
				"prod",
				"fn",
				"cmd",
			],
			CLEAN,
		);
		expect(r.stdout).toContain("fn FOO=prod BASE=base DERIVED=prod-only");
		expect(r.stdout).toContain("cmd FOO=prod DERIVED=prod-only");
	});

	for (const [profile, extra] of [
		[
			"piped",
			{},
		],
		[
			"foreground",
			{
				DOBUN_ASSUME_TTY: "1",
			},
		],
	] as const) {
		test(`--mode prod: process.env inside a function task holds the .env.prod value (${profile})`, async () => {
			const r = await runCli(
				dir,
				[
					"--mode",
					"prod",
					"penv",
				],
				{
					...CLEAN,
					...extra,
				},
			);
			expect(r.exitCode).toBe(0);
			expect(r.stdout).toContain("penv FOO=prod DERIVED=prod-only");
		});
	}

	test("the default mode still reads .env", async () => {
		const r = await runCli(
			dir,
			[
				"fn",
			],
			CLEAN,
		);
		expect(r.stdout).toContain("fn FOO=dev BASE=base DERIVED=base-dev");
	});

	test("a variable exported by the shell still wins over every file", async () => {
		const r = await runCli(
			dir,
			[
				"--mode",
				"prod",
				"fn",
			],
			{
				...CLEAN,
				FOO: "shell",
			},
		);
		expect(r.stdout).toContain("fn FOO=shell");
	});

	test("--print-env names .env.prod as the source", async () => {
		const r = await runCli(
			dir,
			[
				"--json",
				"--mode",
				"prod",
				"--print-env",
				"fn",
			],
			CLEAN,
		);
		const report = JSON.parse(r.stdout) as {
			env: Record<
				string,
				{
					source: string;
				}
			>;
		};
		expect(report.env.FOO?.source).toBe(".env.prod");
		expect(report.env.DERIVED?.source).toBe(".env.prod");
	});
});

describe("module scope of do.ts", () => {
	// The runner imports do.ts before it knows the mode, so it must already
	// have dropped what Bun preloaded; the worker imports it with the task's env.
	const scoped = tempProject("env-preload-scope", {
		"do.ts": `import { defineTasks } from "{{dobun}}";

const role = process.argv.includes("__worker") ? "worker" : "runner";
console.error(\`module \${role} FOO=\${process.env.FOO}\`);

export default defineTasks(
	{
		fn: {
			run: () => {},
		},
	},
	{ modes: ["dev", "prod"] },
);
`,
		".env": "FOO=dev\n",
		".env.prod": "FOO=prod\n",
	});

	afterAll(() => {
		rmSync(scoped, {
			recursive: true,
			force: true,
		});
	});

	for (const [profile, extra] of [
		[
			"piped",
			{},
		],
		[
			"foreground",
			{
				DOBUN_ASSUME_TTY: "1",
			},
		],
	] as const) {
		test(`--mode prod: module scope never sees the .env value (${profile})`, async () => {
			const r = await runCli(
				scoped,
				[
					"--mode",
					"prod",
					"fn",
				],
				{
					...CLEAN,
					...extra,
				},
			);
			expectExit(r, 0);
			expect(r.stderr).not.toContain("FOO=dev");
			expect(r.stderr).toContain("module runner FOO=undefined");
			expect(r.stderr).toContain("module worker FOO=prod");
		});
	}
});
