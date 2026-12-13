/** dobun/ssh: sessions, connection sharing, stdin, tty, upload and abort, against a fake ssh. */

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { shellQuote, ssh } from "~/ssh";
import type { TaskCtx } from "~/types";

const FAKE = join(import.meta.dir, "..", "fixtures", "ssh", "fake-ssh.ts");
const scratch = mkdtempSync(join(tmpdir(), "dobun-ssh-unit-"));
const saved = {
	DOBUN_SSH: process.env.DOBUN_SSH,
	FAKE_SSH_LOG: process.env.FAKE_SSH_LOG,
	FAKE_SSH_RUN: process.env.FAKE_SSH_RUN,
	FAKE_SSH_SLEEP: process.env.FAKE_SSH_SLEEP,
	FAKE_EXIT: process.env.FAKE_EXIT,
};
let logIndex = 0;
let log = "";

interface Call {
	options: string[];
	flags: string[];
	target: string;
	command: string;
	stdin: string;
}

function calls(): Call[] {
	if (!existsSync(log)) {
		return [];
	}
	return readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Call);
}

function lastCall(): Call {
	const all = calls();
	const call = all.at(-1);
	if (call === undefined) {
		throw new Error("fake ssh was never called");
	}
	return call;
}

function ctx(signal: AbortSignal = new AbortController().signal): {
	signal: AbortSignal;
} {
	return {
		signal,
	};
}

/**
 * A remote command starts on its first `then`, like Bun Shell's `$`. Bun
 * 1.4.0's `rejects` matcher waits on a Promise without calling its `then`, so
 * a command handed to it directly never starts and the wait never ends. The
 * matcher gets the derived promise instead, which carries the same outcome.
 */
function begun<T>(command: PromiseLike<T>): PromiseLike<T> {
	return command.then();
}

function controlPathOf(args: readonly string[]): string {
	const option = args.find((arg) => arg.startsWith("ControlPath="));
	if (option === undefined) {
		throw new Error("no ControlPath option");
	}
	return option.slice("ControlPath=".length);
}

function setPlatform(platform: NodeJS.Platform): () => void {
	const original = Object.getOwnPropertyDescriptor(process, "platform");
	Object.defineProperty(process, "platform", {
		value: platform,
		configurable: true,
	});
	return () => {
		if (original !== undefined) {
			Object.defineProperty(process, "platform", original);
		}
	};
}

beforeAll(() => {
	process.env.DOBUN_SSH = JSON.stringify([
		process.execPath,
		FAKE,
	]);
});

afterEach(() => {
	delete process.env.FAKE_SSH_RUN;
	delete process.env.FAKE_SSH_SLEEP;
	delete process.env.FAKE_EXIT;
	logIndex++;
	log = join(scratch, `calls-${logIndex}.jsonl`);
	process.env.FAKE_SSH_LOG = log;
});

afterAll(() => {
	for (const [key, value] of Object.entries(saved)) {
		if (value === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = value;
		}
	}
	rmSync(scratch, {
		recursive: true,
		force: true,
	});
});

log = join(scratch, "calls-0.jsonl");
process.env.FAKE_SSH_LOG = log;

describe("shellQuote", () => {
	test("safe words stay bare, others are single-quoted", () => {
		expect(shellQuote("main")).toBe("main");
		expect(shellQuote("a b")).toBe("'a b'");
		expect(shellQuote("it's")).toBe("'it'\\''s'");
		expect(shellQuote("")).toBe("''");
	});
});

