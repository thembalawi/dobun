import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI, copyFixture } from "./helpers";

const FIXTURE = copyFixture("basic");

/**
 * Shells invoke `dobun __complete ...` with no other argv — the endpoint is
 * matched at argv[0], so this helper deliberately skips runCli's
 * `--color=never` prefix.
 */
async function complete(args: string[]): Promise<string[]> {
	const proc = Bun.spawn(
		[
			process.execPath,
			CLI,
			"__complete",
			...args,
		],
		{
			cwd: FIXTURE,
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				NO_COLOR: "1",
			},
		},
	);
	const [stdout, , exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(), // drain — an undrained pipe can deadlock
		proc.exited,
	]);
	expect(exitCode).toBe(0); // completions must never fail loudly
	return stdout
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => line.split("\t")[0] as string);
}

describe("__complete endpoint", () => {
	test("first word: tasks and subcommands, hidden entries excluded", async () => {
		const values = await complete([
			"--",
		]);
		expect(values).toContain("build");
		expect(values).toContain("docker:up");
		expect(values).toContain("explain");
		expect(values).toContain("graph");
		expect(values).not.toContain("__worker");
		expect(values).not.toContain("__complete");
	});

	test("shells after `completion` — POSIX form (trailing empty word)", async () => {
		const values = await complete([
			"--",
			"completion",
			"",
		]);
		expect(values).toEqual([
			"bash",
			"zsh",
			"fish",
			"powershell",
		]);
	});

	test("shells after `completion` — PowerShell form (--empty flag)", async () => {
		// Windows PowerShell drops empty-string args to native commands, so its
		// completer signals a fresh cursor word with --empty instead.
		const values = await complete([
			"--empty",
			"--",
			"completion",
		]);
		expect(values).toEqual([
			"bash",
			"zsh",
			"fish",
			"powershell",
		]);
	});

	test("without the fresh-word signal, `completion` is treated as a partial", async () => {
		// This is the pre-fix Windows PowerShell symptom pinned as intended
		// behavior: the word is still being typed, so it completes to itself.
		const values = await complete([
			"--",
			"completion",
		]);
		expect(values).toEqual([
			"completion",
		]);
	});

	test("partial shell name filters", async () => {
		const values = await complete([
			"--",
			"completion",
			"z",
		]);
		expect(values).toEqual([
			"zsh",
		]);
	});

	test("task names after a subcommand (--empty form)", async () => {
		const values = await complete([
			"--empty",
			"--",
			"explain",
		]);
		expect(values).toContain("build");
		expect(values).toContain("greet");
	});

	test("per-task flags after a task name", async () => {
		const values = await complete([
			"--",
			"greet",
			"--n",
		]);
		expect(values).toContain("--name");
	});
});

/**
 * Runs the real `dobun completion zsh` functions under zsh with the
 * completion-system builtins stubbed: `_describe` prints the candidate array
 * it was handed, so we see exactly what the menu would offer.
 */
const ZSH_HARNESS = `
dobun() { "$DOBUN_BUN" "$DOBUN_CLI" "$@"; }
compdef() { :; }
_default() { print -r -- "<default>"; }
_describe() { [[ $1 == -t ]] && shift 2; print -rl -- "\${(@P)2}"; }
eval "$(dobun completion zsh)"
words=("\${(@)argv[2,-1]}")
CURRENT=\${#words}
"$1"
`;

async function zshComplete(fn: string, words: string[]): Promise<string[]> {
	const proc = Bun.spawn(
		[
			"zsh",
			"-fc",
			ZSH_HARNESS,
			"zsh",
			fn,
			...words,
		],
		{
			cwd: FIXTURE,
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				NO_COLOR: "1",
				DOBUN_BUN: process.execPath,
				DOBUN_CLI: CLI,
			},
		},
	);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	expect(stderr).toBe(""); // e.g. `_dobun:2: unrecognized modifier 'C'`
	expect(exitCode).toBe(0);
	return stdout.split("\n").filter((line) => line !== "");
}

describe.skipIf(Bun.which("zsh") === null)("zsh completion script", () => {
	test("first word: tasks with descriptions, colons escaped for _describe", async () => {
		const offered = await zshComplete("_dobun", [
			"dobun",
			"",
		]);
		expect(offered).toContain("build:Build all packages");
		expect(offered).toContain("docker\\:up:Start local containers");
	});

	test("per-task flags after a task name", async () => {
		const offered = await zshComplete("_dobun", [
			"dobun",
			"greet",
			"--n",
		]);
		expect(offered.some((line) => line.startsWith("--name:"))).toBe(true);
	});

	test("`bunx dobun` completes like `dobun`", async () => {
		const offered = await zshComplete("_dobun_bunx", [
			"bunx",
			"dobun",
			"",
		]);
		expect(offered).toContain("build:Build all packages");
	});

	test("other `bunx` packages fall back to default completion", async () => {
		const offered = await zshComplete("_dobun_bunx", [
			"bunx",
			"",
		]);
		expect(offered).toEqual([
			"<default>",
		]);
	});
});

