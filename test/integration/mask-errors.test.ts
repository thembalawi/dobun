/**
 * A task's error text is masked like its log: a thrown message or an ssh
 * command line that carries an env-file secret must not print it in the
 * status line, the final error, the --json report, the JSON error or the
 * CI annotations and step summary.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expectExit, runCli, tempProject } from "./helpers";

const SSH = join(import.meta.dir, "..", "..", "src", "ssh.ts").replaceAll("\\", "/");
const FAKE = join(import.meta.dir, "..", "fixtures", "ssh", "fake-ssh.ts");
const SECRET = "s3cr3t-value-0123456789";

const dir = tempProject("mask-errors", {
	"do.ts": `import { defineTasks } from "{{dobun}}";
import { ssh } from "${SSH}";

export default defineTasks({
	boom: {
		run: () => {
			throw new Error(\`login refused for \${process.env.API_TOKEN}\`);
		},
	},
	remote: {
		run: async (ctx) => {
			await using host = await ssh(ctx, "deploy@vps.example");
			await host.$\`deploy --token \${process.env.API_TOKEN}\`;
		},
	},
});
`,
	".env": `API_TOKEN=${SECRET}\n`,
});

afterAll(() => {
	rmSync(dir, {
		recursive: true,
		force: true,
	});
});

const SSH_ENV = {
	DOBUN_SSH: JSON.stringify([
		process.execPath,
		FAKE,
	]),
	FAKE_EXIT: "3",
};

/** Everything a person or a log sees, without GitHub's own `::add-mask::` commands (they must name the secret). */
function seen(...texts: string[]): string {
	return texts
		.join("\n")
		.split("\n")
		.filter((line) => !line.startsWith("::add-mask::"))
		.join("\n");
}

describe("masked task errors", () => {
	for (const task of [
		"boom",
		"remote",
	]) {
		test(`${task}: status line and final error`, async () => {
			const r = await runCli(
				dir,
				[
					task,
				],
				SSH_ENV,
			);
			expectExit(r, 1);
			expect(r.stderr).toContain(`✗ ${task}`);
			expect(r.stderr).toContain("***");
			expect(seen(r.stdout, r.stderr)).not.toContain(SECRET);
		});

		test(`${task}: --json report and JSON error`, async () => {
			const r = await runCli(
				dir,
				[
					"--json",
					task,
				],
				SSH_ENV,
			);
			expectExit(r, 1);
			const report = JSON.parse(r.stdout) as {
				tasks: {
					name: string;
					error?: string;
				}[];
			};
			expect(report.tasks.find((t) => t.name === task)?.error).toContain("***");
			const jsonError = JSON.parse(r.stderr.trim().split("\n").at(-1) as string) as {
				error: {
					message: string;
					detail: {
						failed: {
							error: string;
						}[];
					};
				};
			};
			expect(jsonError.error.detail.failed[0]?.error).toContain("***");
			expect(seen(r.stdout, r.stderr)).not.toContain(SECRET);
		});

		test(`${task}: CI annotations and step summary`, async () => {
			const summary = join(dir, `summary-${task}.md`);
			const r = await runCli(
				dir,
				[
					"ci",
					task,
					"--all",
				],
				{
					...SSH_ENV,
					GITHUB_ACTIONS: "true",
					GITHUB_STEP_SUMMARY: summary,
				},
			);
			expectExit(r, 1);
			expect(r.stdout).toContain(`::error title=dobun%3A ${task} failed::`);
			expect(seen(r.stdout, r.stderr, readFileSync(summary, "utf8"))).not.toContain(SECRET);
		});
	}

	test("DOBUN_NO_MASK=1 shows the error as it is", async () => {
		const r = await runCli(
			dir,
			[
				"boom",
			],
			{
				DOBUN_NO_MASK: "1",
			},
		);
		expectExit(r, 1);
		expect(r.stderr).toContain(`login refused for ${SECRET}`);
	});
});
