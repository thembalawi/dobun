/** The command and flag registry: what it declares, and that the parser agrees. */

import { describe, expect, test } from "bun:test";
import { parseCli, SUBCOMMANDS } from "~/cli/parse";
import {
	COMMANDS,
	commandSpec,
	ENV_VARS,
	FLAGS,
	type FlagSpec,
	type FlagsFor,
	type FlagValue,
	flagForToken,
	flagsFor,
} from "~/cli/registry";
import { ENV_PREFIX } from "~/core/identity";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
function assertType<T extends true>(): T | undefined {
	return undefined;
}

const flags = FLAGS as readonly FlagSpec[];

function token(flag: FlagSpec): string {
	return `--${flag.name}`;
}

/** argv that gives `flag` a valid value. */
function withValue(flag: FlagSpec): string[] {
	if (flag.value === "none") {
		return [
			token(flag),
		];
	}
	const sample = flag.choices?.[0] ?? (flag.name === "concurrency" ? "2" : "x");
	return flag.value === "optional"
		? [
				`${token(flag)}=${sample}`,
			]
		: [
				token(flag),
				sample,
			];
}

/** Parse, and report only "this flag is unknown" (other usage errors are not the registry's concern). */
function unknownOption(argv: string[]): string | undefined {
	try {
		parseCli(argv);
		return undefined;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return /Unknown option/i.test(message) ? message : undefined;
	}
}

/** The words a command needs before its flags parse: a task, a verb, prune's mode. */
const LEAD: Record<string, string[]> = {
	affected: [
		"affected",
		"t",
	],
	bg: [
		"bg",
		"logs",
		"t",
	],
	ci: [
		"ci",
	],
	graph: [
		"graph",
	],
	prune: [
		"prune",
		"--docker",
	],
	skill: [
		"skill",
	],
	usage: [
		"usage",
	],
};