describe("host.$", () => {
	test("quotes values, expands arrays, keeps raw, and runs from a cwd", async () => {
		await using host = await ssh(ctx(), "me@host", {
			multiplex: false,
		});
		const result = await host.$`git checkout ${"feat/x y"} ${[
			"--",
			"a b",
		]} ${{
			raw: "&& echo ok",
		}}`
			.cwd("~/app dir")
			.quiet();
		expect(result.exitCode).toBe(0);
		expect(lastCall().command).toBe(`cd "$HOME"/'app dir' && git checkout 'feat/x y' -- 'a b' && echo ok`);
		expect(result.stdout).toContain("target=me@host");
		await host.$`ls`.cwd("/srv/my app").quiet();
		expect(lastCall().command).toBe(`cd '/srv/my app' && ls`);
		await host.$`ls`.cwd("~").quiet();
		expect(lastCall().command).toBe(`cd "$HOME" && ls`);
	});

	test("streams output with the host prefix and returns it", async () => {
		const written: string[] = [];
		const original = process.stdout.write.bind(process.stdout);
		process.stdout.write = ((chunk: string | Uint8Array) => {
			written.push(String(chunk));
			return true;
		}) as typeof process.stdout.write;
		let stdout = "";
		try {
			await using host = await ssh(ctx(), "deploy@example.com", {
				multiplex: false,
			});
			stdout = (await host.$`pwd`).stdout;
		} finally {
			process.stdout.write = original;
		}
		expect(stdout).toBe("target=deploy@example.com\ncommand=pwd\n");
		expect(written.join("")).toBe("example.com | target=deploy@example.com\nexample.com | command=pwd\n");
	});

	test("a label replaces the prefix", async () => {
		const written: string[] = [];
		const out = process.stdout.write.bind(process.stdout);
		process.stdout.write = ((chunk: string | Uint8Array) => {
			written.push(String(chunk));
			return true;
		}) as typeof process.stdout.write;
		try {
			await using host = await ssh(ctx(), "me@host", {
				label: "box",
				multiplex: false,
			});
			await host.$`true`;
		} finally {
			process.stdout.write = out;
		}
		expect(written.join("")).toContain("box | command=true\n");
	});

	test("a non-zero exit throws unless nothrow; 255 explains itself", async () => {
		await using host = await ssh(ctx(), "me@host", {
			multiplex: false,
		});
		process.env.FAKE_EXIT = "3";
		await expect(begun(host.$`false`.quiet())).rejects.toThrow("ssh me@host: `false` exited with code 3");
		const tolerated = await host.$`false`.quiet().nothrow();
		expect(tolerated.exitCode).toBe(3);
		process.env.FAKE_EXIT = "255";
		await expect(begun(host.$`true`.quiet())).rejects.toThrow("ssh could not connect or log in");
	});

	test("stdin: none by default, then text, bytes or a Blob", async () => {
		await using host = await ssh(ctx(), "me@host", {
			multiplex: false,
		});
		await host.$`cat`.quiet();
		expect(lastCall().stdin).toBe("");
		await host.$`cat`.stdin("hello text").quiet();
		expect(lastCall().stdin).toBe("hello text");
		await host.$`cat`.stdin(new TextEncoder().encode("hello bytes")).quiet();
		expect(lastCall().stdin).toBe("hello bytes");
		const file = join(scratch, "input.txt");
		writeFileSync(file, "hello file");
		await host.$`cat`.stdin(Bun.file(file)).quiet();
		expect(lastCall().stdin).toBe("hello file");
		// stdin never travels in the argv
		expect(lastCall().command).toBe("cat");
	});

	test("tty asks ssh for a terminal and hands it the task's stdio", async () => {
		await using host = await ssh(ctx(), "me@host", {
			multiplex: false,
		});
		const result = await host.$`sudo systemctl restart app`.tty();
		const call = lastCall();
		expect(call.flags).toContain("-t");
		expect(call.target).toBe("me@host");
		expect(call.command).toBe("sudo systemctl restart app");
		expect(result.stdout).toBe("");
		expect(result.exitCode).toBe(0);
	});

	test("options are fixed once the command started", async () => {
		await using host = await ssh(ctx(), "me@host", {
			multiplex: false,
		});
		const command = host.$`ls`.quiet();
		await command;
		expect(() => command.nothrow()).toThrow("already started");
		// awaiting twice runs it once
		const before = calls().length;
		await command;
		expect(calls().length).toBe(before);
	});
});

