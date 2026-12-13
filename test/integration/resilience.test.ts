import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { CLI, copyFixture, runCli, tempProject } from "./helpers";

const READY_FIXTURE = copyFixture("ready");
const INVALID_READY_FIXTURE = copyFixture("invalid-ready");
const TIMEOUT_FIXTURE = copyFixture("timeout");

interface Session {
	output(): string;
	waitFor(needle: string, ms: number): Promise<void>;
	stop(): Promise<void>;
}

function startSession(dir: string, args: string[], env?: Record<string, string>): Session {
	const proc = Bun.spawn(
		[
			process.execPath,
			CLI,
			"--color=never",
			...args,
		],
		{
			cwd: dir,
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				NO_COLOR: "1",
				...env,
			},
		},
	);
	let out = "";
	const collect = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
		for await (const chunk of stream) {
			out += new TextDecoder().decode(chunk);
		}
	};
	void collect(proc.stdout as ReadableStream<Uint8Array>);
	void collect(proc.stderr as ReadableStream<Uint8Array>);
	return {
		output: () => out,
		waitFor: async (needle, ms) => {
			const deadline = Date.now() + ms;
			while (!out.includes(needle)) {
				if (Date.now() > deadline) {
					throw new Error(`timeout waiting for ${JSON.stringify(needle)}\n--- output ---\n${out}`);
				}
				await Bun.sleep(50);
			}
		},
		stop: async () => {
			proc.kill();
			await proc.exited;
		},
	};
}

/** Grab an OS-assigned free port, then release it for the fixture to claim. */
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

describe("service readiness", () => {
	test("log probe: dependent starts only after the ready line", async () => {
		// Stream order: grouped output would hold the service's lines until it exits.
		const session = startSession(READY_FIXTURE, [
			"--log-order=stream",
			"uses:log",
		]);
		try {
			await session.waitFor("LOG DEPENDENT RAN", 20_000);
			expect(session.output()).toContain("SVC READY");
			const out = session.output();
			expect(out.indexOf("SVC READY")).toBeLessThan(out.indexOf("LOG DEPENDENT RAN"));
		} finally {
			await session.stop();
		}
	}, 30_000);

	test("port probe: dependent waits for the TCP listener", async () => {
		const port = await freePort();
		const session = startSession(
			READY_FIXTURE,
			[
				"uses:port",
			],
			{
				DOBUN_TEST_PORT: String(port),
			},
		);
		try {
			await session.waitFor("PORT DEPENDENT RAN", 20_000);
		} finally {
			await session.stop();
		}
	}, 30_000);

	test("url probe: dependent waits for a 2xx response", async () => {
		const port = await freePort();
		const session = startSession(
			READY_FIXTURE,
			[
				"uses:url",
			],
			{
				DOBUN_TEST_URL: `http://127.0.0.1:${port}/health`,
			},
		);
		try {
			await session.waitFor("URL DEPENDENT RAN", 20_000);
		} finally {
			await session.stop();
		}
	}, 30_000);

	test("probe timeout fails the service and skips dependents", async () => {
		const startedAt = Date.now();
		const result = await runCli(READY_FIXTURE, [
			"uses:never",
		]);
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("not ready after 600ms");
		expect(result.stdout).not.toContain("NEVER DEPENDENT RAN");
		// Proves the custom 600ms budget applied (default is 30s).
		expect(Date.now() - startedAt).toBeLessThan(25_000);
	}, 30_000);

	test("ready on a non-persistent task is a config error", async () => {
		const result = await runCli(INVALID_READY_FIXTURE, [
			"notaservice",
		]);
		expect(result.exitCode).toBe(3);
		expect(result.stderr).toContain("persistent");
	});
});

