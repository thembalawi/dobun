/** `dobun bg`: start a service detached, see it, read its log, stop it. */

import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootTime, commandLineOf, recordLive } from "~/core/lifecycle";
import { copyFixture, runCli } from "./helpers";

async function freePort(): Promise<number> {
	const server = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: {
			data() {},
		},
	});
	const port = server.port;
	server.stop(true);
	return port;
}

async function reachable(port: number): Promise<boolean> {
	try {
		const res = await fetch(`http://127.0.0.1:${port}/`, {
			signal: AbortSignal.timeout(1000),
		});
		return res.ok;
	} catch {
		return false;
	}
}

describe("bg", () => {
	test("start returns once ready; ps, logs, stop", async () => {
		const dir = copyFixture("release");
		const port = await freePort();
		const env = {
			DOBUN_TEST_PORT: String(port),
		};
		const start = await runCli(
			dir,
			[
				"bg",
				"start",
				"server",
			],
			env,
		);
		try {
			expect(start.exitCode).toBe(0);
			expect(start.stdout).toContain("server ready");
			expect(await reachable(port)).toBe(true);

			const ps = await runCli(dir, [
				"bg",
				"ps",
				"--json",
			]);
			const entries = JSON.parse(ps.stdout) as {
				name: string;
				running: boolean;
				ports: number[];
			}[];
			expect(entries).toHaveLength(1);
			expect(entries[0]?.running).toBe(true);
			expect(entries[0]?.ports).toEqual([
				port,
			]);

			const logs = await runCli(dir, [
				"bg",
				"logs",
				"server",
			]);
			expect(logs.stdout).toContain(`SERVER UP ${port}`);

			const again = await runCli(
				dir,
				[
					"bg",
					"start",
					"server",
				],
				env,
			);
			expect(again.exitCode).toBe(2);
			expect(again.stderr).toContain("already running");
		} finally {
			const stop = await runCli(dir, [
				"bg",
				"stop",
			]);
			expect(stop.exitCode).toBe(0);
		}
		const deadline = Date.now() + 10_000;
		while ((await reachable(port)) && Date.now() < deadline) {
			await Bun.sleep(100);
		}
		expect(await reachable(port)).toBe(false);
		const ps = await runCli(dir, [
			"bg",
			"ps",
		]);
		expect(ps.stdout).toContain("nothing running");
	}, 60_000);

	test("a plain task just runs in the background", async () => {
		const dir = copyFixture("release");
		const r = await runCli(dir, [
			"bg",
			"start",
			"hello",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("running in the background");
		const deadline = Date.now() + 10_000;
		let log = "";
		while (!log.includes("hello-from-command") && Date.now() < deadline) {
			await Bun.sleep(100);
			log = (
				await runCli(dir, [
					"bg",
					"logs",
					"hello",
				])
			).stdout;
		}
		expect(log).toContain("hello-from-command");
	}, 30_000);
});

const IS_WINDOWS = process.platform === "win32";

describe("bg records outlive their process", () => {
	// The test runner's own pid: alive, but certainly not a dobun background run.
	const pid = process.pid;
	const now = Date.now();

	test("a record written before the last boot is stale even when its pid is alive", () => {
		expect(
			recordLive(
				{
					pid,
					startedAt: bootTime() - 60_000,
					argv: [],
				},
				() => "anything",
			),
		).toBe(false);
	});

	test("a dead pid is never live", () => {
		const gone = Bun.spawnSync([
			process.execPath,
			"-e",
			"",
		]).pid;
		expect(
			recordLive(
				{
					pid: gone,
					startedAt: now,
					argv: [],
				},
				() => "anything",
			),
		).toBe(false);
	});

	test.skipIf(IS_WINDOWS)("on POSIX the live command line must still be the recorded one", () => {
		const record = {
			pid,
			startedAt: now,
			argv: [
				"--color=never",
				"server",
			],
			entry: "/somewhere/dobun/cli.js",
		};
		expect(recordLive(record, () => "bun /somewhere/dobun/cli.js --color=never --yes server")).toBe(true);
		expect(recordLive(record, () => "postgres: writer process")).toBe(false);
		expect(recordLive(record, () => undefined)).toBe(false);
	});

	test.skipIf(IS_WINDOWS)("the command line of a live process can be read", async () => {
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				"setInterval(() => {}, 1000)",
				"marker-word",
			],
			{
				stdout: "ignore",
				stderr: "ignore",
			},
		);
		try {
			// Until the child has exec'd, /proc shows an empty (or the parent's) command line.
			let line = commandLineOf(child.pid);
			const deadline = Date.now() + 5000;
			while (!line?.includes("marker-word") && Date.now() < deadline) {
				await Bun.sleep(10);
				line = commandLineOf(child.pid);
			}
			expect(line).toContain("marker-word");
		} finally {
			child.kill();
			await child.exited;
		}
		expect(commandLineOf(child.pid)).toBeUndefined();
	});

	test("ps and start ignore a record whose pid now belongs to another program", async () => {
		const dir = copyFixture("release");
		try {
			const bg = join(dir, ".dobun", "bg");
			mkdirSync(bg, {
				recursive: true,
			});
			writeFileSync(
				join(bg, "hello.json"),
				JSON.stringify({
					name: "hello",
					pid,
					startedAt: IS_WINDOWS ? bootTime() - 60_000 : now,
					cwd: dir,
					argv: [
						"--color=never",
						"hello",
					],
					entry: join(dir, "not-the-test-runner.ts"),
					log: join(bg, "hello.log"),
					ports: [],
				}),
			);
			const ps = await runCli(dir, [
				"bg",
				"ps",
				"--json",
			]);
			const entries = JSON.parse(ps.stdout) as {
				running: boolean;
			}[];
			expect(entries[0]?.running).toBe(false);
			const stop = await runCli(dir, [
				"bg",
				"stop",
			]);
			expect(stop.stdout).toContain("nothing running");
		} finally {
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	});
});