describe.skipIf(process.platform === "win32")("connection sharing", () => {
	test("commands share one ControlMaster socket; close sends -O exit and removes it", async () => {
		const host = await ssh(ctx(), "deploy@example.com", {
			args: [
				"-p",
				"2222",
			],
		});
		expect(host.multiplexed).toBe(true);
		const socket = controlPathOf(host.args);
		expect(host.args).toEqual([
			"-o",
			"ControlMaster=auto",
			"-o",
			`ControlPath=${socket}`,
			"-o",
			"ControlPersist=60",
			"-p",
			"2222",
			"deploy@example.com",
		]);
		expect(existsSync(dirname(socket))).toBe(true);
		expect(statSync(dirname(socket)).mode & 0o777).toBe(0o700);
		await host.$`echo one`.quiet();
		await host.$`echo two`.quiet();
		expect(existsSync(socket)).toBe(true);
		const run = calls();
		expect(run.map((call) => call.options)).toEqual([
			[
				"ControlMaster=auto",
				`ControlPath=${socket}`,
				"ControlPersist=60",
			],
			[
				"ControlMaster=auto",
				`ControlPath=${socket}`,
				"ControlPersist=60",
			],
		]);
		await host.close();
		const exit = lastCall();
		expect(exit.flags).toEqual([
			"-p",
			"2222",
			"-O",
			"exit",
		]);
		expect(exit.target).toBe("deploy@example.com");
		expect(existsSync(dirname(socket))).toBe(false);
		const count = calls().length;
		await host.close();
		expect(calls().length).toBe(count);
	});

	test("await using closes the session at scope exit", async () => {
		let socket = "";
		{
			await using host = await ssh(ctx(), "me@host");
			socket = controlPathOf(host.args);
			await host.$`true`.quiet();
		}
		expect(lastCall().flags).toContain("-O");
		expect(existsSync(dirname(socket))).toBe(false);
	});

	test("a session that never connected closes without calling ssh", async () => {
		const host = await ssh(ctx(), "me@host");
		const socket = controlPathOf(host.args);
		await host.close();
		expect(calls()).toEqual([]);
		expect(existsSync(dirname(socket))).toBe(false);
	});

	test("the socket path fits the Unix socket limit", async () => {
		await using host = await ssh(ctx(), "me@host");
		// ssh appends a 17-character suffix while it sets the master up; macOS allows 104 bytes.
		expect(controlPathOf(host.args).length + 17).toBeLessThan(104);
	});

	test("host.args drives your own ssh on the same connection, as in a git archive pipe", async () => {
		await using host = await ssh(ctx(), "me@host");
		await $`echo archive | ${process.execPath} ${FAKE} ${host.args} ${"tar -x -C /srv/app"}`.quiet();
		const call = lastCall();
		expect(call.options).toContain(`ControlPath=${controlPathOf(host.args)}`);
		expect(call.target).toBe("me@host");
		expect(call.command).toBe("tar -x -C /srv/app");
		expect(call.stdin).toBe("archive\n");
	});
});

describe("Windows", () => {
	test("degrades to one connection per command, with no socket", async () => {
		const restore = setPlatform("win32");
		try {
			await using host = await ssh(ctx(), "me@host", {
				args: [
					"-p",
					"2222",
				],
			});
			expect(host.multiplexed).toBe(false);
			expect(host.args).toEqual([
				"-p",
				"2222",
				"me@host",
			]);
			await host.$`ls`.quiet();
			expect(lastCall().options).toEqual([]);
		} finally {
			restore();
		}
	});

	test("multiplex: true fails with a clear message", async () => {
		const restore = setPlatform("win32");
		try {
			await expect(
				ssh(ctx(), "me@host", {
					multiplex: true,
				}),
			).rejects.toThrow("Windows OpenSSH does not have");
		} finally {
			restore();
		}
	});
});

