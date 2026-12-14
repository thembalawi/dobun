/** `--print-env`: provenance without secret values, unless revealed. */

import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliEnv, runCli, tempProject } from "./helpers";

const TOKEN = "tok-0123456789abcdef";
const PASSWORD = "hunter2-long-password";
const LONG_PLAIN = "a-plain-public-value";

/** Key names no shell sets, so the project's .env is the only source. */
const CLEAN: Record<string, string> = {
	NODE_ENV: "development",
};

function project(): string {
	return tempProject("print-env", {
		"do.ts": `import { defineTasks } from "{{dun}}";

const leaky = {
	"~standard": {
		version: 1,
		vendor: "test",
		validate: (value: Record<string, string | undefined>) => ({
			issues: [{ message: \`rejected \${value.PE_API_TOKEN}\` }],
		}),
	},
} as const;

export default defineTasks({
	show: "echo show",
	leaky: { env: leaky, run: "echo leaky" },
});
`,
		".env": [
			`PE_API_TOKEN=${TOKEN}`,
			`PE_DATABASE_URL=postgres://app:${PASSWORD}@db.local:5432/app`,
			`PE_PUBLIC_NAME=${LONG_PLAIN}`,
			"PE_SHORT_KEY=abc",
			"",
		].join("\n"),
	});
}

describe("--print-env", () => {
	test("text output masks secret values and says how to reveal them", async () => {
		const dir = project();
		const r = await runCli(
			dir,
			[
				"--print-env",
				"show",
			],
			CLEAN,
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).not.toContain(TOKEN);
		expect(r.stdout).not.toContain(PASSWORD);
		expect(r.stdout).toMatch(/PE_API_TOKEN\s+\*\*\*/);
		expect(r.stdout).toContain("postgres://app:***@db.local:5432/app");
		expect(r.stdout).toContain(LONG_PLAIN);
		// Too short to mask without turning ordinary words into ***.
		expect(r.stdout).toMatch(/PE_SHORT_KEY\s+abc/);
		expect(r.stdout).toContain("--reveal");
	});

	test("--json masks too and marks the masked keys", async () => {
		const dir = project();
		const r = await runCli(
			dir,
			[
				"--print-env",
				"show",
				"--json",
			],
			CLEAN,
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).not.toContain(TOKEN);
		expect(r.stdout).not.toContain(PASSWORD);
		const parsed = JSON.parse(r.stdout) as {
			env: Record<
				string,
				{
					value: string;
					masked?: boolean;
					source: string;
					overrides: string[];
				}
			>;
		};
		expect(parsed.env.PE_API_TOKEN).toMatchObject({
			value: "***",
			masked: true,
			source: ".env",
		});
		expect(parsed.env.PE_DATABASE_URL?.masked).toBe(true);
		expect(parsed.env.PE_PUBLIC_NAME).toEqual({
			value: LONG_PLAIN,
			source: ".env",
			overrides: [],
		});
	});

	test("validation messages are masked as well", async () => {
		const dir = project();
		for (const extra of [
			[],
			[
				"--json",
			],
		]) {
			const r = await runCli(
				dir,
				[
					"--print-env",
					"leaky",
					...extra,
				],
				CLEAN,
			);
			expect(r.exitCode).toBe(3);
			expect(r.stdout).toContain("rejected ***");
			expect(r.stdout).not.toContain(TOKEN);
		}
	});

	test("reveal shows the values", async () => {
		const dir = project();
		const script = join(dir, "reveal.ts");
		const src = join(import.meta.dir, "..", "..", "src");
		writeFileSync(
			script,
			`import { parseCli } from ${JSON.stringify(join(src, "cli", "parse.ts"))};
import { printEnvCommand } from ${JSON.stringify(join(src, "cli", "print-env.ts"))};
const { flags } = parseCli(["--print-env", "show", "--color=never"]);
process.exitCode = await printEnvCommand("show", flags, { reveal: true });
`,
		);
		const proc = Bun.spawn(
			[
				process.execPath,
				script,
			],
			{
				cwd: dir,
				stdout: "pipe",
				stderr: "pipe",
				env: {
					...cliEnv(),
					NO_COLOR: "1",
					...CLEAN,
				},
			},
		);
		const [stdout, code] = await Promise.all([
			new Response(proc.stdout).text(),
			proc.exited,
		]);
		expect(code).toBe(0);
		expect(stdout).toContain(TOKEN);
		expect(stdout).toContain(PASSWORD);
		expect(stdout).not.toContain("--reveal");
	});
});
