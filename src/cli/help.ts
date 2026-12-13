/**
 * `dobun --help`, `dobun <command> --help` and the CLI reference
 * (`dist/reference.json`), all rendered from the registry. Nothing here
 * declares a command or flag; a name in help that the registry lacks is a bug
 * (the registry agreement test fails on it).
 */

import {
	type ActionSpec,
	type ArgSpec,
	COMMANDS,
	type CommandGroup,
	type CommandSpec,
	commandSpec,
	ENV_VARS,
	type EnvVarSpec,
	FLAGS,
	type FlagSpec,
	type ValueKind,
	type ValueSource,
} from "~/cli/registry";
import { BIN, PKG_NAME } from "~/core/identity";
import pkg from "../../package.json";

const GROUPS: readonly (readonly [
	Exclude<CommandGroup, "internal">,
	string,
])[] = [
	[
		"tasks",
		"Tasks",
	],
	[
		"background",
		"Background runs",
	],
	[
		"ci",
		"CI / CD",
	],
	[
		"more",
		"More",
	],
];

/** Environment variables a user may set or read: help and the reference leave internal and test seams out. */
const PUBLIC_ENV: readonly EnvVarSpec["kind"][] = [
	"read",
	"set",
];

function visibleCommands(): CommandSpec[] {
	return (COMMANDS as readonly CommandSpec[]).filter((command) => command.hidden !== true);
}

function publicEnv(): EnvVarSpec[] {
	return (ENV_VARS as readonly EnvVarSpec[]).filter((variable) => PUBLIC_ENV.includes(variable.kind));
}

/** The flags a command declares itself (global flags excluded). */
export function ownFlags(command: string): FlagSpec[] {
	return (FLAGS as readonly FlagSpec[]).filter((flag) => flag.scope !== "global" && flag.scope.includes(command));
}

function globalFlags(): FlagSpec[] {
	return (FLAGS as readonly FlagSpec[]).filter((flag) => flag.scope === "global");
}

/** `<task...>`, `[run...]`, `<hook>`. */
export function argUsage(arg: ArgSpec): string {
	const name = `${arg.name}${arg.variadic ? "..." : ""}`;
	return arg.required ? `<${name}>` : `[${name}]`;
}

function argsUsage(args: readonly ArgSpec[]): string {
	return args.map((arg) => ` ${argUsage(arg)}`).join("");
}

/** The value part of a flag: ` <name>`, ` <a|b|c>`, `[=json]`, `[=<rev>]`. */
function valueUsage(flag: FlagSpec): string {
	const kind: ValueKind = flag.value;
	if (kind === "none") {
		return "";
	}
	const placeholder =
		flag.choices !== undefined
			? flag.choices.length === 1
				? (flag.choices[0] as string)
				: `<${flag.choices.join("|")}>`
			: `<${flag.valueName ?? "value"}>`;
	return kind === "optional" ? `[=${placeholder}]` : ` ${placeholder}`;
}

/** `-m, --mode <name>`, `    --dry[=json]`. */
export function flagLabel(flag: FlagSpec): string {
	return `${flag.short !== undefined ? `-${flag.short}, ` : "    "}--${flag.name}${valueUsage(flag)}`;
}

function table(
	rows: readonly (readonly [
		string,
		string,
	])[],
): string[] {
	const width = Math.min(44, Math.max(0, ...rows.map(([left]) => left.length)));
	return rows.map(([left, right]) =>
		left.length > width ? `  ${left}\n  ${" ".repeat(width)}  ${right}` : `  ${left.padEnd(width)}  ${right}`,
	);
}

/** One line per form of a command: its usage, or one per action (plus the bare form when it takes arguments). */
function commandRows(command: CommandSpec): [
	string,
	string,
][] {
	if (command.actions.length === 0) {
		return [
			[
				`${BIN} ${command.usage}`,
				command.description,
			],
		];
	}
	const rows: [
		string,
		string,
	][] = [];
	if (command.args.length > 0) {
		const own = ownFlags(command.name)
			.map((flag) => ` [--${flag.name}${valueUsage(flag)}]`)
			.join("");
		rows.push([
			`${BIN} ${command.name}${argsUsage(command.args)}${own}`,
			command.description,
		]);
	}
	for (const action of command.actions) {
		rows.push([
			`${BIN} ${command.name} ${action.name}${argsUsage(action.args)}`,
			action.description,
		]);
	}
	return rows;
}

function flagRows(flags: readonly FlagSpec[]): [
	string,
	string,
][] {
	return flags.map((flag) => [
		flagLabel(flag),
		flag.description,
	]);
}

