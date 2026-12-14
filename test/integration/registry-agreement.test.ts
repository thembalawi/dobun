/**
 * The registry is the only declaration of commands, flags and environment
 * variables. Help, completion and dist/reference.json must name exactly what
 * it declares: nothing it lacks, and nothing of it left out.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { SHELLS } from "~/cli/completion";
import { reference, renderCommandHelp, renderHelp } from "~/cli/help";
import { COMMANDS, type CommandSpec, ENV_VARS, type EnvVarSpec, FLAGS, type FlagSpec, flagsFor } from "~/cli/registry";
import { BIN, ENV_PREFIX } from "~/core/identity";
import { CLI, cliEnv, copyFixture, runCli } from "./helpers";

const flags = FLAGS as readonly FlagSpec[];
const visible = (COMMANDS as readonly CommandSpec[]).filter((command) => command.hidden !== true);
const words = visible.filter((command) => command.word);
const hidden = (COMMANDS as readonly CommandSpec[]).filter((command) => command.hidden === true);
const publicEnv = (ENV_VARS as readonly EnvVarSpec[]).filter(
	(variable) => variable.kind === "read" || variable.kind === "set",
);

const sorted = (values: Iterable<string>): string[] =>
	[
		...new Set(values),
	].sort();

/** Every `--long` flag a text names (`--mode`, `--dry=json` -> `dry`), without the bare `--` separator. */
function longFlags(text: string): string[] {
	return [
		...text.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g),
	].map((match) => match[1] as string);
}

/** Every `-x` short alias a text names. */
function shortFlags(text: string): string[] {
	return [
		...text.matchAll(/(?<![\w-])-([A-Za-z])(?![\w-])/g),
	].map((match) => match[1] as string);
}

/** The words after `dun` on usage lines: `  dun bg start <task...>` -> ["bg", "start"]. */
function usageLines(text: string): string[][] {
	return text
		.split("\n")
		.filter((line) => line.startsWith(`  ${BIN} `))
		.map((line) => line.trim().split(/\s+/).slice(1));
}

const globalHelp = renderHelp();
const commandHelps = new Map(
	words.map((command) => [
		command.name,
		renderCommandHelp(command.name),
	]),
);
const allHelp = [
	globalHelp,
	...commandHelps.values(),
].join("\n");

describe("help names only what the registry declares", () => {
	test("every flag, short alias, command word and env variable in help exists", () => {
		const names = new Set(flags.map((flag) => flag.name));
		for (const name of longFlags(allHelp)) {
			expect(names.has(name), `--${name}`).toBe(true);
		}
		const shorts = new Set(
			flags.flatMap((flag) =>
				flag.short === undefined
					? []
					: [
							flag.short,
						],
			),
		);
		for (const short of shortFlags(allHelp)) {
			expect(shorts.has(short), `-${short}`).toBe(true);
		}
		const commandWords = new Set(words.map((command) => command.name));
		for (const line of usageLines(allHelp)) {
			const first = line[0] as string;
			if (!first.startsWith("<") && !first.startsWith("[")) {
				expect(commandWords.has(first), first).toBe(true);
			}
		}
		const envNames = new Set(publicEnv.map((variable) => variable.name));
		for (const match of allHelp.matchAll(new RegExp(`\\b${ENV_PREFIX}[A-Z_]+`, "g"))) {
			expect(envNames.has(match[0]), match[0]).toBe(true);
		}
	});

	test("every flag on a usage line is one that command accepts", () => {
		for (const line of usageLines(allHelp)) {
			const command = words.find((c) => c.name === line[0])?.name ?? "task";
			const accepted = new Set(flagsFor(command).map((flag) => flag.name));
			for (const name of longFlags(line.join(" "))) {
				expect(accepted.has(name), `${line.join(" ")}: --${name}`).toBe(true);
			}
		}
	});

	test("a command's help names only flags that command accepts", () => {
		for (const [name, text] of commandHelps) {
			const accepted = new Set(flagsFor(name).map((flag) => flag.name));
			for (const flag of longFlags(text)) {
				expect(accepted.has(flag), `${name} --help: --${flag}`).toBe(true);
			}
		}
	});

	test("hidden commands stay out of help", () => {
		for (const command of hidden) {
			expect(allHelp).not.toContain(command.name);
		}
	});
});

describe("help names everything the registry declares", () => {
	test("every visible command, every action, every flag with its alias, every public env variable", () => {
		const lines = usageLines(allHelp).map((line) => line.join(" "));
		for (const command of visible) {
			if (command.word) {
				expect(
					lines.some((line) => line.startsWith(command.name)),
					command.name,
				).toBe(true);
			}
			for (const action of command.actions) {
				expect(
					lines.some((line) => line.startsWith(`${command.name} ${action.name}`)),
					`${command.name} ${action.name}`,
				).toBe(true);
			}
		}
		for (const flag of flags) {
			const label = `${flag.short === undefined ? "" : `-${flag.short}, `}--${flag.name}`;
			expect(allHelp, label).toContain(label);
		}
		for (const flag of flags.filter((f) => f.scope === "global")) {
			expect(globalHelp, flag.name).toContain(`--${flag.name}`);
		}
		for (const command of words) {
			for (const flag of flagsFor(command.name).filter((f) => f.scope !== "global")) {
				expect(commandHelps.get(command.name), `${command.name} --${flag.name}`).toContain(`--${flag.name}`);
			}
		}
		for (const variable of publicEnv) {
			expect(globalHelp, variable.name).toContain(variable.name);
		}
	});
});

