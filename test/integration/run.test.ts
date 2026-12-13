import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { copyFixture, runCli, runWithInput, tempProject } from "./helpers";

const BASIC = copyFixture("basic");
const ENV = copyFixture("env-cascade");

describe("dobun run", () => {
	test("runs a task and reports success", async () => {
		const { exitCode, stdout, stderr } = await runCli(BASIC, [
			"build",
		]);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("built");
		expect(stderr).toContain("✓ build");
	});

	test("runs dependencies first", async () => {
		const { exitCode, stderr } = await runCli(BASIC, [
			"db:reset",
		]);
		expect(exitCode).toBe(0);
		const upIdx = stderr.indexOf("✓ docker:up");
		const resetIdx = stderr.indexOf("✓ db:reset");
		expect(upIdx).toBeGreaterThanOrEqual(0);
		expect(resetIdx).toBeGreaterThan(upIdx);
	});

	test("unknown task exits 2 with did-you-mean", async () => {
		const { exitCode, stderr } = await runCli(BASIC, [
			"biuld",
		]);
		expect(exitCode).toBe(2);
		expect(stderr).toContain('Did you mean "build"?');
	});

	test("typed args flow into the task", async () => {
		const { exitCode, stdout } = await runCli(BASIC, [
			"greet",
			"--name",
			"world",
		]);
		expect(exitCode).toBe(0);
		expect(stdout.trim()).toBe("hello world");
	});

	test("arg defaults apply", async () => {
		const { stdout } = await runCli(BASIC, [
			"greet",
		]);
		expect(stdout.trim()).toBe("hello world");
	});

	test("unknown task flag exits 2 with a hint", async () => {
		const { exitCode, stderr } = await runCli(BASIC, [
			"greet",
			"--nmae",
			"x",
		]);
		expect(exitCode).toBe(2);
		expect(stderr).toContain('Did you mean "--name"?');
	});

	test("per-task --help renders flags", async () => {
		const { exitCode, stdout } = await runCli(BASIC, [
			"greet",
			"--help",
		]);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("--name");
		expect(stdout).toContain("Who to greet");
	});

	test("--dry prints the plan without running", async () => {
		const { exitCode, stdout } = await runCli(BASIC, [
			"--dry",
			"db:reset",
		]);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("docker:up");
		expect(stdout).not.toContain("db reset");
	});

	test("--dry=json is machine readable", async () => {
		const { stdout } = await runCli(BASIC, [
			"--dry=json",
			"db:reset",
		]);
		const plan = JSON.parse(stdout).plan;
		expect(plan.map((p: { name: string }) => p.name)).toEqual([
			"docker:up",
			"db:reset",
		]);
		expect(plan[1].requested).toBe(true);
		expect(plan[0].requested).toBe(false);
	});
});