describe("abort", () => {
	test.skipIf(process.platform === "win32")("stops a running command and closes the session", async () => {
		const aborter = new AbortController();
		const host = await ssh(ctx(aborter.signal), "me@host");
		const socket = controlPathOf(host.args);
		process.env.FAKE_SSH_SLEEP = "20000";
		const running = host.$`sleep 20`.quiet();
		const settled = running.then(
			() => "resolved",
			(error: Error) => error.message,
		);
		const deadline = Date.now() + 10_000;
		while (!existsSync(socket) && Date.now() < deadline) {
			await Bun.sleep(20);
		}
		const started = Date.now();
		aborter.abort();
		expect(await settled).toContain("was stopped: the task was aborted");
		expect(Date.now() - started).toBeLessThan(5000);
		const closedBy = Date.now() + 10_000;
		while (existsSync(dirname(socket)) && Date.now() < closedBy) {
			await Bun.sleep(20);
		}
		expect(existsSync(dirname(socket))).toBe(false);
		await expect(begun(host.$`ls`.quiet())).rejects.toThrow("was not started: the task was aborted");
	});

	test("a target that ssh would read as an option is refused before ssh runs", async () => {
		for (const target of [
			"-oProxyCommand=touch pwned",
			"-V",
			"",
		]) {
			await expect(ssh(ctx(), target)).rejects.toThrow("is not a host");
		}
		expect(calls()).toEqual([]);
	});

	test("an aborted task cannot open a session", async () => {
		const aborter = new AbortController();
		aborter.abort();
		await expect(ssh(ctx(aborter.signal), "me@host")).rejects.toThrow("not opened");
	});
});

describe("upload", () => {
	test("sends the content on stdin and renames <path>.next into place", async () => {
		await using host = await ssh(ctx(), "me@host", {
			multiplex: false,
		});
		await host.upload("/srv/app/.env", "SECRET=1\n");
		const call = lastCall();
		expect(call.stdin).toBe("SECRET=1\n");
		expect(call.command).not.toContain("SECRET");
		expect(call.command).toBe(
			"mkdir -p /srv/app && (umask 077 && cat > /srv/app/.env.next) && chmod 0600 /srv/app/.env.next && mv -f /srv/app/.env.next /srv/app/.env",
		);
		await host.upload("~/my dir/run.sh", new TextEncoder().encode("echo hi\n"), {
			mode: 0o755,
		});
		expect(lastCall().command).toBe(
			`mkdir -p "$HOME"/'my dir' && (umask 077 && cat > "$HOME"/'my dir/run.sh.next') && chmod 0755 "$HOME"/'my dir/run.sh.next' && mv -f "$HOME"/'my dir/run.sh.next' "$HOME"/'my dir/run.sh'`,
		);
	});

	test("a bad mode or a failed write throws", async () => {
		await using host = await ssh(ctx(), "me@host", {
			multiplex: false,
		});
		await expect(
			host.upload("/x", "y", {
				mode: 0o1_0000,
			}),
		).rejects.toThrow("upload mode must be a file mode");
		process.env.FAKE_EXIT = "1";
		await expect(host.upload("/x", "y")).rejects.toThrow("ssh me@host: upload to /x failed with code 1");
	});

	test.skipIf(process.platform === "win32")("writes the file with its mode and leaves no .next behind", async () => {
		process.env.FAKE_SSH_RUN = "1";
		const remote = join(scratch, "remote", "env");
		const path = join(remote, "compose.env");
		await using host = await ssh(ctx(), "me@host");
		await host.upload(path, "A=1\n");
		expect(readFileSync(path, "utf8")).toBe("A=1\n");
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(existsSync(`${path}.next`)).toBe(false);
		await host.upload(path, "A=2\n", {
			mode: 0o644,
		});
		expect(readFileSync(path, "utf8")).toBe("A=2\n");
		expect(statSync(path).mode & 0o777).toBe(0o644);
	});
});

describe("the task context", () => {
	test("has no ssh: sessions come from dobun/ssh", () => {
		const check = (taskCtx: TaskCtx): void => {
			// @ts-expect-error ssh moved off the context into dobun/ssh
			void taskCtx.ssh;
		};
		expect(typeof check).toBe("function");
	});
});