describe("dist/reference.json carries the registry", () => {
	test("the same commands, actions, flags and env variables as help", () => {
		const ref = reference();
		expect(ref.name).toBe(BIN);
		expect(ref.commands.map((command) => command.name)).toEqual(visible.map((command) => command.name));
		for (const command of ref.commands) {
			const spec = visible.find((c) => c.name === command.name) as CommandSpec;
			expect(command.actions.map((action) => action.name)).toEqual(spec.actions.map((action) => action.name));
			expect(sorted(command.flags)).toEqual(
				sorted(
					flagsFor(command.name)
						.filter((f) => f.scope !== "global")
						.map((f) => f.name),
				),
			);
		}
		expect(ref.flags.map((flag) => flag.name)).toEqual(flags.map((flag) => flag.name));
		for (const flag of ref.flags) {
			expect(allHelp).toContain(flag.label);
		}
		expect(ref.env.map((variable) => variable.name)).toEqual(publicEnv.map((variable) => variable.name));
	});

	test("scripts/reference.ts writes it", async () => {
		const { mkdtempSync, readFileSync } = await import("node:fs");
		const { tmpdir } = await import("node:os");
		const { join } = await import("node:path");
		const out = join(mkdtempSync(join(tmpdir(), "dun-reference-")), "reference.json");
		const proc = Bun.spawn(
			[
				process.execPath,
				join(import.meta.dir, "..", "..", "scripts", "reference.ts"),
				out,
			],
			{
				stdout: "pipe",
				stderr: "pipe",
			},
		);
		const [, stderr, exitCode] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		expect(stderr).toBe("");
		expect(exitCode).toBe(0);
		expect(JSON.parse(readFileSync(out, "utf8"))).toEqual(JSON.parse(JSON.stringify(reference())));
	});
});

describe("completion names exactly what the registry declares", () => {
	let dir = "";
	let tasks: string[] = [];

	beforeAll(async () => {
		dir = copyFixture("release");
		const listed = await runCli(dir, [
			"ls",
			"--json",
		]);
		tasks = (
			JSON.parse(listed.stdout) as {
				tasks: {
					name: string;
				}[];
			}
		).tasks.map((task) => task.name);
	});

	async function complete(...args: string[]): Promise<string[]> {
		const proc = Bun.spawn(
			[
				process.execPath,
				CLI,
				"__complete",
				"--",
				...args,
			],
			{
				cwd: dir,
				stdout: "pipe",
				stderr: "pipe",
				env: cliEnv(),
			},
		);
		const [stdout] = await Promise.all([
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
			proc.exited,
		]);
		return stdout
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => line.split("\t")[0] as string);
	}

	test("the first word: tasks, namespaces and every visible command word, nothing else", async () => {
		const offered = await complete("");
		const namespaces = new Set(
			tasks.filter((name) => name.includes(":") && !name.includes("#")).map((name) => name.split(":")[0] as string),
		);
		const commandsOffered = offered.filter((value) => !tasks.includes(value) && !namespaces.has(value));
		expect(sorted(commandsOffered)).toEqual(sorted(words.map((command) => command.name)));
	});

	test("flags: the global ones before a command, each command's own plus the global ones after it", async () => {
		expect(sorted(await complete("-"))).toEqual(
			sorted(flags.filter((flag) => flag.scope === "global").map((flag) => `--${flag.name}`)),
		);
		const results = await Promise.all(words.map((command) => complete(command.name, "-")));
		words.forEach((command, i) => {
			expect(sorted(results[i] as string[]), command.name).toEqual(
				sorted(flagsFor(command.name).map((flag) => `--${flag.name}`)),
			);
		});
	});

	test("actions of every command that has them", async () => {
		for (const command of words.filter((c) => c.actions.length > 0)) {
			const offered = await complete(command.name, "");
			// `ci` also takes task names there; the others offer their actions alone.
			const actions = command.args.length === 0 ? offered : offered.filter((value) => !tasks.includes(value));
			expect(actions, command.name).toEqual(command.actions.map((action) => action.name));
		}
	});

	test("declared values: choices, suggestions and shells", async () => {
		for (const flag of flags.filter((f) => f.choices !== undefined || f.suggest !== undefined)) {
			const values = (flag.choices ?? flag.suggest) as readonly string[];
			const command =
				flag.scope === "global"
					? []
					: [
							flag.scope[0] as string,
						];
			if (flag.value === "required") {
				expect(await complete(...command, `--${flag.name}`, ""), flag.name).toEqual([
					...values,
				]);
			}
			expect(await complete(...command, `--${flag.name}=`), flag.name).toEqual(
				values.map((value) => `--${flag.name}=${value}`),
			);
		}
		expect(await complete("completion", "")).toEqual([
			...SHELLS,
		]);
	});

	test("hidden commands are never offered", async () => {
		const offered = await complete("_");
		for (const command of hidden) {
			expect(offered).not.toContain(command.name);
		}
	});
});
