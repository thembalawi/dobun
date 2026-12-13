/**
 * The one declaration of every dobun command, flag and environment variable:
 * name, short alias, whether it takes a value, allowed values, description,
 * and which commands accept it. Parsing, `--help`, completion and
 * `dist/reference.json` read from here; nothing else declares a flag.
 *
 * Data only, no imports beyond identity: it sits on the CLI's hot path.
 */

import { BIN, ENV_PREFIX } from "~/core/identity";

/** Where a value comes from, so completion can offer candidates. */
export type ValueSource =
	| "tasks"
	| "modes"
	| "packages"
	| "steps"
	| "shells"
	| "hooks"
	| "bg-runs"
	| "count"
	| "duration"
	| "rev"
	| "path";

/** A positional value of a command or action. */
export interface ArgSpec {
	readonly name: string;
	readonly values: ValueSource;
	/** At least one value must be given. */
	readonly required: boolean;
	/** Takes any number of values. */
	readonly variadic: boolean;
}

/** A verb under a command: `bg start`, `hooks run`. */
export interface ActionSpec {
	readonly name: string;
	readonly description: string;
	readonly args: readonly ArgSpec[];
	/** The action that runs when none is named. */
	readonly default?: true;
}

export type CommandGroup = "tasks" | "background" | "ci" | "more" | "internal";

export interface CommandSpec {
	/** Registry id. For a typed command it is also the word after `dobun`. */
	readonly name: string;
	/** False for forms that are not a command word: running a task, naming a namespace. */
	readonly word: boolean;
	/** Usage after the bin name, e.g. `bg logs <run> [--follow]`. */
	readonly usage: string;
	readonly description: string;
	readonly group: CommandGroup;
	readonly args: readonly ArgSpec[];
	readonly actions: readonly ActionSpec[];
	/** Kept out of help and completion. */
	readonly hidden?: true;
}

/**
 * How a flag takes its value:
 * - "none": a switch.
 * - "required": the next token, or `--flag=value`.
 * - "optional": bare, or `--flag=value` only; never the next token, so a task name after it is safe.
 */
export type ValueKind = "none" | "required" | "optional";

export interface FlagSpec {
	/** Long name without dashes. */
	readonly name: string;
	readonly short?: string;
	readonly value: ValueKind;
	/** Placeholder in help: `--mode <name>`. */
	readonly valueName?: string;
	/** The only values accepted. */
	readonly choices?: readonly string[];
	/** Values offered by completion without being enforced. */
	readonly suggest?: readonly string[];
	readonly values?: ValueSource;
	/** May be given several times; the values collect into a list. */
	readonly multiple?: true;
	readonly description: string;
	/** "global": every command accepts it. Otherwise the command names (registry ids) that do. */
	readonly scope: "global" | readonly string[];
	/** Also recognised after a task name, unless the task declares a flag of that name. */
	readonly afterTask?: true;
	/** Written as this other flag: `--no-color` is `--color=never`. */
	readonly means?: string;
}

export interface EnvVarSpec {
	readonly name: string;
	readonly description: string;
	/** "read": dobun reads it. "set": dobun sets it for tasks. "internal": between dobun processes. "test": a test seam. */
	readonly kind: "read" | "set" | "internal" | "test";
}

const TASKS: ArgSpec = {
	name: "task",
	values: "tasks",
	required: true,
	variadic: true,
};