describe("retry", () => {
	test("succeeds on attempt 3 and caches; next run is a hit", async () => {
		const dir = copyFixture("retry");
		const result = await runCli(dir, [
			"flaky",
		]);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("FLAKY attempt=1");
		expect(result.stdout).toContain("FLAKY attempt=2");
		expect(result.stdout).toContain("FLAKY attempt=3");
		expect(result.stderr).toContain("retrying");
		expect(result.stderr).toContain("3 attempts");

		const second = await runCli(dir, [
			"flaky",
		]);
		expect(second.stderr).toContain("(cached)");
		// A hit replays the log of the attempt that succeeded, nothing else.
		expect(second.stdout).toContain("FLAKY attempt=3");
		expect(second.stdout).not.toContain("FLAKY attempt=1");
	});

	test("retry works identically in the piped profile (--isolate)", async () => {
		const dir = copyFixture("retry");
		const result = await runCli(dir, [
			"--isolate",
			"flaky",
		]);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("FLAKY attempt=3");
		expect(result.stderr).toContain("3 attempts");
	});

	test("exhausted retries fail with the final error", async () => {
		const dir = copyFixture("retry");
		const result = await runCli(dir, [
			"hopeless",
		]);
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain("HOPELESS attempt=2");
		expect(result.stdout).not.toContain("HOPELESS attempt=3");
		expect(result.stderr).toContain("always fails");
	});

	test("fail-fast abort cancels a pending retry delay", async () => {
		const dir = copyFixture("retry");
		const startedAt = Date.now();
		const result = await runCli(dir, [
			"slow-retry",
			"quick-fail",
		]);
		expect(result.exitCode).toBe(1);
		// slow-retry's 5s delay must be cancelled by quick-fail's fail-fast.
		expect(Date.now() - startedAt).toBeLessThan(4500);
		const attempts = result.stdout.split("SLOW-RETRY ATTEMPT").length - 1;
		expect(attempts).toBe(1);
	}, 20_000);
});

describe("timeout", () => {
	test("a plain run: the task fails after its budget", async () => {
		const startedAt = Date.now();
		const result = await runCli(TIMEOUT_FIXTURE, [
			"slow",
		]);
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("timed out after 300ms");
		expect(result.stdout).not.toContain("SLOW FINISHED");
		expect(Date.now() - startedAt).toBeLessThan(10_000);
	}, 20_000);

	test("same semantics under --isolate", async () => {
		const result = await runCli(TIMEOUT_FIXTURE, [
			"--isolate",
			"slow",
		]);
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain("timed out after 300ms");
	}, 20_000);

	test("a task inside its budget passes", async () => {
		const result = await runCli(TIMEOUT_FIXTURE, [
			"quick",
		]);
		expect(result.exitCode).toBe(0);
		expect(result.stdout).toContain("QUICK DONE");
	});
});

const IS_WINDOWS = process.platform === "win32";

/**
 * A program that starts a grandchild, records both pids in `pids.json`, and
 * then runs forever. With `stubborn`, both ignore SIGTERM, so only a hard
 * kill of the whole tree stops them.
 */
const TREE_SCRIPT = `
import { writeFileSync } from "node:fs";
const stubborn = process.argv.includes("stubborn");
const keep = stubborn ? 'process.on("SIGTERM", () => {}); ' : "";
if (stubborn) process.on("SIGTERM", () => {});
const child = Bun.spawn([process.execPath, "-e", keep + "setInterval(() => {}, 1000)"], {
	stdin: "ignore",
	stdout: "ignore",
	stderr: "ignore",
});
writeFileSync("pids.json", JSON.stringify({ parent: process.pid, child: child.pid }));
console.log("TREE UP");
setInterval(() => {}, 1000);
`;

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function treePids(dir: string): number[] {
	const file = join(dir, "pids.json");
	if (!existsSync(file)) {
		throw new Error("the task never wrote pids.json — it did not start before the timeout");
	}
	const pids = JSON.parse(readFileSync(file, "utf8")) as {
		parent: number;
		child: number;
	};
	return [
		pids.parent,
		pids.child,
	];
}

/** Poll until no pid is alive (true), or give up after `ms` (false). */
async function allGone(pids: readonly number[], ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (pids.some(alive)) {
		if (Date.now() > deadline) {
			return false;
		}
		await Bun.sleep(50);
	}
	return true;
}

/** Last resort so a failing test never leaves processes behind. */
function reap(pids: readonly number[]): void {
	for (const pid of pids) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// gone
		}
	}
}

function treeProject(body: string): string {
	return tempProject("tree", {
		"tree.ts": TREE_SCRIPT,
		"do.ts": `import { defineTasks } from "{{dobun}}";\nexport default defineTasks({\n${body}\n});\n`,
	});
}

