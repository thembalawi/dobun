/**
 * `@mbalawi/dun/compose` — the Docker Compose tasks every stack repo
 * rewrites, as one spread:
 *
 * ```ts
 * import { compose } from "@mbalawi/dun/compose";
 *
 * export default defineTasks({
 *   ...compose({ files: (mode) => ["docker-compose.base.yml", `docker-compose.${mode}.yml`], wait: true }),
 * }, { modes: ["dev", "prod"] });
 * ```
 *
 * Adds: up, down, restart, rebuild, fresh, logs, ps, shell, exec. Commands
 * run with inherited stdio, so `shell`/`exec` are interactive. Service names
 * complete with Tab (from `services`, or read from the compose files).
 *
 * `runCompose` runs one compose command in a task of your own;
 * `composeArgv` returns the same command as an argv list, so it can run on
 * another host over a `@mbalawi/dun/ssh` session:
 *
 * ```ts
 * await host.$`${composeArgv(stack, "prod", ["up", "-d", "--wait"])}`.cwd("/srv/app");
 * ```
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { task } from "./index";
import type { BuiltEntry, TaskCtx } from "./types";

/**
 * Where the loader publishes the absolute path of the do.ts it is importing
 * (a registered symbol, so a copy of this module from another install sees it).
 */
const TASKFILE_KEY = Symbol.for("dun.taskfile.v1");

export interface ComposeOptions {
	/** Compose files, or a function of the active --mode. Default: compose's own lookup. */
	files?: readonly string[] | ((mode: string) => readonly string[]);
	/** Compose project name (`-p`). */
	project?: string;
	/** Extra environment for every compose command (e.g. `{ COMPOSE_BAKE: "true" }`). */
	env?: Readonly<Record<string, string>>;
	/** `--env-file` for compose variable substitution, or a function of the mode. */
	envFile?: string | ((mode: string) => string | undefined);
	/** Service names. Given: flags only accept these. Otherwise read from the files (Tab only). */
	services?: readonly string[];
	/** `up` waits until every service is running/healthy (`docker compose up --wait`). */
	wait?: boolean;
	/** Modes in which `fresh` (wipes volumes) asks first. Default "prod". */
	protect?: string | readonly string[];
	/** Group heading in the task list. Default "Docker". */
	group?: string;
	/** Directory compose runs in, relative to the do.ts. Default: the do.ts directory. */
	cwd?: string;
	/** Shell for `shell <svc>`. Default "sh". */
	shell?: string;
}