export const COMMANDS = [
	{
		name: "task",
		word: false,
		usage: "<task...> [flags] [-- args]",
		description: "Run tasks and their dependencies",
		group: "tasks",
		args: [
			TASKS,
		],
		actions: [],
	},
	{
		name: "namespace",
		word: false,
		usage: "<ns> [task]",
		description: "List a namespace, or run one of its tasks (same as <ns>:<task>)",
		group: "tasks",
		args: [
			{
				name: "task",
				values: "tasks",
				required: false,
				variadic: true,
			},
		],
		actions: [],
	},
	{
		name: "ls",
		word: true,
		usage: "ls [--json]",
		description: `List tasks (do.ts tasks + package.json scripts); plain "${BIN}" does the same`,
		group: "tasks",
		args: [],
		actions: [],
	},
	{
		name: "run",
		word: true,
		usage: "run <task...>",
		description: "Run a task whose name is also a command",
		group: "tasks",
		args: [
			TASKS,
		],
		actions: [],
	},
	{
		name: "explain",
		word: true,
		usage: "explain <task>",
		description: "Explain the plan: cache verdicts, inputs, and how each task runs",
		group: "tasks",
		args: [
			{
				name: "task",
				values: "tasks",
				required: true,
				variadic: false,
			},
		],
		actions: [],
	},
	{
		name: "graph",
		word: true,
		usage: "graph [--dot]",
		description: "Print the dependency graph (mermaid or dot)",
		group: "tasks",
		args: [],
		actions: [],
	},
	{
		name: "doctor",
		word: true,
		usage: "doctor",
		description: `Check every task's "requires"`,
		group: "tasks",
		args: [],
		actions: [],
	},
	{
		name: "usage",
		word: true,
		usage: "usage [task] [--since <span>] [--all]",
		description: "Every task with its runs and last run; tasks never run",
		group: "tasks",
		args: [
			{
				name: "task",
				values: "tasks",
				required: false,
				variadic: false,
			},
		],
		actions: [],
	},
	{
		name: "bg",
		word: true,
		usage: "bg start|ps|logs|stop",
		description: "Background runs",
		group: "background",
		args: [],
		actions: [
			{
				name: "start",
				description: "Start in the background; returns once ready",
				args: [
					TASKS,
				],
			},
			{
				name: "ps",
				description: "What is running",
				args: [],
				default: true,
			},
			{
				name: "logs",
				description: "Show a background run's log (--follow to keep reading)",
				args: [
					{
						name: "run",
						values: "bg-runs",
						required: true,
						variadic: false,
					},
				],
			},
			{
				name: "stop",
				description: "Stop one, or everything",
				args: [
					{
						name: "run",
						values: "bg-runs",
						required: false,
						variadic: true,
					},
				],
			},
		],
	},
	{
		name: "ci",
		word: true,
		usage: "ci <task...> [--all] [--base <rev>] | ci init",
		description: "CI run: only what changed, folded logs, annotations",
		group: "ci",
		args: [
			TASKS,
		],
		actions: [
			{
				name: "init",
				description: "Write .github/workflows/ci.yml",
				args: [],
			},
		],
	},
	{
		name: "affected",
		word: true,
		usage: "affected <task...> [--base <rev>] [--github-output]",
		description: "Did these tasks' inputs change?",
		group: "ci",
		args: [
			TASKS,
		],
		actions: [],
	},
	{
		name: "hooks",
		word: true,
		usage: "hooks install|uninstall|list|run",
		description: "Git hooks declared in do.ts",
		group: "ci",
		args: [],
		actions: [
			{
				name: "install",
				description: "Install the declared hooks",
				args: [],
			},
			{
				name: "uninstall",
				description: "Remove the installed hooks",
				args: [],
			},
			{
				name: "list",
				description: "List the declared hooks",
				args: [],
				default: true,
			},
			{
				name: "run",
				description: "Run one hook now",
				args: [
					{
						name: "hook",
						values: "hooks",
						required: true,
						variadic: false,
					},
				],
			},
		],
	},
	{
		name: "prune",
		word: true,
		usage: "prune --docker [--out <dir>]",
		description: "package.jsons + lockfile for a Docker layer",
		group: "ci",
		args: [],
		actions: [],
	},
	{
		name: "init",
		word: true,
		usage: "init",
		description: "Scaffold a starter do.ts",
		group: "more",
		args: [],
		actions: [],
	},
	{
		name: "skill",
		word: true,
		usage: "skill install|path [--global] [--force]",
		description: `The ${BIN} agent skill`,
		group: "more",
		args: [],
		actions: [
			{
				name: "install",
				description: "Copy the skill into .claude/skills of the repo (--global: of your home directory)",
				args: [],
				default: true,
			},
			{
				name: "path",
				description: "Print where the bundled skill lives",
				args: [],
			},
		],
	},
	{
		name: "completion",
		word: true,
		usage: "completion <shell>",
		description: "Print shell completions (bash|zsh|fish|powershell)",
		group: "more",
		args: [
			{
				name: "shell",
				values: "shells",
				required: true,
				variadic: false,
			},
		],
		actions: [],
	},
	{
		name: "__complete",
		word: true,
		usage: "__complete -- <words...>",
		description: "Completion candidates for the shell scripts",
		group: "internal",
		args: [],
		actions: [],
		hidden: true,
	},
	{
		name: "__worker",
		word: true,
		usage: "__worker",
		description: "Child-process entry that runs one task over IPC",
		group: "internal",
		args: [],
		actions: [],
		hidden: true,
	},
] as const satisfies readonly CommandSpec[];