describe("registry", () => {
	test("declares every command that exists", () => {
		expect(COMMANDS.map((command) => command.name)).toEqual([
			"task",
			"namespace",
			"ls",
			"run",
			"explain",
			"graph",
			"doctor",
			"usage",
			"bg",
			"ci",
			"affected",
			"hooks",
			"prune",
			"init",
			"skill",
			"completion",
			"__complete",
			"__worker",
		]);
		expect(commandSpec("bg")?.actions.map((action) => action.name)).toEqual([
			"start",
			"ps",
			"logs",
			"stop",
		]);
		expect(commandSpec("hooks")?.actions.map((action) => action.name)).toEqual([
			"install",
			"uninstall",
			"list",
			"run",
		]);
		expect(commandSpec("skill")?.actions.map((action) => action.name)).toEqual([
			"install",
			"path",
		]);
		expect(commandSpec("ci")?.actions.map((action) => action.name)).toEqual([
			"init",
		]);
		expect(COMMANDS.filter((command) => "hidden" in command && command.hidden).map((command) => command.name)).toEqual([
			"__complete",
			"__worker",
		]);
	});

	test("declares every flag that exists, with its short alias and scope", () => {
		expect(
			flags.map((flag) => [
				flag.short === undefined ? `--${flag.name}` : `-${flag.short}, --${flag.name}`,
				flag.value,
				flag.scope === "global" ? "global" : flag.scope.join(" "),
			]),
		).toEqual([
			[
				"-m, --mode",
				"required",
				"global",
			],
			[
				"-y, --yes",
				"none",
				"global",
			],
			[
				"--from",
				"required",
				"global",
			],
			[
				"--until",
				"required",
				"global",
			],
			[
				"-w, --watch",
				"none",
				"global",
			],
			[
				"-j, --concurrency",
				"required",
				"global",
			],
			[
				"--continue",
				"none",
				"global",
			],
			[
				"--log-order",
				"required",
				"global",
			],
			[
				"--output-logs",
				"required",
				"global",
			],
			[
				"--dry",
				"optional",
				"global",
			],
			[
				"--affected",
				"optional",
				"global",
			],
			[
				"--profile",
				"optional",
				"global",
			],
			[
				"-f, --force",
				"none",
				"global",
			],
			[
				"-F, --filter",
				"required",
				"global",
			],
			[
				"--isolate",
				"none",
				"global",
			],
			[
				"--print-env",
				"required",
				"global",
			],
			[
				"--reveal",
				"none",
				"global",
			],
			[
				"-i, --interactive",
				"none",
				"global",
			],
			[
				"--json",
				"none",
				"global",
			],
			[
				"--color",
				"required",
				"global",
			],
			[
				"--no-color",
				"none",
				"global",
			],
			[
				"-h, --help",
				"none",
				"global",
			],
			[
				"-V, --version",
				"none",
				"global",
			],
			[
				"--dot",
				"none",
				"graph",
			],
			[
				"--all",
				"none",
				"ci usage",
			],
			[
				"--base",
				"required",
				"ci affected",
			],
			[
				"--github-output",
				"none",
				"affected",
			],
			[
				"--follow",
				"none",
				"bg",
			],
			[
				"--global",
				"none",
				"skill",
			],
			[
				"--since",
				"required",
				"usage",
			],
			[
				"--docker",
				"none",
				"prune",
			],
			[
				"--out",
				"required",
				"prune",
			],
		]);
		expect(flags.filter((flag) => flag.afterTask === true).map((flag) => flag.name)).toEqual([
			"mode",
			"yes",
			"from",
			"until",
		]);
	});

	test("names and short aliases are unique; choices only on flags that take a value", () => {
		const names = flags.map((flag) => flag.name);
		expect(new Set(names).size).toBe(names.length);
		const shorts = flags.flatMap((flag) =>
			flag.short === undefined
				? []
				: [
						flag.short,
					],
		);
		expect(new Set(shorts).size).toBe(shorts.length);
		for (const flag of flags) {
			if (flag.choices !== undefined) {
				expect(flag.value).not.toBe("none");
			}
			if (flag.scope !== "global") {
				for (const command of flag.scope) {
					expect(commandSpec(command)).toBeDefined();
				}
			}
		}
	});

	test("the command words are exactly the ones the parser knows", () => {
		const words: string[] = COMMANDS.filter((command) => command.word).map((command) => command.name);
		expect(
			[
				...words,
			].sort(),
		).toEqual(
			[
				...SUBCOMMANDS,
			].sort(),
		);
		expect(
			parseCli([
				"__worker",
			]).command.kind,
		).toBe("worker");
	});

	test("the parser accepts every global flag, long and short", () => {
		for (const flag of flags.filter((f) => f.scope === "global")) {
			expect(unknownOption(withValue(flag))).toBeUndefined();
			if (flag.short !== undefined) {
				const argv = withValue(flag);
				argv[0] = `-${flag.short}`;
				expect(unknownOption(argv)).toBeUndefined();
			}
		}
		expect(
			unknownOption([
				"--dry",
			]),
		).toBeUndefined();
		expect(
			unknownOption([
				"--affected",
			]),
		).toBeUndefined();
		expect(
			unknownOption([
				"--profile",
			]),
		).toBeUndefined();
	});

	test("the parser accepts each command flag under its commands and nowhere else", () => {
		for (const flag of flags.filter((f) => f.scope !== "global")) {
			for (const command of flag.scope) {
				const lead = LEAD[command] ?? [
					command,
				];
				expect(
					unknownOption([
						...lead,
						...withValue(flag),
					]),
				).toBeUndefined();
			}
			expect(
				unknownOption([
					"ls",
					...withValue(flag),
				]),
			).toBeDefined();
		}
		expect(
			unknownOption([
				"--nope",
			]),
		).toBeDefined();
	});

	test("usage reads no shell history: --no-history is gone", () => {
		expect(flags.some((flag) => flag.name.includes("history"))).toBe(false);
		expect(commandSpec("usage")?.usage).not.toContain("history");
		expect(
			unknownOption([
				"usage",
				"--no-history",
			]),
		).toBeDefined();
	});

	test("wording: --isolate forces the piped profile; DOBUN_ASSUME_TTY selects the foreground one", () => {
		const isolate = flags.find((flag) => flag.name === "isolate");
		expect(isolate?.description).toContain("piped");
		expect(isolate?.description).not.toContain("in-process");
		const assumeTty = ENV_VARS.find((variable) => variable.name === `${ENV_PREFIX}ASSUME_TTY`);
		expect(assumeTty?.description).toContain("stdin and stdout");
		expect(assumeTty?.description).toContain("foreground");
	});

	test("lookups: flags per command, and a flag by token", () => {
		expect(flagsFor("graph").some((flag) => flag.name === "dot")).toBe(true);
		expect(flagsFor("ls").some((flag) => flag.name === "dot")).toBe(false);
		expect(flagForToken("-m")?.name).toBe("mode");
		expect(flagForToken("--mode=prod")?.name).toBe("mode");
		expect(flagForToken("--since", "usage")?.name).toBe("since");
		expect(flagForToken("--since")).toBeUndefined();
		expect(flagForToken("task")).toBeUndefined();
	});

	test("every env variable carries the one prefix", () => {
		for (const variable of ENV_VARS) {
			expect(variable.name.startsWith(ENV_PREFIX)).toBe(true);
		}
		const names = ENV_VARS.map((variable) => variable.name);
		expect(new Set(names).size).toBe(names.length);
	});

	test("flag value types are derived from the declarations", () => {
		assertType<Equal<FlagValue<"mode">, string>>();
		assertType<Equal<FlagValue<"yes">, boolean>>();
		assertType<Equal<FlagValue<"color">, "auto" | "always" | "never">>();
		assertType<Equal<FlagValue<"dry">, true | "json">>();
		assertType<Equal<FlagValue<"affected">, true | string>>();
		assertType<Equal<FlagValue<"filter">, string[]>>();
		assertType<Equal<keyof FlagsFor<"graph"> & "dot", "dot">>();
		assertType<Equal<keyof FlagsFor<"ls"> & "dot", never>>();
		assertType<Equal<FlagsFor<"usage">["since"], string | undefined>>();
		expect(true).toBe(true);
	});
});
