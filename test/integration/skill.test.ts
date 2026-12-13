/** `skill install`: replaces only a folder it installed. */

import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { replaceable, SKILL_MARKER } from "~/cli/skill";
import { CLI, runCli, tempProject } from "./helpers";

const BUNDLED = join(import.meta.dir, "..", "..", "skills", "dobun");

function project(): string {
	return tempProject("skill", {
		"do.ts": `import { defineTasks } from "{{dobun}}";\nexport default defineTasks({ hi: "echo hi" });\n`,
	});
}

const installed = (dir: string): string => join(dir, ".claude", "skills", "dobun");

describe("skill install", () => {
	test("installs with a marker, and replaces its own folder on the next install", async () => {
		const dir = project();
		const first = await runCli(dir, [
			"skill",
			"install",
		]);
		expect(first.exitCode).toBe(0);
		expect(readFileSync(join(installed(dir), "SKILL.md"), "utf8")).toBe(
			readFileSync(join(BUNDLED, "SKILL.md"), "utf8"),
		);
		expect(existsSync(join(installed(dir), SKILL_MARKER))).toBe(true);

		writeFileSync(join(installed(dir), "SKILL.md"), "stale copy\n");
		const again = await runCli(dir, [
			"skill",
			"install",
		]);
		expect(again.exitCode).toBe(0);
		expect(readFileSync(join(installed(dir), "SKILL.md"), "utf8")).not.toBe("stale copy\n");
	});

	test("refuses to replace a folder it did not install", async () => {
		const dir = project();
		mkdirSync(installed(dir), {
			recursive: true,
		});
		writeFileSync(join(installed(dir), "SKILL.md"), "my own edits\n");
		const r = await runCli(dir, [
			"skill",
			"install",
		]);
		expect(r.exitCode).toBe(2);
		expect(r.stderr).toContain("was not installed by dobun");
		expect(r.stderr).toContain("--force");
		expect(readFileSync(join(installed(dir), "SKILL.md"), "utf8")).toBe("my own edits\n");
	});

	test("a folder identical to the bundled skill is replaced without --force", async () => {
		const dir = project();
		mkdirSync(join(dir, ".claude", "skills"), {
			recursive: true,
		});
		cpSync(BUNDLED, installed(dir), {
			recursive: true,
		});
		const r = await runCli(dir, [
			"skill",
			"install",
		]);
		expect(r.exitCode).toBe(0);
		expect(existsSync(join(installed(dir), SKILL_MARKER))).toBe(true);
	});

	test("force replaces a foreign folder", async () => {
		const dir = project();
		mkdirSync(installed(dir), {
			recursive: true,
		});
		writeFileSync(join(installed(dir), "SKILL.md"), "my own edits\n");
		expect(replaceable(BUNDLED, installed(dir))).toBe(false);
		const script = join(dir, "force.ts");
		writeFileSync(
			script,
			`import { skillCommand } from ${JSON.stringify(join(import.meta.dir, "..", "..", "src", "cli", "skill.ts"))};
process.argv[1] = ${JSON.stringify(CLI)};
process.exitCode = await skillCommand("install", false, { force: true });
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
					...process.env,
					NO_COLOR: "1",
				},
			},
		);
		await new Response(proc.stdout).text();
		expect(await proc.exited).toBe(0);
		expect(readFileSync(join(installed(dir), "SKILL.md"), "utf8")).toBe(
			readFileSync(join(BUNDLED, "SKILL.md"), "utf8"),
		);
	});
});
