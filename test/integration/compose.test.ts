/** dobun/compose end to end: the task set and runCompose through the CLI, against a fake docker. */

import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runCli, tempProject } from "./helpers";

const COMPOSE = join(import.meta.dir, "..", "..", "src", "compose.ts").replaceAll("\\", "/");
const FAKE = join(import.meta.dir, "..", "fixtures", "compose", "fake-docker.ts");

const project = tempProject("compose", {
	"do.ts": `import { defineTasks } from "{{dobun}}";
import { compose, runCompose } from "${COMPOSE}";

const stack = { files: (mode: string) => [\`docker-compose.\${mode}.yml\`], project: "stack" };

export default defineTasks(
	{
		...compose({ ...stack, wait: true }),
		seed: {
			run: async (ctx) => {
				await runCompose(stack, ctx, ["run", "-T", "migrate"], { stdin: "rows", mode: "prod" });
			},
		},
	},
	{ modes: ["dev", "prod"] },
);
`,
	"docker-compose.dev.yml": "services:\n  web:\n    image: x\n",
});

afterAll(() => {
	rmSync(project, {
		recursive: true,
		force: true,
	});
});

interface DockerCall {
	argv: string[];
	stdin: string;
}

function callsIn(log: string): DockerCall[] {
	return readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as DockerCall);
}

function env(log: string, extra: Record<string, string> = {}): Record<string, string> {
	return {
		DOBUN_DOCKER: JSON.stringify([
			process.execPath,
			FAKE,
		]),
		FAKE_DOCKER_LOG: log,
		...extra,
	};
}

describe("dobun/compose in a project", () => {
	test("the spread tasks run docker compose for the active mode", async () => {
		const log = join(project, "tasks.jsonl");
		const up = await runCli(
			project,
			[
				"up",
				"web",
			],
			env(log),
		);
		expect(up.exitCode).toBe(0);
		const logs = await runCli(
			project,
			[
				"logs",
				"web",
				"-f",
				"--mode",
				"prod",
			],
			env(log),
		);
		expect(logs.exitCode).toBe(0);
		expect(callsIn(log).map((call) => call.argv)).toEqual([
			[
				"compose",
				"-f",
				"docker-compose.dev.yml",
				"-p",
				"stack",
				"up",
				"-d",
				"--wait",
				"web",
			],
			[
				"compose",
				"-f",
				"docker-compose.prod.yml",
				"-p",
				"stack",
				"logs",
				"--tail=200",
				"--follow",
				"web",
			],
		]);
	});

	test("runCompose with stdin and a mode override; a failure names the command", async () => {
		const log = join(project, "seed.jsonl");
		const ok = await runCli(
			project,
			[
				"seed",
			],
			env(log, {
				FAKE_DOCKER_STDIN: "1",
			}),
		);
		expect(ok.exitCode).toBe(0);
		const [call] = callsIn(log);
		expect(call?.argv).toEqual([
			"compose",
			"-f",
			"docker-compose.prod.yml",
			"-p",
			"stack",
			"run",
			"-T",
			"migrate",
		]);
		expect(call?.stdin).toBe("rows");
		const failed = await runCli(
			project,
			[
				"ps",
			],
			env(log, {
				FAKE_EXIT: "2",
			}),
		);
		expect(failed.exitCode).toBe(1);
		expect(failed.stdout + failed.stderr).toContain("docker compose ps exited with code 2");
	});
});