/** "--mode, --yes, --from and --until". */
function listNames(names: readonly string[]): string {
	return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** `dobun --help`. */
export function renderHelp(): string {
	const lines: string[] = [
		`${BIN} — ${pkg.description}`,
		"",
		"Usage",
		`  ${BIN} [flags] <task...> [task flags] [-- args]`,
		`  ${BIN} [flags] <command> ...`,
	];
	const commands = visibleCommands();
	for (const [group, title] of GROUPS) {
		const members = commands.filter((command) => command.group === group);
		if (members.length === 0) {
			continue;
		}
		lines.push("", title, ...table(members.flatMap(commandRows)));
	}
	lines.push("", "Flags", ...table(flagRows(globalFlags())));
	const afterTask = globalFlags()
		.filter((flag) => flag.afterTask === true)
		.map((flag) => `--${flag.name}`);
	if (afterTask.length > 0) {
		lines.push("", `${listNames(afterTask)} may also follow the task name.`);
	}
	const envRows = (
		kind: EnvVarSpec["kind"],
	): [
		string,
		string,
	][] =>
		publicEnv()
			.filter((variable) => variable.kind === kind)
			.map((variable) => [
				variable.name,
				variable.description,
			]);
	lines.push(
		"",
		"Environment",
		...table(envRows("read")),
		"",
		"Set for every task",
		...table(envRows("set")),
		"",
		`Run "${BIN} <command> --help" for a command, "${BIN} <task> --help" for a task.`,
		"",
	);
	return lines.join("\n");
}

function actionRows(actions: readonly ActionSpec[]): [
	string,
	string,
][] {
	return actions.map((action) => [
		`${action.name}${argsUsage(action.args)}`,
		`${action.description}${action.default === true ? " (default)" : ""}`,
	]);
}

/** `dobun <command> --help`. Unknown or hidden commands get the global help. */
export function renderCommandHelp(name: string): string {
	const command = commandSpec(name);
	if (command === undefined || command.hidden === true) {
		return renderHelp();
	}
	const lines: string[] = [
		"Usage",
		...commandRows(command).map(([usage]) => `  ${usage}`),
		"",
		command.description,
	];
	if (command.actions.length > 0) {
		lines.push("", "Actions", ...table(actionRows(command.actions)));
	}
	const own = ownFlags(command.name);
	if (own.length > 0) {
		lines.push("", "Flags", ...table(flagRows(own)));
	}
	lines.push("", `Global flags (--mode, --json, ...) work here too; see "${BIN} --help".`, "");
	return lines.join("\n");
}

// --------------------------------------------------------------------------
// dist/reference.json
// --------------------------------------------------------------------------

export interface ReferenceArg {
	name: string;
	usage: string;
	values: ValueSource;
	required: boolean;
	variadic: boolean;
}

export interface ReferenceFlag {
	name: string;
	short: string | null;
	/** `-m, --mode <name>` as help shows it. */
	label: string;
	value: ValueKind;
	valueName: string | null;
	choices: readonly string[] | null;
	suggest: readonly string[] | null;
	values: ValueSource | null;
	multiple: boolean;
	description: string;
	/** "global", or the commands that accept it. */
	scope: "global" | readonly string[];
	afterTask: boolean;
	means: string | null;
}

export interface ReferenceCommand {
	name: string;
	/** False for forms that are not a command word (running a task, naming a namespace). */
	word: boolean;
	usage: string;
	description: string;
	group: Exclude<CommandGroup, "internal">;
	args: ReferenceArg[];
	actions: {
		name: string;
		usage: string;
		description: string;
		default: boolean;
		args: ReferenceArg[];
	}[];
	/** Names of the flags this command declares itself; every global flag applies too. */
	flags: string[];
}

export interface Reference {
	name: string;
	package: string;
	version: string;
	commands: ReferenceCommand[];
	flags: ReferenceFlag[];
	env: {
		name: string;
		kind: "read" | "set";
		description: string;
	}[];
}

function referenceArg(arg: ArgSpec): ReferenceArg {
	return {
		name: arg.name,
		usage: argUsage(arg),
		values: arg.values,
		required: arg.required,
		variadic: arg.variadic,
	};
}

/** The CLI reference the site's CLI page reads: everything help shows, as data. */
export function reference(): Reference {
	return {
		name: BIN,
		package: PKG_NAME,
		version: pkg.version,
		commands: visibleCommands().map((command) => ({
			name: command.name,
			word: command.word,
			usage: `${BIN} ${command.usage}`,
			description: command.description,
			group: command.group as Exclude<CommandGroup, "internal">,
			args: command.args.map(referenceArg),
			actions: command.actions.map((action) => ({
				name: action.name,
				usage: `${BIN} ${command.name} ${action.name}${argsUsage(action.args)}`,
				description: action.description,
				default: action.default === true,
				args: action.args.map(referenceArg),
			})),
			flags: ownFlags(command.name).map((flag) => flag.name),
		})),
		flags: (FLAGS as readonly FlagSpec[]).map((flag) => ({
			name: flag.name,
			short: flag.short ?? null,
			label: flagLabel(flag).trim(),
			value: flag.value,
			valueName: flag.valueName ?? null,
			choices: flag.choices ?? null,
			suggest: flag.suggest ?? null,
			values: flag.values ?? null,
			multiple: flag.multiple === true,
			description: flag.description,
			scope: flag.scope,
			afterTask: flag.afterTask === true,
			means: flag.means ?? null,
		})),
		env: publicEnv().map((variable) => ({
			name: variable.name,
			kind: variable.kind as "read" | "set",
			description: variable.description,
		})),
	};
}