export const FLAGS = [
	{
		name: "mode",
		short: "m",
		value: "required",
		valueName: "name",
		values: "modes",
		description: "Mode declared in do.ts (picks .env.<mode> files)",
		scope: "global",
		afterTask: true,
	},
	{
		name: "yes",
		short: "y",
		value: "none",
		description: "Answer yes to protect/confirm questions",
		scope: "global",
		afterTask: true,
	},
	{
		name: "from",
		value: "required",
		valueName: "step",
		values: "steps",
		description: "Start at this step of the task's steps",
		scope: "global",
		afterTask: true,
	},
	{
		name: "until",
		value: "required",
		valueName: "step",
		values: "steps",
		description: "Stop after this step of the task's steps",
		scope: "global",
		afterTask: true,
	},
	{
		name: "watch",
		short: "w",
		value: "none",
		description: "Re-run tasks when watched files change",
		scope: "global",
	},
	{
		name: "concurrency",
		short: "j",
		value: "required",
		valueName: "n",
		values: "count",
		description: "Max parallel tasks (default: CPU count)",
		scope: "global",
	},
	{
		name: "continue",
		value: "none",
		description: "Keep running independent tasks after a failure",
		scope: "global",
	},
	{
		name: "log-order",
		value: "required",
		valueName: "mode",
		choices: [
			"stream",
			"grouped",
			"auto",
		],
		description: "How parallel output is ordered (default: auto)",
		scope: "global",
	},
	{
		name: "output-logs",
		value: "required",
		valueName: "mode",
		choices: [
			"full",
			"errors-only",
			"none",
		],
		description: "Which task output is shown (default: full)",
		scope: "global",
	},
	{
		name: "dry",
		value: "optional",
		valueName: "json",
		choices: [
			"json",
		],
		description: "Show the plan without running anything (--dry=json: machine-readable)",
		scope: "global",
	},
	{
		name: "affected",
		value: "optional",
		valueName: "rev",
		values: "rev",
		description:
			"Only run tasks affected by git changes vs <rev> (default: PR base / previous push in CI, else merge-base with origin's default branch)",
		scope: "global",
	},
	{
		name: "profile",
		value: "optional",
		valueName: "file",
		values: "path",
		description: "Write a Chrome trace of the run (default: <state dir>/trace.json)",
		scope: "global",
	},
	{
		name: "force",
		short: "f",
		value: "none",
		description:
			"Ignore the fingerprint cache (bg logs: same as --follow; skill install: replace a folder dobun did not install)",
		scope: "global",
	},
	{
		name: "filter",
		short: "F",
		value: "required",
		valueName: "pattern",
		values: "packages",
		multiple: true,
		description: "Filter workspace packages",
		scope: "global",
	},
	{
		name: "isolate",
		value: "none",
		description: "Run piped even at a terminal: own process group, stdin closed, output prefixed and masked",
		scope: "global",
	},
	{
		name: "print-env",
		value: "required",
		valueName: "task",
		values: "tasks",
		description: "Explain the resolved env of a task and validate its declared env",
		scope: "global",
	},
	{
		name: "reveal",
		value: "none",
		description: "With --print-env: show secret values instead of masking them",
		scope: "global",
	},
	{
		name: "interactive",
		short: "i",
		value: "none",
		description: "Pick a task interactively",
		scope: "global",
	},
	{
		name: "json",
		value: "none",
		description: "Machine-readable output (runs emit a JSON report)",
		scope: "global",
	},
	{
		name: "color",
		value: "required",
		valueName: "mode",
		choices: [
			"auto",
			"always",
			"never",
		],
		description: "Colored output (default: auto)",
		scope: "global",
	},
	{
		name: "no-color",
		value: "none",
		description: "Same as --color=never",
		scope: "global",
		means: "--color=never",
	},
	{
		name: "help",
		short: "h",
		value: "none",
		description: "Show help",
		scope: "global",
	},
	{
		name: "version",
		short: "V",
		value: "none",
		description: "Show version",
		scope: "global",
	},
	{
		name: "dot",
		value: "none",
		description: "Graphviz dot instead of mermaid",
		scope: [
			"graph",
		],
	},
	{
		name: "all",
		value: "none",
		description: "ci: run everything requested, not only what changed; usage: every task, used or not",
		scope: [
			"ci",
			"usage",
		],
	},
	{
		name: "base",
		value: "required",
		valueName: "rev",
		values: "rev",
		description: "Git revision to compare against",
		scope: [
			"ci",
			"affected",
		],
	},
	{
		name: "github-output",
		value: "none",
		description: "Also write the result to $GITHUB_OUTPUT",
		scope: [
			"affected",
		],
	},
	{
		name: "follow",
		value: "none",
		description: "Keep reading the log as it grows (bg logs)",
		scope: [
			"bg",
		],
	},
	{
		name: "global",
		value: "none",
		description: "Install into your home directory instead of the repo (skill install)",
		scope: [
			"skill",
		],
	},
	{
		name: "since",
		value: "required",
		valueName: "span",
		values: "duration",
		suggest: [
			"7d",
			"30d",
			"90d",
		],
		description: "Only usage since 30d / 2w / a date",
		scope: [
			"usage",
		],
	},
	{
		name: "docker",
		value: "none",
		description: "Prune for a Docker layer (the only mode)",
		scope: [
			"prune",
		],
	},
	{
		name: "out",
		value: "required",
		valueName: "dir",
		values: "path",
		description: "Output directory (default: out)",
		scope: [
			"prune",
		],
	},
] as const satisfies readonly FlagSpec[];

