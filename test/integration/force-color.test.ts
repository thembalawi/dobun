/**
 * Bun paints `console.error` text red when colour is forced, and piped
 * tasks run with FORCE_COLOR=1. dobun writes its stderr lines itself, so
 * under FORCE_COLOR=1 nothing it prints turns red, `--color=never` means no
 * colour at all, and the JSON error line still parses.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { CLI, expectExit, tempProject } from "./helpers";

const RED = "\x1b[31m";
const ESC = "\x1b[";

const dir = tempProject("force-color", {
	"do.ts": `import { defineTasks } from "{{dobun}}";

export default defineTasks({
	say: {
		run: ({ log }) => {
			log.info("plain info");
		},
	},
	nested: {
		run: async () => {
			// A dobun started by a piped task, which inherits FORCE_COLOR=1.
			const proc = Bun.spawn([process.execPath, ${JSON.stringify(CLI)}, "say"], { stdout: "inherit", stderr: "inherit" });
			if ((await proc.exited) !== 0) {
				throw new Error("the nested dobun failed");
			}
		},
	},
});
`,
});

afterAll(() => {
	rmSync(dir, {
		recursive: true,
		force: true,
	});
});

/** Run the CLI with FORCE_COLOR=1 and no NO_COLOR (runCli forces --color=never). */
async function forced(args: string[]): Promise<{
	exitCode: number;
	stdout: string;
	stderr: string;
}> {
	const env: Record<string, string | undefined> = {
		...process.env,
		FORCE_COLOR: "1",
	};
	delete env.NO_COLOR;
	const proc = Bun.spawn(
		[
			process.execPath,
			CLI,
			...args,
		],
		{
			cwd: dir,
			env,
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	return {
		exitCode,
		stdout,
		stderr,
	};
}

function linesWith(text: string, needle: string): string[] {
	return text.split("\n").filter((line) => line.includes(needle));
}

describe("FORCE_COLOR=1", () => {
	test("--json errors are one parseable line without escape codes", async () => {
		const r = await forced([
			"--json",
			"nosuchtask",
		]);
		expectExit(r, 2);
		expect(r.stderr).not.toContain(ESC);
		const parsed = JSON.parse(r.stderr.trim()) as {
			error: {
				code: string;
			};
		};
		expect(parsed.error.code).toBe("unknown-task");
	});

	test("--color=never prints no colour at all", async () => {
		const r = await forced([
			"--color=never",
			"say",
		]);
		expectExit(r, 0);
		expect(r.stdout + r.stderr).toContain("[say] plain info");
		expect(r.stderr).toContain("✓ say");
		expect(r.stdout + r.stderr).not.toContain(ESC);
	});

	test("ctx.log.info and status lines are not red", async () => {
		const r = await forced([
			"say",
		]);
		expectExit(r, 0);
		const info = linesWith(r.stdout + r.stderr, "plain info");
		const status = linesWith(r.stderr, "say");
		expect(info.length).toBeGreaterThan(0);
		expect(status.length).toBeGreaterThan(0);
		for (const line of [
			...info,
			...status,
		]) {
			expect(line).not.toContain(RED);
		}
	});

	test("a nested dobun's lines are not red", async () => {
		const r = await forced([
			"nested",
		]);
		expectExit(r, 0);
		const lines = linesWith(r.stdout + r.stderr, "say");
		expect(lines.some((line) => line.includes("plain info"))).toBe(true);
		for (const line of lines) {
			expect(line).not.toContain(RED);
		}
	});
});
