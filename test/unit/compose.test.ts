/** The compose preset, runCompose, composeArgv (also over ssh) and the service scan. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ComposeOptions, compose, composeArgv, runCompose, servicesInFile } from "~/compose";
import { ssh } from "~/ssh";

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

describe("compose preset", () => {
	const base = dir("compose");
	writeFileSync(join(base, "docker-compose.dev.yml"), "services:\n  api:\n    image: x\n  web:\n    image: y\n");
	const log = join(base, "docker.log");
	const fakeDocker = join(base, "fake-docker.ts");
	writeFileSync(
		fakeDocker,
		`require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n"); process.exit(Number(process.env.FAKE_EXIT ?? 0));\n`,
	);

	const ctx = (args: Record<string, unknown> = {}, rest: string[] = []) =>
		({
			mode: "dev",
			cwd: base,
			// Like a real ctx.env (no schema): the whole resolved process env.
			env: {
				...process.env,
			},
			args,
			rest,
			signal: new AbortController().signal,
		}) as unknown as Parameters<typeof runCompose>[1];

	const calls = (): string[][] =>
		readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line) as string[]);

	test("tasks build the right docker compose commands", async () => {
		process.env.DOBUN_DOCKER = JSON.stringify([
			process.execPath,
			fakeDocker,
		]);
		try {
			const options: ComposeOptions = {
				files: (mode) => [
					`docker-compose.${mode}.yml`,
				],
				project: "stack",
				envFile: () => ".env.stack",
				wait: true,
			};
			const tasks = compose(options, base) as unknown as Record<
				string,
				{
					run: (ctx: unknown) => Promise<void>;
					args?: Record<
						string,
						{
							suggest?: readonly string[];
						}
					>;
				}
			>;
			expect(tasks.up?.args?.svc?.suggest).toEqual([
				"api",
				"web",
			]);
			writeFileSync(log, "");
			await tasks.up?.run(ctx());
			await tasks.down?.run(ctx());
			await tasks.restart?.run(ctx());
			await tasks.rebuild?.run(
				ctx({
					svc: "api",
				}),
			);
			await tasks.fresh?.run(ctx());
			await tasks.logs?.run(
				ctx({
					svc: "web",
					follow: true,
					tail: "50",
				}),
			);
			await tasks.ps?.run(ctx());
			await tasks.shell?.run(
				ctx({
					svc: "api",
				}),
			);
			await tasks.exec?.run(
				ctx(
					{
						svc: "api",
					},
					[
						"bun",
						"test",
					],
				),
			);
			const g = [
				"compose",
				"-f",
				"docker-compose.dev.yml",
				"-p",
				"stack",
				"--env-file",
				".env.stack",
			];
			expect(calls()).toEqual([
				[
					...g,
					"up",
					"-d",
					"--wait",
				],
				[
					...g,
					"down",
				],
				[
					...g,
					"down",
				],
				[
					...g,
					"up",
					"-d",
					"--wait",
				],
				[
					...g,
					"up",
					"-d",
					"--build",
					"--force-recreate",
					"--wait",
					"api",
				],
				[
					...g,
					"down",
					"-v",
					"--remove-orphans",
				],
				[
					...g,
					"up",
					"-d",
					"--build",
					"--wait",
				],
				[
					...g,
					"logs",
					"--tail=50",
					"--follow",
					"web",
				],
				[
					...g,
					"ps",
				],
				[
					...g,
					"exec",
					"api",
					"sh",
				],
				[
					...g,
					"exec",
					"api",
					"bun",
					"test",
				],
			]);
			const known = compose({
				services: [
					"db",
				],
			}) as unknown as Record<
				string,
				{
					args?: Record<
						string,
						{
							choices?: readonly string[];
						}
					>;
				}
			>;
			expect(known.logs?.args?.svc?.choices).toEqual([
				"db",
			]);
			process.env.FAKE_EXIT = "2";
			await expect(
				runCompose({}, ctx(), [
					"ps",
				]),
			).rejects.toThrow("exited with code 2");
		} finally {
			delete process.env.DOBUN_DOCKER;
			delete process.env.FAKE_EXIT;
		}
	});
});

describe("compose service scan", () => {
	test("reads top-level service names only", () => {
		expect(
			servicesInFile(
				[
					"name: stack",
					"services:",
					"  api:",
					"    image: x",
					"    ports:",
					"      - 80:80",
					"  # comment",
					'  "web":',
					"    build: .",
					"volumes:",
					"  data:",
				].join("\n"),
			),
		).toEqual([
			"api",
			"web",
		]);
		expect(servicesInFile("version: 3\n")).toEqual([]);
	});
});

const FAKE_DOCKER = join(import.meta.dir, "..", "fixtures", "compose", "fake-docker.ts");
const FAKE_SSH = join(import.meta.dir, "..", "fixtures", "ssh", "fake-ssh.ts");

interface DockerCall {
	argv: string[];
	cwd: string;
	stdin: string;
	COMPOSE_BAKE: string | null;
	TASK_VALUE: string | null;
}

const stack: ComposeOptions = {
	files: (mode) => [
		"docker-compose.base.yml",
		`docker-compose.${mode}.yml`,
	],
	project: "stack",
	envFile: (mode) => (mode === "prod" ? "/srv/stack/compose.env" : undefined),
	env: {
		COMPOSE_BAKE: "true",
	},
};

describe("composeArgv", () => {
	test("is the docker compose command as a pure argv", () => {
		expect(
			composeArgv(stack, "prod", [
				"up",
				"-d",
			]),
		).toEqual([
			"docker",
			"compose",
			"-f",
			"docker-compose.base.yml",
			"-f",
			"docker-compose.prod.yml",
			"-p",
			"stack",
			"--env-file",
			"/srv/stack/compose.env",
			"up",
			"-d",
		]);
		expect(
			composeArgv({}, "", [
				"ps",
			]),
		).toEqual([
			"docker",
			"compose",
			"ps",
		]);
	});

	test("runs on another host over a dobun/ssh session", async () => {
		const log = join(dir("remote-compose"), "ssh.jsonl");
		process.env.DOBUN_SSH = JSON.stringify([
			process.execPath,
			FAKE_SSH,
		]);
		process.env.FAKE_SSH_LOG = log;
		try {
			await using host = await ssh(
				{
					signal: new AbortController().signal,
				},
				"deploy@example.com",
				{
					multiplex: false,
				},
			);
			await host.$`${composeArgv(stack, "prod", [
				"run",
				"--rm",
				"-T",
				"migrate",
			])}`
				.cwd("/srv/stack/current")
				.stdin("rows")
				.quiet();
			const call = JSON.parse(readFileSync(log, "utf8").trim()) as {
				command: string;
				stdin: string;
			};
			expect(call.command).toBe(
				"cd /srv/stack/current && docker compose -f docker-compose.base.yml -f docker-compose.prod.yml -p stack --env-file /srv/stack/compose.env run --rm -T migrate",
			);
			expect(call.stdin).toBe("rows");
		} finally {
			delete process.env.DOBUN_SSH;
			delete process.env.FAKE_SSH_LOG;
		}
	});
});

describe("runCompose", () => {
	const base = dir("run-compose");
	mkdirSync(join(base, "infra"), {
		recursive: true,
	});
	const log = join(base, "docker.jsonl");
	const ctx = (signal: AbortSignal = new AbortController().signal) => ({
		mode: "dev",
		cwd: base,
		signal,
	});
	const lastCall = (): DockerCall => {
		const lines = readFileSync(log, "utf8").trim().split("\n");
		return JSON.parse(lines.at(-1) ?? "{}") as DockerCall;
	};
	const withDocker = async (body: () => Promise<void>): Promise<void> => {
		process.env.DOBUN_DOCKER = JSON.stringify([
			process.execPath,
			FAKE_DOCKER,
		]);
		process.env.FAKE_DOCKER_LOG = log;
		process.env.TASK_VALUE = "from-task-env";
		try {
			await body();
		} finally {
			for (const key of [
				"DOBUN_DOCKER",
				"FAKE_DOCKER_LOG",
				"FAKE_DOCKER_SLEEP",
				"FAKE_DOCKER_STDIN",
				"FAKE_EXIT",
				"TASK_VALUE",
			]) {
				delete process.env[key];
			}
		}
	};

	test("the three-argument call: ctx.mode, the task env plus options.env, inherited stdin", async () => {
		await withDocker(async () => {
			await runCompose(stack, ctx(), [
				"ps",
			]);
			const call = lastCall();
			expect(call.argv).toEqual([
				"compose",
				"-f",
				"docker-compose.base.yml",
				"-f",
				"docker-compose.dev.yml",
				"-p",
				"stack",
				"ps",
			]);
			expect(call.COMPOSE_BAKE).toBe("true");
			expect(call.TASK_VALUE).toBe("from-task-env");
			expect(realpathSync(call.cwd)).toBe(realpathSync(base));
		});
	});

	test("the fourth argument feeds stdin and overrides the mode; options.cwd is relative to the task", async () => {
		await withDocker(async () => {
			process.env.FAKE_DOCKER_STDIN = "1";
			await runCompose(
				{
					...stack,
					cwd: "infra",
				},
				ctx(),
				[
					"run",
					"-T",
					"migrate",
				],
				{
					stdin: "rows on stdin",
					mode: "prod",
				},
			);
			const call = lastCall();
			expect(call.argv).toEqual([
				"compose",
				"-f",
				"docker-compose.base.yml",
				"-f",
				"docker-compose.prod.yml",
				"-p",
				"stack",
				"--env-file",
				"/srv/stack/compose.env",
				"run",
				"-T",
				"migrate",
			]);
			expect(call.stdin).toBe("rows on stdin");
			expect(realpathSync(call.cwd)).toBe(realpathSync(join(base, "infra")));
			await runCompose(
				stack,
				ctx(),
				[
					"ps",
				],
				{
					stdin: "ignore",
				},
			);
			expect(lastCall().stdin).toBe("");
		});
	});

	test("an abort stops compose and rejects", async () => {
		await withDocker(async () => {
			process.env.FAKE_DOCKER_SLEEP = "20000";
			const aborter = new AbortController();
			const running = runCompose(stack, ctx(aborter.signal), [
				"up",
			]);
			setTimeout(() => aborter.abort(), 200);
			const started = Date.now();
			await expect(running).rejects.toThrow("docker compose up was stopped: the task was aborted");
			expect(Date.now() - started).toBeLessThan(5000);
			await expect(
				runCompose(stack, ctx(aborter.signal), [
					"ps",
				]),
			).rejects.toThrow("was not started");
		});
	});
});

describe("compose base directory", () => {
	test("defaults to the directory of the do.ts the loader publishes", () => {
		const member = dir("member");
		writeFileSync(join(member, "compose.yml"), "services:\n  worker:\n    image: x\n");
		const key = Symbol.for("dobun.taskfile.v1");
		const global = globalThis as Record<symbol, unknown>;
		const previous = global[key];
		global[key] = join(member, "do.ts");
		try {
			const tasks = compose() as unknown as Record<
				string,
				{
					args?: Record<
						string,
						{
							suggest?: readonly string[];
						}
					>;
				}
			>;
			expect(tasks.logs?.args?.svc?.suggest).toEqual([
				"worker",
			]);
		} finally {
			global[key] = previous;
		}
	});
});