export const ENV_VARS = [
	{
		name: `${ENV_PREFIX}READONLY`,
		description: "1: refuse every task not marked readonly",
		kind: "read",
	},
	{
		name: `${ENV_PREFIX}NO_LOCAL`,
		description: "1: a global install never hands over to the project's own copy",
		kind: "read",
	},
	{
		name: `${ENV_PREFIX}NO_USAGE`,
		description: "1: record nothing in the usage log",
		kind: "read",
	},
	{
		name: `${ENV_PREFIX}NO_MASK`,
		description: "1: do not mask secret values in piped logs",
		kind: "read",
	},
	{
		name: `${ENV_PREFIX}WATCH_POLL`,
		description: "1: poll for file changes instead of using native watchers",
		kind: "read",
	},
	{
		name: `${ENV_PREFIX}LOG`,
		description: "debug: print debug lines to stderr",
		kind: "read",
	},
	{
		name: `${ENV_PREFIX}ASSUME_TTY`,
		description:
			"1: count stdin and stdout as a terminal: questions read their answer from a pipe, and a one-at-a-time run uses the foreground profile",
		kind: "read",
	},
	{
		name: `${ENV_PREFIX}MODE`,
		description: "The active --mode",
		kind: "set",
	},
	{
		name: `${ENV_PREFIX}NESTED`,
		description: "1 inside a task, so a nested run knows it is one",
		kind: "set",
	},
	{
		name: `${ENV_PREFIX}VIA`,
		description: "Where a run came from, for the usage log",
		kind: "internal",
	},
	{
		name: `${ENV_PREFIX}BG_STATE`,
		description: "State file a background run reports readiness to",
		kind: "internal",
	},
	{
		name: `${ENV_PREFIX}SSH`,
		description: "The ssh program: a path, or a JSON argv",
		kind: "test",
	},
	{
		name: `${ENV_PREFIX}DOCKER`,
		description: "The docker program, as a JSON argv",
		kind: "test",
	},
] as const satisfies readonly EnvVarSpec[];

// --------------------------------------------------------------------------
// Types derived from the declarations
// --------------------------------------------------------------------------

type Flag = (typeof FLAGS)[number];
type Cmd = (typeof COMMANDS)[number];

export type CommandName = Cmd["name"];
export type FlagName = Flag["name"];

/** The parsed value of one flag. */
export type FlagValueOf<F> = F extends {
	value: "none";
}
	? boolean
	: F extends {
				multiple: true;
			}
		? string[]
		: F extends {
					value: "optional";
					choices: readonly (infer C)[];
				}
			? true | C
			: F extends {
						value: "optional";
					}
				? true | string
				: F extends {
							choices: readonly (infer C)[];
						}
					? C
					: string;

export type FlagValue<N extends FlagName> = FlagValueOf<
	Extract<
		Flag,
		{
			name: N;
		}
	>
>;

type Accepts<F, C extends string> = F extends {
	scope: "global";
}
	? true
	: F extends {
				scope: readonly (infer S)[];
			}
		? C extends S
			? true
			: false
		: false;

/** The flags one command accepts, each typed from its declaration. Absent = not given. */
export type FlagsFor<C extends CommandName> = {
	readonly [F in Flag as Accepts<F, C> extends true ? F["name"] : never]?: FlagValueOf<F>;
};

// --------------------------------------------------------------------------
// Lookups
// --------------------------------------------------------------------------

/** A command by registry id. */
export function commandSpec(name: string): CommandSpec | undefined {
	return (COMMANDS as readonly CommandSpec[]).find((command) => command.name === name);
}

/** The flags a command accepts: every global flag, then its own. */
export function flagsFor(command: string): FlagSpec[] {
	return (FLAGS as readonly FlagSpec[]).filter((flag) => flag.scope === "global" || flag.scope.includes(command));
}

/** The flag a token names (`--mode`, `-m`, `--mode=prod`), among those `command` accepts. */
export function flagForToken(token: string, command = "task"): FlagSpec | undefined {
	const accepted = flagsFor(command);
	if (token.startsWith("--")) {
		const eq = token.indexOf("=");
		const name = token.slice(2, eq === -1 ? undefined : eq);
		return accepted.find((flag) => flag.name === name);
	}
	if (/^-[A-Za-z]$/.test(token)) {
		return accepted.find((flag) => flag.short === token.slice(1));
	}
	return undefined;
}