/**
 * Runs the real `dobun completion bash` functions under bash: COMP_WORDS and
 * COMP_CWORD are set as bash would, `complete` is stubbed, COMPREPLY printed.
 */
const BASH_HARNESS = `
dobun() { "$DOBUN_BUN" "$DOBUN_CLI" "$@"; }
complete() { :; }
eval "$(dobun completion bash)"
fn=$1
shift
COMP_WORDS=("$@")
COMP_CWORD=$(( \${#COMP_WORDS[@]} - 1 ))
COMPREPLY=()
"$fn"
printf '%s\n' "\${COMPREPLY[@]}"
`;

async function bashComplete(fn: string, words: string[]): Promise<string[]> {
	const proc = Bun.spawn(
		[
			"bash",
			"--norc",
			"--noprofile",
			"-c",
			BASH_HARNESS,
			"bash",
			fn,
			...words,
		],
		{
			cwd: FIXTURE,
			stdout: "pipe",
			stderr: "pipe",
			env: {
				...process.env,
				NO_COLOR: "1",
				DOBUN_BUN: process.execPath,
				DOBUN_CLI: CLI,
			},
		},
	);
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	expect(stderr).toBe("");
	expect(exitCode).toBe(0);
	return stdout.split("\n").filter((line) => line !== "");
}

describe.skipIf(Bun.which("bash") === null)("bash completion script", () => {
	test("first word: task names", async () => {
		const offered = await bashComplete("_dobun", [
			"dobun",
			"gr",
		]);
		expect(offered).toEqual([
			"greet",
			"graph",
		]);
	});

	test("`bunx dobun` completes like `dobun`", async () => {
		const offered = await bashComplete("_dobun_bunx", [
			"bunx",
			"dobun",
			"gr",
		]);
		expect(offered).toEqual([
			"greet",
			"graph",
		]);
	});

	test("other `bunx` packages are left alone", async () => {
		const offered = await bashComplete("_dobun_bunx", [
			"bunx",
			"vite",
			"",
		]);
		expect(offered).toEqual([]);
	});
});

describe("__complete: dobun usage", () => {
	test("a task name, the command's own flags, --since spans", async () => {
		expect(
			await complete([
				"--",
				"",
			]),
		).toContain("usage");
		expect(
			await complete([
				"--",
				"usage",
				"",
			]),
		).toContain("build");
		const flags = await complete([
			"--",
			"usage",
			"--",
		]);
		// The command's own flags first, then the global ones; no shell-history flag.
		expect(flags.slice(0, 2)).toEqual([
			"--all",
			"--since",
		]);
		expect(flags).toContain("--json");
		expect(flags.some((flag) => flag.includes("history"))).toBe(false);
		expect(
			await complete([
				"--",
				"usage",
				"--since",
				"",
			]),
		).toEqual([
			"7d",
			"30d",
			"90d",
		]);
		expect(
			await complete([
				"--",
				"usage",
				"build",
				"",
			]),
		).toEqual([]);
	});
});

describe("__complete: values and flags from the registry", () => {
	test("after a task name: its own flags and the runner flags that may follow it", async () => {
		const values = await complete([
			"--",
			"greet",
			"--",
		]);
		expect(values).toContain("--name");
		expect(values).toContain("--mode");
		expect(values).toContain("--yes");
		expect(values).toContain("--help");
		// Only flags before the task name are global; --watch after it would belong to the task.
		expect(values).not.toContain("--watch");
		// --from/--until need steps, and greet has none.
		expect(values).not.toContain("--from");
	});

	test("`--flag=` completes in the same form", async () => {
		expect(
			await complete([
				"--",
				"--output-logs=e",
			]),
		).toEqual([
			"--output-logs=errors-only",
		]);
		expect(
			await complete([
				"--",
				"--dry=",
			]),
		).toEqual([
			"--dry=json",
		]);
	});

	test("an optional-value flag never takes the next word, so tasks follow it", async () => {
		const values = await complete([
			"--",
			"--affected",
			"",
		]);
		expect(values).toContain("build");
	});

	test("a command with actions offers them: skill", async () => {
		expect(
			await complete([
				"--",
				"skill",
				"",
			]),
		).toEqual([
			"install",
			"path",
		]);
	});
});