describe("env cascade + validation", () => {
	test("cascade precedence in development", async () => {
		const { exitCode, stdout } = await runCli(
			ENV,
			[
				"env:dump",
			],
			{
				NODE_ENV: "development",
			},
		);
		expect(exitCode).toBe(0);
		const env = JSON.parse(stdout);
		expect(env.APP_NAME).toBe("dobun-fixture");
		expect(env.DATABASE_URL).toBe("postgres://localhost/local-override"); // .env.local wins
		expect(env.LOCAL_ONLY).toBe("yes");
		expect(env.COMPOSED).toBe("dobun-fixture-suffix"); // ${APP_NAME} expanded
		expect(env.LITERAL).toBe("dobun-fixture stays literal"); // Bun expands even in single quotes
	});

	test(".env.local beats .env.{NODE_ENV}", async () => {
		const { stdout } = await runCli(
			ENV,
			[
				"env:dump",
			],
			{
				NODE_ENV: "production",
			},
		);
		const env = JSON.parse(stdout);
		expect(env.SHARED).toBe("from-production");
		expect(env.DATABASE_URL).toBe("postgres://localhost/local-override");
	});

	test("process env beats every file", async () => {
		const { stdout } = await runCli(
			ENV,
			[
				"env:dump",
			],
			{
				NODE_ENV: "development",
				DATABASE_URL: "postgres://from-process/db",
			},
		);
		expect(JSON.parse(stdout).DATABASE_URL).toBe("postgres://from-process/db");
	});

	test("schema coercion produces typed values", async () => {
		const { exitCode, stdout } = await runCli(ENV, [
			"env:typed",
		]);
		expect(exitCode).toBe(0);
		const out = JSON.parse(stdout);
		expect(out.port).toBe(3000);
		expect(out.portType).toBe("number");
	});

	test("missing required env exits 3 before any side effect", async () => {
		const marker = join(ENV, "should-not-exist.txt");
		const { exitCode, stderr } = await runCli(ENV, [
			"side-effect",
		]);
		expect(exitCode).toBe(3);
		expect(stderr).toContain("Environment validation failed");
		expect(stderr).toContain("NEVER_SET_VAR_XYZ");
		expect(existsSync(marker)).toBe(false);
	});

	test("--print-env shows provenance and validates", async () => {
		const { exitCode, stdout } = await runCli(
			ENV,
			[
				"--print-env",
				"env:typed",
			],
			{
				NODE_ENV: "development",
			},
		);
		expect(exitCode).toBe(0);
		expect(stdout).toContain(".env.local");
		expect(stdout).toContain("overrides .env");
		expect(stdout).toContain("✓ schema valid");
	});

	test("--print-env --json reports failures with exit 3", async () => {
		const { exitCode, stdout } = await runCli(
			ENV,
			[
				"--print-env",
				"env:strict",
				"--json",
			],
			{
				NODE_ENV: "development",
			},
		);
		expect(exitCode).toBe(3);
		const parsed = JSON.parse(stdout);
		expect(parsed.validation.ok).toBe(false);
		expect(parsed.env.DATABASE_URL.source).toBe(".env.local");
		expect(parsed.env.DATABASE_URL.overrides).toEqual([
			".env",
		]);
	});
});

describe("passthrough routing (M4)", () => {
	test("rest goes only to the requested task, never deps", async () => {
		const { exitCode, stdout } = await runCli(BASIC, [
			"rest:echo",
			"--",
			"--raw",
			"-x",
			"pos",
		]);
		expect(exitCode).toBe(0);
		expect(stdout).toContain('echo-rest:["--raw","-x","pos"]');
		expect(stdout).toContain("dep-rest:[]");
	});

	test("boolean short flag with value-less syntax", async () => {
		const { exitCode, stdout } = await runCli(BASIC, [
			"greet",
			"-h",
		]);
		expect(exitCode).toBe(0);
		expect(stdout).toContain("Usage: dobun greet");
	});
});

const made: string[] = [];
afterAll(() => {
	for (const dir of made) {
		rmSync(dir, {
			recursive: true,
			force: true,
		});
	}
});

function project(files: Record<string, string>): string {
	const dir = tempProject("run", files);
	made.push(dir);
	return dir;
}

/** A do.ts body, wrapped in defineTasks with optional options. */
function doTs(tasks: string, options = ""): string {
	return `import { defineTasks } from "{{dobun}}";\nexport default defineTasks({\n${tasks}\n}${options === "" ? "" : `, ${options}`});\n`;
}

/** At a terminal (DOBUN_ASSUME_TTY=1 stands in for one) a lone task runs in the foreground profile. */
const AT_TERMINAL = {
	DOBUN_ASSUME_TTY: "1",
};

