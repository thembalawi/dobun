/** `ctx.exec` and the env every task child gets. */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { cleanEnv, makeExec, taskEnv, withBinPath } from "~/core/exec";

const root = realpathSync(mkdtempSync(join(tmpdir(), "dobun-exec-")));
const nested = join(root, "pkg", "app");
mkdirSync(join(root, "node_modules", ".bin"), {
	recursive: true,
});
mkdirSync(join(nested, "node_modules", ".bin"), {
	recursive: true,
});

afterAll(() => {
	rmSync(root, {
		recursive: true,
		force: true,
	});
});

const BUN = process.execPath;
const env = {
	...process.env,
	EXEC_TEST: "from-task-env",
};

describe("withBinPath", () => {
	test("puts every node_modules/.bin from cwd upward ahead of PATH, nearest first", () => {
		const out = withBinPath(
			{
				PATH: "/usr/bin",
			},
			nested,
		);
		expect(out.PATH?.split(delimiter)).toEqual([
			join(nested, "node_modules", ".bin"),
			join(root, "node_modules", ".bin"),
			"/usr/bin",
		]);
	});

	test("keeps the existing PATH key's casing and adds nothing twice", () => {
		const bin = join(nested, "node_modules", ".bin");
		const once = withBinPath(
			{
				Path: "/usr/bin",
			},
			nested,
		);
		expect(once.Path?.startsWith(bin)).toBe(true);
		expect(once.PATH).toBeUndefined();
		expect(withBinPath(once, nested)).toBe(once);
	});

	test("an unset PATH becomes just the bins; a tree with no bins is untouched", () => {
		expect(withBinPath({}, nested).PATH?.split(delimiter)[0]).toBe(join(nested, "node_modules", ".bin"));
		const bare = {
			PATH: "/usr/bin",
		};
		const outside = mkdtempSync(join(tmpdir(), "dobun-exec-bare-"));
		try {
			// Only meaningful when no ancestor of the temp dir has node_modules/.bin.
			const result = withBinPath(bare, outside);
			expect(result.PATH?.endsWith("/usr/bin")).toBe(true);
		} finally {
			rmSync(outside, {
				recursive: true,
				force: true,
			});
		}
	});
});

describe("cleanEnv and taskEnv", () => {
	test("unset keys are dropped; taskEnv adds the bins and leaves the input alone", () => {
		const input = {
			A: "1",
			B: undefined,
			PATH: "/usr/bin",
		};
		expect(cleanEnv(input)).toEqual({
			A: "1",
			PATH: "/usr/bin",
		});
		const out = taskEnv(input, nested);
		expect(out.B).toBeUndefined();
		expect(out.PATH?.startsWith(join(nested, "node_modules", ".bin"))).toBe(true);
		expect(input.PATH).toBe("/usr/bin");
	});
});

describe("makeExec", () => {
	test("runs in the task's cwd and env; pipe captures stdout and stderr", async () => {
		const exec = makeExec(nested, env, new AbortController().signal);
		const result = await exec(
			[
				BUN,
				"-e",
				"console.log(process.cwd()); console.log(process.env.EXEC_TEST); console.error('to-stderr')",
			],
			{
				stdout: "pipe",
			},
		);
		expect(result.exitCode).toBe(0);
		const [cwd, value] = result.stdout.trim().split(/\r?\n/);
		expect(realpathSync(cwd as string)).toBe(realpathSync(nested));
		expect(value).toBe("from-task-env");
		expect(result.stderr).toBe("to-stderr\n");
	});

	test("cwd and env options replace the task's", async () => {
		const exec = makeExec(nested, env, new AbortController().signal);
		const result = await exec(
			[
				BUN,
				"-e",
				"console.log(process.cwd()); console.log(process.env.EXEC_TEST ?? 'unset', process.env.OWN)",
			],
			{
				cwd: root,
				env: {
					PATH: process.env.PATH ?? "",
					OWN: "own",
				},
				stdout: "pipe",
			},
		);
		const [cwd, rest] = result.stdout.trim().split(/\r?\n/);
		expect(realpathSync(cwd as string)).toBe(realpathSync(root));
		expect(rest).toBe("unset own");
	});

	test("stdin takes a string, bytes or a Blob", async () => {
		const exec = makeExec(root, env, new AbortController().signal);
		const echo = [
			BUN,
			"-e",
			"process.stdout.write(await Bun.stdin.text())",
		];
		for (const stdin of [
			"text",
			new TextEncoder().encode("text"),
			new Blob([
				"text",
			]),
		]) {
			const result = await exec(echo, {
				stdin,
				stdout: "pipe",
			});
			expect(result.stdout).toBe("text");
		}
	});

	test("inherited output is not captured", async () => {
		const exec = makeExec(root, env, new AbortController().signal);
		const result = await exec([
			BUN,
			"-e",
			"",
		]);
		expect(result).toEqual({
			exitCode: 0,
			stdout: "",
			stderr: "",
		});
	});

	test("a non-zero exit throws `<argv0> exited with code N`; nothrow returns the code", async () => {
		const exec = makeExec(root, env, new AbortController().signal);
		const failing = [
			BUN,
			"-e",
			"process.exit(7)",
		];
		await expect(exec(failing)).rejects.toThrow(`${BUN} exited with code 7`);
		expect(
			(
				await exec(failing, {
					nothrow: true,
				})
			).exitCode,
		).toBe(7);
	});

	test("an empty argv is refused", async () => {
		const exec = makeExec(root, env, new AbortController().signal);
		await expect(exec([])).rejects.toThrow("exec needs a program");
	});

	test("an abort stops the program and the call rejects", async () => {
		const aborter = new AbortController();
		const exec = makeExec(root, env, aborter.signal);
		const startedAt = Date.now();
		const running = exec([
			BUN,
			"-e",
			"setInterval(() => {}, 1000)",
		]);
		setTimeout(() => aborter.abort(), 200);
		await expect(running).rejects.toThrow("was stopped: the task was aborted");
		expect(Date.now() - startedAt).toBeLessThan(5000);
	});

	test("an already aborted signal starts nothing", async () => {
		const aborter = new AbortController();
		aborter.abort();
		const exec = makeExec(root, env, aborter.signal);
		await expect(
			exec([
				BUN,
				"-e",
				"",
			]),
		).rejects.toThrow("was not started");
	});
});