/** Top-level service names in a compose file (a tiny scan — no YAML parser). */
export function servicesInFile(text: string): string[] {
	const lines = text.split(/\r?\n/);
	const start = lines.findIndex((line) => /^services:\s*(#.*)?$/.test(line));
	if (start === -1) {
		return [];
	}
	const out: string[] = [];
	let indent: number | undefined;
	for (const line of lines.slice(start + 1)) {
		if (line.trim() === "" || line.trimStart().startsWith("#")) {
			continue;
		}
		const width = line.length - line.trimStart().length;
		if (width === 0) {
			break; // next top-level key
		}
		indent ??= width;
		const match = /^\s+["']?([A-Za-z0-9._-]+)["']?:\s*(#.*)?$/.exec(line);
		if (width === indent && match !== null) {
			out.push(match[1] as string);
		}
	}
	return out;
}

function filesFor(options: ComposeOptions, mode: string): readonly string[] {
	if (options.files === undefined) {
		return [];
	}
	return typeof options.files === "function" ? options.files(mode) : options.files;
}

function discoverServices(options: ComposeOptions, baseDir: string): string[] {
	const found = new Set<string>();
	let files: readonly string[] = [];
	try {
		files = filesFor(options, process.env.DUN_MODE ?? "");
	} catch {
		files = [];
	}
	const dir = resolve(baseDir, options.cwd ?? ".");
	if (!files.some((file) => existsSync(resolve(dir, file)))) {
		// The mode is not known while do.ts is imported — suggest from every
		// compose file here (these are Tab hints, never enforced).
		try {
			files = readdirSync(dir).filter((name) => /^(docker-)?compose([.-].*)?\.ya?ml$/.test(name));
		} catch {
			files = [];
		}
	}
	for (const file of files) {
		const path = resolve(dir, file);
		if (existsSync(path)) {
			for (const name of servicesInFile(readFileSync(path, "utf8"))) {
				found.add(name);
			}
		}
	}
	return [
		...found,
	];
}

/** The part of the task context a compose command needs; any task's `ctx` fits. */
export interface ComposeContext {
	/** The active `--mode`: picks `files` and `envFile` when they are functions. */
	readonly mode: string;
	/** The task's directory; `options.cwd` is relative to it. */
	readonly cwd: string;
	/** Aborting it stops the compose command. */
	readonly signal: AbortSignal;
}

export interface RunComposeOptions {
	/** What compose reads: the task's stdin (default), nothing, or bytes written to it. */
	stdin?: "inherit" | "ignore" | string | Uint8Array | Blob;
	/** Use this mode's `files` and `envFile` instead of `ctx.mode`. */
	mode?: string;
}

type Ctx = TaskCtx<Readonly<Record<string, string | undefined>>, Readonly<Record<string, unknown>>>;

/**
 * `docker compose <global flags> <argv>` as an argv list: `-f` per file,
 * `-p <project>`, `--env-file`, then `argv`. Pure: nothing runs. `env` and
 * `cwd` are not part of it — `runCompose` applies them locally; on another
 * host, set them in the remote command.
 */
export function composeArgv(options: ComposeOptions, mode: string, argv: readonly string[]): string[] {
	const out = [
		"docker",
		"compose",
	];
	for (const file of filesFor(options, mode)) {
		out.push("-f", file);
	}
	if (options.project !== undefined) {
		out.push("-p", options.project);
	}
	const envFile = typeof options.envFile === "function" ? options.envFile(mode) : options.envFile;
	if (envFile !== undefined) {
		out.push("--env-file", envFile);
	}
	out.push(...argv);
	return out;
}

function stdinFor(input: RunComposeOptions["stdin"]): "inherit" | "ignore" | Blob {
	if (input === undefined || input === "inherit" || input === "ignore" || input instanceof Blob) {
		return input ?? "inherit";
	}
	return new Blob([
		input,
	]);
}

/**
 * Run `docker compose <global flags> <argv>` in the task's env plus
 * `options.env`, with inherited output. Rejects on a non-zero exit; aborting
 * the task stops it.
 */
export async function runCompose(
	options: ComposeOptions,
	ctx: ComposeContext,
	argv: readonly string[],
	run: RunComposeOptions = {},
): Promise<void> {
	const [, ...rest] = composeArgv(options, run.mode ?? ctx.mode, argv);
	// DUN_DOCKER: a JSON argv standing in for `docker` (tests use a fake).
	const docker = process.env.DUN_DOCKER;
	const program =
		docker !== undefined && docker !== ""
			? (JSON.parse(docker) as string[])
			: [
					"docker",
				];
	if (ctx.signal.aborted) {
		throw new Error(`docker compose ${argv.join(" ")} was not started: the task was aborted`);
	}
	const proc = Bun.spawn(
		[
			...program,
			...rest,
		],
		{
			cwd: options.cwd === undefined ? ctx.cwd : resolve(ctx.cwd, options.cwd),
			// A function task runs in its own worker, whose process env is exactly the task's resolved env.
			env: {
				...process.env,
				...options.env,
			},
			stdin: stdinFor(run.stdin),
			stdout: "inherit",
			stderr: "inherit",
		},
	);
	const onAbort = (): void => {
		proc.kill();
	};
	ctx.signal.addEventListener("abort", onAbort, {
		once: true,
	});
	try {
		const code = await proc.exited;
		if (ctx.signal.aborted) {
			throw new Error(`docker compose ${argv.join(" ")} was stopped: the task was aborted`);
		}
		if (code !== 0) {
			throw new Error(`docker compose ${argv.join(" ")} exited with code ${code}`);
		}
	} finally {
		ctx.signal.removeEventListener("abort", onAbort);
	}
}

/** The directory of the do.ts being loaded, when the loader published it. */
function taskFileDir(): string | undefined {
	const path = (globalThis as Record<symbol, unknown>)[TASKFILE_KEY];
	return typeof path === "string" && path !== "" ? dirname(path) : undefined;
}

export interface ComposeTasks {
	up: BuiltEntry;
	down: BuiltEntry;
	restart: BuiltEntry;
	rebuild: BuiltEntry;
	fresh: BuiltEntry;
	logs: BuiltEntry;
	ps: BuiltEntry;
	shell: BuiltEntry;
	exec: BuiltEntry;
}

/**
 * The compose task set. Spread it into `defineTasks`; rename or drop keys
 * freely. `baseDir` is where Tab completion looks for compose files; default:
 * the directory of the do.ts calling this, or the current directory when
 * imported outside dun.
 */
export function compose(options: ComposeOptions = {}, baseDir: string = taskFileDir() ?? process.cwd()): ComposeTasks {
	const group = options.group ?? "Docker";
	const known = options.services;
	const suggested = known === undefined ? discoverServices(options, baseDir) : undefined;
	const svc = (description: string, required: boolean) =>
		({
			type: "string",
			description,
			...(required
				? {
						required: true,
					}
				: {}),
			...(known !== undefined
				? {
						choices: known,
					}
				: {
						suggest: suggested,
					}),
		}) as const;
	const svcList = (ctx: Ctx): string[] => {
		const value = ctx.args.svc;
		return typeof value === "string" && value !== ""
			? [
					value,
				]
			: [];
	};
	const wait =
		options.wait === true
			? [
					"--wait",
				]
			: [];
	const up = (ctx: Ctx, extra: readonly string[] = []) =>
		runCompose(options, ctx, [
			"up",
			"-d",
			...extra,
			...wait,
			...svcList(ctx),
		]);
	const run = (fn: (ctx: Ctx) => Promise<void>) => (ctx: unknown) => fn(ctx as Ctx);

	return {
		up: task({
			group,
			desc: `Start the stack in the background${options.wait === true ? " and wait until it is healthy" : ""}`,
			args: {
				svc: svc("only this service", false),
			},
			positional: [
				"svc",
			],
			run: run((ctx) => up(ctx)),
		}),
		down: task({
			group,
			desc: "Stop and remove the stack's containers",
			run: run((ctx) =>
				runCompose(options, ctx, [
					"down",
				]),
			),
		}),
		restart: task({
			group,
			desc: "Stop the stack and start it again",
			run: run(async (ctx) => {
				await runCompose(options, ctx, [
					"down",
				]);
				await up(ctx);
			}),
		}),
		rebuild: task({
			group,
			desc: "Rebuild images and recreate the containers",
			args: {
				svc: svc("only this service", false),
			},
			positional: [
				"svc",
			],
			run: run((ctx) =>
				up(ctx, [
					"--build",
					"--force-recreate",
				]),
			),
		}),
		fresh: task({
			group,
			desc: "Wipe containers and volumes, then rebuild and start",
			destructive: true,
			protect: options.protect ?? "prod",
			run: run(async (ctx) => {
				await runCompose(options, ctx, [
					"down",
					"-v",
					"--remove-orphans",
				]);
				await up(ctx, [
					"--build",
				]);
			}),
		}),
		logs: task({
			group,
			desc: "Show service logs (-f to follow)",
			readonly: true,
			args: {
				svc: svc("only this service", false),
				follow: {
					type: "boolean",
					short: "f",
					description: "keep following",
				},
				tail: {
					type: "string",
					default: "200",
					description: "lines from the end",
				},
			},
			positional: [
				"svc",
			],
			run: run((ctx) =>
				runCompose(options, ctx, [
					"logs",
					`--tail=${String(ctx.args.tail)}`,
					...(ctx.args.follow === true
						? [
								"--follow",
							]
						: []),
					...svcList(ctx),
				]),
			),
		}),
		ps: task({
			group,
			desc: "List the stack's containers",
			readonly: true,
			run: run((ctx) =>
				runCompose(options, ctx, [
					"ps",
				]),
			),
		}),
		shell: task({
			group,
			desc: `Open a shell (${options.shell ?? "sh"}) in a running service`,
			args: {
				svc: svc("service", true),
			},
			positional: [
				"svc",
			],
			run: run((ctx) =>
				runCompose(options, ctx, [
					"exec",
					...svcList(ctx),
					options.shell ?? "sh",
				]),
			),
		}),
		exec: task({
			group,
			desc: "Run a command in a running service: dun exec <svc> -- <cmd>",
			args: {
				svc: svc("service", true),
			},
			positional: [
				"svc",
			],
			run: run((ctx) =>
				runCompose(options, ctx, [
					"exec",
					...svcList(ctx),
					...ctx.rest,
				]),
			),
		}),
	};
}