describe("stdio profiles", () => {
	const dir = project({
		"do.ts": doTs(`
	read: { run: async () => { const text = await Bun.stdin.text(); console.log(\`GOT:\${text.trim()}\`); } },
	other: "echo other",`),
	});

	test("foreground: the task reads the terminal's stdin, output is not prefixed", async () => {
		const r = await runWithInput(
			dir,
			[
				"read",
			],
			"typed answer\n",
			AT_TERMINAL,
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("GOT:typed answer");
	});

	test("--isolate forces the piped profile: stdin is ignored", async () => {
		const r = await runWithInput(
			dir,
			[
				"--isolate",
				"read",
			],
			"typed answer\n",
			AT_TERMINAL,
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("GOT:");
		expect(r.stdout).not.toContain("typed answer");
	});

	test("without a terminal the run is piped; one task streams without a prefix, two are prefixed", async () => {
		const one = await runCli(dir, [
			"other",
		]);
		expect(one.stdout).toBe("other\n");
		const two = await runWithInput(
			dir,
			[
				"read",
				"other",
			],
			"ignored\n",
		);
		expect(two.stdout).toMatch(/^other +\| other$/m);
		expect(two.stdout).toMatch(/^read +\| GOT:$/m);
	});
});

describe("secret masking", () => {
	const dir = project({
		".env":
			"API_TOKEN=supersecretvalue123\nPLAIN=visiblevalue123\nDATABASE_URL=postgres://app:dbpassword99@localhost/app\n",
		"do.ts": doTs(`
	show: "echo token=$API_TOKEN plain=$PLAIN url=$DATABASE_URL",
	fn: { run: ({ log }) => { log.info(process.env.API_TOKEN); } },`),
	});

	/** The suite itself may run under GitHub Actions, which adds `::add-mask::` lines (tested on their own below). */
	const OUTSIDE_ACTIONS = {
		GITHUB_ACTIONS: "",
	};

	test("piped output masks env-file secrets and URL passwords", async () => {
		const r = await runCli(
			dir,
			[
				"show",
			],
			OUTSIDE_ACTIONS,
		);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("token=*** plain=visiblevalue123 url=postgres://app:***@localhost/app");
		expect(r.stdout).not.toContain("supersecretvalue123");
		expect(r.stdout).not.toContain("dbpassword99");
	});

	test("under GitHub Actions each secret is announced with ::add-mask:: before any output", async () => {
		const r = await runCli(
			dir,
			[
				"show",
			],
			{
				GITHUB_ACTIONS: "true",
			},
		);
		expect(r.exitCode).toBe(0);
		const lines = r.stdout.split("\n");
		expect(lines.slice(0, 2).sort()).toEqual([
			"::add-mask::dbpassword99",
			"::add-mask::supersecretvalue123",
		]);
		expect(lines.slice(2).join("\n")).not.toContain("supersecretvalue123");
		const json = await runCli(
			dir,
			[
				"--json",
				"show",
			],
			{
				GITHUB_ACTIONS: "true",
			},
		);
		// stdout stays one JSON document; the mask commands go to stderr.
		expect(() => JSON.parse(json.stdout)).not.toThrow();
		expect(json.stderr).toContain("::add-mask::supersecretvalue123");
	});

	test("a function task's logger is masked too", async () => {
		const r = await runCli(
			dir,
			[
				"fn",
			],
			OUTSIDE_ACTIONS,
		);
		expect(r.exitCode).toBe(0);
		expect(r.stderr).toContain("[fn] ***");
		expect(r.stderr).not.toContain("supersecretvalue123");
	});

	test("DOBUN_NO_MASK=1 turns masking off", async () => {
		const r = await runCli(
			dir,
			[
				"show",
			],
			{
				DOBUN_NO_MASK: "1",
			},
		);
		expect(r.stdout).toContain("token=supersecretvalue123");
	});

	test("the foreground profile masks nothing (inherited stdio)", async () => {
		const r = await runCli(
			dir,
			[
				"show",
			],
			AT_TERMINAL,
		);
		expect(r.stdout).toContain("token=supersecretvalue123");
	});
});

describe("command tasks", () => {
	const dir = project({
		"do.ts": doTs(`
	list: { run: ["echo first", "echo second"] },
	failing: { run: ["echo before", "bun -e \\"process.exit(4)\\"", "echo never"] },
	rest: { run: ["echo dep-side", "echo last"] },
	script: "bun -e \\"console.log(process.argv.slice(1).join(','))\\"",`),
	});

	test("a list runs in order, one child per command", async () => {
		const r = await runCli(dir, [
			"list",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toBe("first\nsecond\n");
	});

	test("the first failing command stops the list and is named", async () => {
		const r = await runCli(dir, [
			"failing",
		]);
		expect(r.exitCode).toBe(1);
		expect(r.stdout).toContain("before");
		expect(r.stdout).not.toContain("never");
		expect(r.stderr).toContain('Task "failing" failed: `bun -e "process.exit(4)"` exited with code 4');
	});

	test("passthrough args go to the last command, escaped", async () => {
		const r = await runCli(dir, [
			"rest",
			"--",
			"a b",
			"$HOME",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toBe("dep-side\nlast a b $HOME\n");
	});
});

describe("per-task modes", () => {
	const dir = project({
		"do.ts": doTs(
			`
	release: { modes: ["prod"], run: "echo released" },
	ship: { deps: ["release"], run: "echo shipped" },
	dev: { modes: ["dev"], run: "echo dev-only" },`,
			`{ modes: ["dev", "prod"] }`,
		),
	});

	test("a task refuses any mode it does not list, before anything runs", async () => {
		const r = await runCli(dir, [
			"release",
		]);
		expect(r.exitCode).toBe(2);
		expect(r.stderr).toContain('"release" runs only in prod mode');
		expect(r.stderr).toContain("--mode prod");
		expect(r.stdout).not.toContain("released");
	});

	test("a dependency's modes refuse the whole plan", async () => {
		const r = await runCli(dir, [
			"ship",
		]);
		expect(r.exitCode).toBe(2);
		expect(r.stdout).not.toContain("shipped");
	});

	test("in a listed mode the task runs", async () => {
		const prod = await runCli(dir, [
			"--mode",
			"prod",
			"ship",
		]);
		expect(prod.exitCode).toBe(0);
		expect(prod.stdout).toContain("released");
		const dev = await runCli(dir, [
			"dev",
		]);
		expect(dev.exitCode).toBe(0);
		expect(dev.stdout).toContain("dev-only");
	});
});

describe("resume hint", () => {
	const dir = project({
		"do.ts": doTs(
			`
	lint: "echo lint",
	test: "bun -e \\"process.exit(1)\\"",
	build: "echo build",
	gate: { steps: ["lint", "test", "build"] },`,
			`{ modes: ["dev", "prod"] }`,
		),
	});

	test("a failed step ends the summary with the exact --from command", async () => {
		const r = await runCli(dir, [
			"--mode",
			"prod",
			"gate",
		]);
		expect(r.exitCode).toBe(1);
		expect(r.stderr).toContain("resume: dobun --mode prod --from test gate");
		expect(r.stdout).not.toContain("build");
	});

	test("--json carries the resume command in the error detail", async () => {
		const r = await runCli(dir, [
			"--json",
			"gate",
		]);
		expect(r.exitCode).toBe(1);
		expect(r.stderr).toContain("resume: dobun --from test gate");
	});

	test("no hint when the first step fails", async () => {
		const r = await runCli(dir, [
			"--from",
			"test",
			"gate",
		]);
		expect(r.exitCode).toBe(1);
		expect(r.stderr).not.toContain("resume:");
	});
});

describe("ctx.exec", () => {
	const dir = project({
		"do.ts": doTs(`
	piped: { run: async ({ exec }) => { const r = await exec(["bun", "-e", "console.log(process.cwd(), process.env.EXEC_VAR)"], { stdout: "pipe" }); console.log(\`CAPTURED:\${r.stdout.trim()}\`); } },
	input: { run: async ({ exec }) => { const r = await exec(["bun", "-e", "console.log((await Bun.stdin.text()).toUpperCase())"], { stdin: "shout", stdout: "pipe" }); console.log(r.stdout.trim()); } },
	failing: { run: async ({ exec }) => { await exec(["bun", "-e", "process.exit(3)"]); } },
	nothrow: { run: async ({ exec }) => { const r = await exec(["bun", "-e", "process.exit(3)"], { nothrow: true }); console.log(\`CODE:\${r.exitCode}\`); } },
	stopped: { timeoutMs: 1500, run: async ({ exec }) => { try { await exec(["bun", "-e", "setInterval(() => {}, 1000)"]); } catch (error) { console.log(\`THREW:\${error.message}\`); } } },`),
		".env": "EXEC_VAR=from-env-file\n",
	});

	test("runs in the task's cwd and env; pipe captures stdout", async () => {
		const r = await runCli(dir, [
			"piped",
		]);
		expect(r.exitCode).toBe(0);
		expect(r.stdout).toContain("CAPTURED:");
		expect(r.stdout).toContain("from-env-file");
	});

	test("a string is written to stdin", async () => {
		const r = await runCli(dir, [
			"input",
		]);
		expect(r.stdout).toContain("SHOUT");
	});

	test("a non-zero exit throws with the program and code; nothrow returns it", async () => {
		const failing = await runCli(dir, [
			"failing",
		]);
		expect(failing.exitCode).toBe(1);
		expect(failing.stderr).toContain("bun exited with code 3");
		const nothrow = await runCli(dir, [
			"nothrow",
		]);
		expect(nothrow.stdout).toContain("CODE:3");
	});

	test("an abort stops the program and the call rejects", async () => {
		const r = await runCli(dir, [
			"stopped",
		]);
		expect(r.exitCode).toBe(1);
		expect(r.stdout).toContain("THREW:bun was stopped");
	}, 20_000);
});