describe("a stopped task leaves no process behind", () => {
	test("a timed-out command task: the command and its grandchild are gone", async () => {
		const dir = treeProject(`tree: { timeoutMs: 2000, run: "bun tree.ts" },`);
		let pids: number[] = [];
		try {
			const result = await runCli(dir, [
				"tree",
			]);
			expect(result.exitCode).toBe(1);
			expect(result.stderr).toContain("timed out after 2000ms");
			pids = treePids(dir);
			expect(await allGone(pids, 5000)).toBe(true);
		} finally {
			reap(pids);
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	}, 30_000);

	test("a timed-out command whose tree ignores SIGTERM is killed after the grace period", async () => {
		const dir = treeProject(`tree: { timeoutMs: 2000, run: "bun tree.ts stubborn" },`);
		let pids: number[] = [];
		try {
			const startedAt = Date.now();
			const result = await runCli(dir, [
				"tree",
			]);
			expect(result.exitCode).toBe(1);
			pids = treePids(dir);
			expect(await allGone(pids, 5000)).toBe(true);
			// 2s budget + 5s grace (POSIX) + margin.
			expect(Date.now() - startedAt).toBeLessThan(15_000);
		} finally {
			reap(pids);
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	}, 30_000);

	test("a timed-out function task: the shell command it started is gone", async () => {
		const dir = treeProject(`tree: { timeoutMs: 2000, run: async ({ $ }) => { await $\`bun tree.ts stubborn\`; } },`);
		let pids: number[] = [];
		try {
			const result = await runCli(dir, [
				"tree",
			]);
			expect(result.exitCode).toBe(1);
			expect(result.stderr).toContain("timed out after 2000ms");
			pids = treePids(dir);
			expect(await allGone(pids, 5000)).toBe(true);
		} finally {
			reap(pids);
			rmSync(dir, {
				recursive: true,
				force: true,
			});
		}
	}, 30_000);

	// After a cooperative exit the orphan is reached through its process
	// group; Windows has no groups (documented limit).
	test.skipIf(IS_WINDOWS)(
		"a function task that returns on abort: what it left running is swept",
		async () => {
			const dir = treeProject(
				`tree: { timeoutMs: 2000, run: async ({ $, signal }) => { $\`bun tree.ts\`.catch(() => {}); await new Promise((done) => signal.addEventListener("abort", done)); } },`,
			);
			let pids: number[] = [];
			try {
				const result = await runCli(dir, [
					"tree",
				]);
				expect(result.exitCode).toBe(1);
				pids = treePids(dir);
				expect(await allGone(pids, 5000)).toBe(true);
			} finally {
				reap(pids);
				rmSync(dir, {
					recursive: true,
					force: true,
				});
			}
		},
		30_000,
	);

	// Signals cannot be sent to a console program on Windows.
	test.skipIf(IS_WINDOWS)(
		"Ctrl-C on a piped run stops every task tree",
		async () => {
			const dir = treeProject(`a: "bun tree.ts",\nb: "bun -e \\"setInterval(() => {}, 1000)\\"",`);
			let pids: number[] = [];
			try {
				const proc = Bun.spawn(
					[
						process.execPath,
						CLI,
						"--color=never",
						"a",
						"b",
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
				const deadline = Date.now() + 10_000;
				while (!existsSync(join(dir, "pids.json")) && Date.now() < deadline) {
					await Bun.sleep(50);
				}
				pids = treePids(dir);
				proc.kill("SIGINT");
				expect(await proc.exited).toBe(130);
				expect(await allGone(pids, 5000)).toBe(true);
			} finally {
				reap(pids);
				rmSync(dir, {
					recursive: true,
					force: true,
				});
			}
		},
		30_000,
	);

	// A terminal sends Ctrl-C to its whole foreground process group.
	test.skipIf(IS_WINDOWS)(
		"Ctrl-C at a terminal reaches a foreground task's tree; the run ends interrupted",
		async () => {
			const dir = treeProject(`tree: "bun tree.ts",`);
			let pids: number[] = [];
			try {
				const proc = Bun.spawn(
					[
						process.execPath,
						CLI,
						"--color=never",
						"tree",
					],
					{
						cwd: dir,
						stdout: "pipe",
						stderr: "pipe",
						detached: true,
						env: {
							...process.env,
							NO_COLOR: "1",
							DOBUN_ASSUME_TTY: "1",
						},
					},
				);
				const deadline = Date.now() + 10_000;
				while (!existsSync(join(dir, "pids.json")) && Date.now() < deadline) {
					await Bun.sleep(50);
				}
				pids = treePids(dir);
				process.kill(-proc.pid, "SIGINT");
				const code = await proc.exited;
				if (code !== 130) {
					console.error(await new Response(proc.stderr as ReadableStream<Uint8Array>).text());
				}
				expect(code).toBe(130);
				expect(await allGone(pids, 5000)).toBe(true);
			} finally {
				reap(pids);
				rmSync(dir, {
					recursive: true,
					force: true,
				});
			}
		},
		30_000,
	);
});
