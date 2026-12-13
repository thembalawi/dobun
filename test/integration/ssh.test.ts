/** dobun/ssh end to end: a function task opens a session through the CLI, against a fake ssh. */

import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { runCli, tempProject } from "./helpers";

const SSH = join(import.meta.dir, "..", "..", "src", "ssh.ts").replaceAll("\\", "/");
const FAKE = join(import.meta.dir, "..", "fixtures", "ssh", "fake-ssh.ts");

const project = tempProject("ssh", {
	"do.ts": `import { defineTasks } from "{{dobun}}";
import { ssh } from "${SSH}";

const socketOf = (args: readonly string[]) => args.find((arg) => arg.startsWith("ControlPath="))?.slice(12) ?? "none";

export default defineTasks({
	ship: {
		run: async (ctx) => {
			await using host = await ssh(ctx, "deploy@vps.example", { label: "vps" });
			console.log("SOCKET " + socketOf(host.args));
			await host.$\`echo \${"it's"} \${["a b", "c"]}\`.cwd("~/app");
			await host.upload("/srv/app/.env", "TOKEN=abc\\n");
		},
	},
	hang: {
		timeoutMs: 500,
		run: async (ctx) => {
			await using host = await ssh(ctx, "me@host");
			console.log("SOCKET " + socketOf(host.args));
			await host.$\`sleep 30\`;
		},
	},
});
`,
});

afterAll(() => {
	rmSync(project, {
		recursive: true,
		force: true,
	});
});

interface Call {
	options: string[];
	flags: string[];
	target: string;
	command: string;
	stdin: string;
}

function callsIn(log: string): Call[] {
	return readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line) as Call);
}

function socketIn(stdout: string): string {
	return /SOCKET (\S+)/.exec(stdout)?.[1] ?? "";
}

function env(log: string, extra: Record<string, string> = {}): Record<string, string> {
	return {
		DOBUN_SSH: JSON.stringify([
			process.execPath,
			FAKE,
		]),
		FAKE_SSH_LOG: log,
		...extra,
	};
}

describe("dobun/ssh in a task", () => {
	test("runs, uploads over stdin, and closes the shared connection at scope exit", async () => {
		const log = join(project, "ship.jsonl");
		const r = await runCli(
			project,
			[
				"ship",
			],
			env(log),
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("vps | target=deploy@vps.example");
		expect(r.stdout).toContain(`vps | command=cd "$HOME"/app && echo 'it'\\''s' 'a b' c`);
		const calls = callsIn(log);
		expect(calls.map((call) => call.flags.includes("-O"))).toEqual(
			process.platform === "win32"
				? [
						false,
						false,
					]
				: [
						false,
						false,
						true,
					],
		);
		expect(calls[1]?.stdin).toBe("TOKEN=abc\n");
		expect(calls[1]?.command).not.toContain("TOKEN");
		const socket = socketIn(r.stdout);
		if (process.platform === "win32") {
			expect(socket).toBe("none");
			return;
		}
		expect(calls[0]?.options).toContain(`ControlPath=${socket}`);
		expect(existsSync(dirname(socket))).toBe(false);
	});

	test.skipIf(process.platform === "win32")(
		"a task timeout stops the remote command and still closes the session",
		async () => {
			const log = join(project, "hang.jsonl");
			const started = Date.now();
			const r = await runCli(
				project,
				[
					"hang",
				],
				env(log, {
					FAKE_SSH_SLEEP: "30000",
				}),
			);
			expect(r.exitCode).not.toBe(0);
			expect(Date.now() - started).toBeLessThan(15_000);
			const calls = callsIn(log);
			expect(calls.at(-1)?.flags).toContain("-O");
			expect(existsSync(dirname(socketIn(r.stdout)))).toBe(false);
		},
		20_000,
	);
});