/**
 * Which dobun the scripts call: the one on PATH, else the nearest
 * node_modules/.bin/dobun, else none. Never bunx (it would download on Tab).
 * PATH is cut to a fake bunx that leaves a marker, plus the system dirs.
 */
const SYSTEM_PATH = "/usr/bin:/bin";
const noGlobalDobun =
	Bun.which("dobun", {
		PATH: SYSTEM_PATH,
	}) === null;

function sandbox(withLocalBin: boolean): {
	cwd: string;
	path: string;
	marker: string;
} {
	const project = copyFixture("basic");
	const cwd = join(project, "nested", "deeper");
	mkdirSync(cwd, {
		recursive: true,
	});
	const fake = mkdtempSync(join(tmpdir(), "dobun-fakebin-"));
	const marker = join(fake, "bunx-called");
	writeFileSync(join(fake, "bunx"), `#!/bin/sh\ntouch "${marker}"\n`);
	chmodSync(join(fake, "bunx"), 0o755);
	if (withLocalBin) {
		const bin = join(project, "node_modules", ".bin");
		mkdirSync(bin, {
			recursive: true,
		});
		writeFileSync(join(bin, "dobun"), `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`);
		chmodSync(join(bin, "dobun"), 0o755);
	}
	return {
		cwd,
		path: `${fake}:${SYSTEM_PATH}`,
		marker,
	};
}

async function shellOutput(argv: string[], cwd: string, path: string): Promise<string[]> {
	const proc = Bun.spawn(argv, {
		cwd,
		stdout: "pipe",
		stderr: "pipe",
		env: {
			HOME: cwd,
			PATH: path,
			NO_COLOR: "1",
			DOBUN_SCRIPT: await scriptFor(argv[0] as string),
		},
	});
	const [stdout, stderr, exitCode] = await Promise.all([
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
		proc.exited,
	]);
	expect(stderr).toBe("");
	expect(exitCode).toBe(0);
	return stdout.split("\n").filter((line) => line !== "");
}

const scripts = new Map<string, string>();
async function scriptFor(shell: string): Promise<string> {
	const name = shell.includes("zsh") ? "zsh" : "bash";
	const cached = scripts.get(name);
	if (cached !== undefined) {
		return cached;
	}
	const proc = Bun.spawn(
		[
			process.execPath,
			CLI,
			"completion",
			name,
		],
		{
			stdout: "pipe",
			stderr: "ignore",
		},
	);
	const text = await new Response(proc.stdout).text();
	await proc.exited;
	scripts.set(name, text);
	return text;
}

const BASH_RESOLVE = `
complete() { :; }
eval "$DOBUN_SCRIPT"
COMP_WORDS=(dobun gr)
COMP_CWORD=1
COMPREPLY=()
_dobun
printf '%s\\n' "\${COMPREPLY[@]}"
`;

const ZSH_RESOLVE = `
compdef() { :; }
_describe() { [[ $1 == -t ]] && shift 2; print -rl -- "\${(@P)2}"; }
eval "$DOBUN_SCRIPT"
words=(dobun gr)
CURRENT=2
_dobun
true
`;

describe.skipIf(!noGlobalDobun || process.platform === "win32")("completion scripts never call bunx", () => {
	for (const [shell, argv] of [
		[
			"bash",
			[
				"bash",
				"--norc",
				"--noprofile",
				"-c",
				BASH_RESOLVE,
			],
		],
		[
			"zsh",
			[
				"zsh",
				"-fc",
				ZSH_RESOLVE,
			],
		],
	] as const) {
		describe.skipIf(Bun.which(shell) === null)(shell, () => {
			test("without a global dobun, the nearest node_modules/.bin/dobun answers", async () => {
				const box = sandbox(true);
				const offered = await shellOutput(
					[
						Bun.which(shell) as string,
						...argv.slice(1),
					],
					box.cwd,
					box.path,
				);
				expect(offered.map((line) => line.split(":")[0])).toEqual([
					"greet",
					"graph",
				]);
				expect(existsSync(box.marker)).toBe(false);
			});

			test("with neither, nothing is offered and bunx is not run", async () => {
				const box = sandbox(false);
				const offered = await shellOutput(
					[
						Bun.which(shell) as string,
						...argv.slice(1),
					],
					box.cwd,
					box.path,
				);
				expect(offered).toEqual([]);
				expect(existsSync(box.marker)).toBe(false);
			});
		});
	}
});
