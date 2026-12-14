/**
 * `@mbalawi/dun/ssh`: SSH sessions for tasks, through the system `ssh` client.
 *
 * ```ts
 * import { ssh } from "@mbalawi/dun/ssh";
 *
 * await using host = await ssh(ctx, "deploy@example.com");
 * await host.$`docker ps`;
 * await host.$`sudo systemctl restart app`.tty();
 * await host.upload("/srv/app/.env", text, { mode: 0o600 });
 * await ctx.$`git archive HEAD | ssh ${host.args} ${"tar -x -C /srv/app"}`;
 * ```
 *
 * A session shares one connection between its commands (`ControlMaster`,
 * socket in a private temp directory), so a deploy authenticates once. It is
 * closed on scope exit (`await using`), by `close()`, or when the task is
 * aborted. Windows OpenSSH has no connection sharing: there every command
 * opens its own connection, and `multiplex: true` throws.
 *
 * Commands get no stdin unless `.stdin(x)` or `.tty()` asks for it, and their
 * output streams line by line with a `host |` prefix and is also returned.
 * `DUN_SSH` overrides the ssh program: a path, or a JSON argv (tests use
 * `["bun", "fake-ssh.ts"]`).
 */

import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirname } from "node:path/posix";
import type {
	RemoteCommand,
	RemoteInput,
	RemoteResult,
	RemoteShell,
	SshContext,
	SshOptions,
	SshSession,
} from "./types";

export type {
	RemoteCommand,
	RemoteInput,
	RemoteResult,
	RemoteShell,
	SshContext,
	SshOptions,
	SshSession,
	UploadOptions,
} from "./types";

/** Seconds a shared connection outlives its last command if `close()` never runs (a killed task). */
const PERSIST_SECONDS = 60;

const SAFE = /^[A-Za-z0-9_\-.,:/@%+=]+$/;

/** Quote one word for a POSIX shell. */
export function shellQuote(word: string): string {
	if (word !== "" && SAFE.test(word)) {
		return word;
	}
	return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** Like shellQuote, but a leading `~/` keeps expanding to the remote home. */
function quotePath(path: string): string {
	if (path === "~") {
		return `"$HOME"`;
	}
	if (path.startsWith("~/")) {
		return `"$HOME"/${shellQuote(path.slice(2))}`;
	}
	return shellQuote(path);
}

function render(value: unknown): string {
	if (Array.isArray(value)) {
		return value.map((item) => render(item)).join(" ");
	}
	if (typeof value === "object" && value !== null && "raw" in value && typeof value.raw === "string") {
		return value.raw;
	}
	return shellQuote(String(value));
}

function buildRemoteCommand(strings: TemplateStringsArray, values: readonly unknown[]): string {
	let out = strings[0] ?? "";
	for (let i = 0; i < values.length; i++) {
		out += render(values[i]) + (strings[i + 1] ?? "");
	}
	return out.trim();
}

async function pump(
	stream: ReadableStream<Uint8Array>,
	prefix: string,
	write: ((text: string) => void) | undefined,
): Promise<string> {
	const decoder = new TextDecoder();
	let all = "";
	let tail = "";
	for await (const chunk of stream) {
		const text = decoder.decode(chunk, {
			stream: true,
		});
		all += text;
		const lines = (tail + text).split("\n");
		tail = lines.pop() ?? "";
		for (const line of lines) {
			write?.(`${prefix}${line.endsWith("\r") ? line.slice(0, -1) : line}\n`);
		}
	}
	const end = decoder.decode();
	all += end;
	const rest = tail + end;
	if (rest !== "") {
		write?.(`${prefix}${rest}\n`);
	}
	return all;
}

function sshProgram(): string[] {
	const override = process.env.DUN_SSH;
	if (override === undefined || override === "") {
		return [
			"ssh",
		];
	}
	return override.startsWith("[")
		? (JSON.parse(override) as string[])
		: [
				override,
			];
}

function stdinFor(input: RemoteInput | undefined, tty: boolean): "inherit" | "ignore" | Blob {
	if (input === undefined) {
		return tty ? "inherit" : "ignore";
	}
	if (input === "inherit" || input instanceof Blob) {
		return input;
	}
	return new Blob([
		input,
	]);
}

interface CommandSpec {
	command: string;
	cwd: string | undefined;
	stdin: RemoteInput | undefined;
	tty: boolean;
	nothrow: boolean;
	quiet: boolean;
}

interface Connection {
	target: string;
	label: string;
	/** Options and target, as handed to `ssh`. */
	args: readonly string[];
	signal: AbortSignal;
}

async function runRemote(conn: Connection, spec: CommandSpec): Promise<RemoteResult> {
	const shown = spec.command;
	if (conn.signal.aborted) {
		throw new Error(`ssh ${conn.target}: \`${shown}\` was not started: the task was aborted`);
	}
	const full = spec.cwd === undefined ? spec.command : `cd ${quotePath(spec.cwd)} && ${spec.command}`;
	const output = spec.tty ? "inherit" : "pipe";
	const proc = Bun.spawn(
		[
			...sshProgram(),
			...(spec.tty
				? [
						"-t",
					]
				: []),
			...conn.args,
			full,
		],
		{
			// Bun.spawn's default env is the one the process started with; pass the live one.
			env: {
				...process.env,
			},
			stdin: stdinFor(spec.stdin, spec.tty),
			stdout: output,
			stderr: output,
		},
	);
	const onAbort = (): void => {
		proc.kill();
	};
	conn.signal.addEventListener("abort", onAbort, {
		once: true,
	});
	try {
		const prefix = `${conn.label} | `;
		const [stdout, stderr, exitCode] = await Promise.all([
			proc.stdout instanceof ReadableStream
				? pump(proc.stdout, prefix, spec.quiet ? undefined : (text) => process.stdout.write(text))
				: "",
			proc.stderr instanceof ReadableStream
				? pump(proc.stderr, prefix, spec.quiet ? undefined : (text) => process.stderr.write(text))
				: "",
			proc.exited,
		]);
		if (conn.signal.aborted) {
			throw new Error(`ssh ${conn.target}: \`${shown}\` was stopped: the task was aborted`);
		}
		if (exitCode !== 0 && !spec.nothrow) {
			const hint = exitCode === 255 ? " (ssh could not connect or log in, or the command itself exited 255)" : "";
			throw new Error(`ssh ${conn.target}: \`${shown}\` exited with code ${exitCode}${hint}`);
		}
		return {
			exitCode,
			stdout,
			stderr,
		};
	} finally {
		conn.signal.removeEventListener("abort", onAbort);
	}
}

interface Settle {
	resolve: (result: RemoteResult) => void;
	reject: (error: unknown) => void;
}

/**
 * A remote command is a real Promise (so `Promise.all` and `instanceof` treat
 * it as one) that starts only when first awaited, like Bun Shell's `$`.
 * Derived promises (`then`, `catch`) are plain Promises. Anything that waits
 * on it without calling `then` (Bun 1.4.0's `rejects` matcher) never starts it.
 */
class RemoteCommandPromise extends Promise<RemoteResult> implements RemoteCommand {
	static override get [Symbol.species](): PromiseConstructor {
		return Promise;
	}

	readonly #conn: Connection;
	readonly #spec: CommandSpec;
	readonly #settle: Settle;
	#started = false;

	constructor(conn: Connection, command: string) {
		let settle: Settle | undefined;
		super((resolve, reject) => {
			settle = {
				resolve,
				reject,
			};
		});
		this.#conn = conn;
		this.#spec = {
			command,
			cwd: undefined,
			stdin: undefined,
			tty: false,
			nothrow: false,
			quiet: false,
		};
		this.#settle = settle as Settle;
	}

	// biome-ignore lint/suspicious/noThenProperty: a remote command is awaited like Bun Shell's `$`; starting on the first `then` is the point.
	override then<A = RemoteResult, B = never>(
		onFulfilled?: ((value: RemoteResult) => A | PromiseLike<A>) | null,
		onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
	): Promise<A | B> {
		if (!this.#started) {
			this.#started = true;
			runRemote(this.#conn, this.#spec).then(this.#settle.resolve, this.#settle.reject);
		}
		return super.then(onFulfilled, onRejected);
	}

	#change(apply: (spec: CommandSpec) => void): this {
		if (this.#started) {
			throw new Error(
				`ssh ${this.#conn.target}: \`${this.#spec.command}\` already started; set its options before awaiting it`,
			);
		}
		apply(this.#spec);
		return this;
	}

	cwd(dir: string): this {
		return this.#change((spec) => {
			spec.cwd = dir;
		});
	}

	stdin(input: RemoteInput): this {
		return this.#change((spec) => {
			spec.stdin = input;
		});
	}

	tty(): this {
		return this.#change((spec) => {
			spec.tty = true;
		});
	}

	nothrow(): this {
		return this.#change((spec) => {
			spec.nothrow = true;
		});
	}

	quiet(): this {
		return this.#change((spec) => {
			spec.quiet = true;
		});
	}
}

function uploadCommand(path: string, mode: number): string {
	const dir = dirname(path);
	const next = quotePath(`${path}.next`);
	return [
		`mkdir -p ${quotePath(dir)}`,
		`(umask 077 && cat > ${next})`,
		`chmod ${mode.toString(8).padStart(4, "0")} ${next}`,
		`mv -f ${next} ${quotePath(path)}`,
	].join(" && ");
}

/**
 * Open a session to `target` (anything `ssh` accepts: `user@host`, a host
 * alias from `~/.ssh/config`). Nothing connects until the first command.
 */
export async function ssh(ctx: SshContext, target: string, options: SshOptions = {}): Promise<SshSession> {
	// ssh would read a leading "-" as an option (`-oProxyCommand=...` runs a
	// local command), so a target from input could run code on this machine.
	if (target === "" || target.startsWith("-")) {
		throw new Error(`ssh: "${target}" is not a host: a target must not be empty or start with "-"`);
	}
	if (ctx.signal.aborted) {
		throw new Error(`ssh ${target}: not opened: the task was aborted`);
	}
	const windows = process.platform === "win32";
	if (windows && options.multiplex === true) {
		throw new Error(
			"ssh: multiplex: true needs connection sharing (ControlMaster), which Windows OpenSSH does not have. Drop the option: on Windows each command opens its own connection.",
		);
	}
	const multiplexed = options.multiplex ?? !windows;
	const userArgs = options.args ?? [];
	// A short socket name keeps the path under the ~104-byte Unix socket limit (macOS temp dirs are long).
	const socketDir = multiplexed ? await mkdtemp(join(tmpdir(), "dun-ssh-")) : undefined;
	const control =
		socketDir === undefined
			? []
			: [
					"-o",
					"ControlMaster=auto",
					"-o",
					`ControlPath=${join(socketDir, "s")}`,
					"-o",
					`ControlPersist=${PERSIST_SECONDS}`,
				];
	const conn: Connection = {
		target,
		label: options.label ?? target.replace(/^.*@/, ""),
		args: [
			...control,
			...userArgs,
			target,
		],
		signal: ctx.signal,
	};

	let closing: Promise<void> | undefined;
	const close = (): Promise<void> => {
		closing ??= (async () => {
			ctx.signal.removeEventListener("abort", onAbort);
			if (socketDir === undefined) {
				return;
			}
			if (existsSync(join(socketDir, "s"))) {
				const proc = Bun.spawn(
					[
						...sshProgram(),
						...control,
						...userArgs,
						"-O",
						"exit",
						target,
					],
					{
						env: {
							...process.env,
						},
						stdin: "ignore",
						stdout: "ignore",
						stderr: "ignore",
					},
				);
				await proc.exited;
			}
			await rm(socketDir, {
				recursive: true,
				force: true,
			});
		})();
		return closing;
	};
	const onAbort = (): void => {
		void close();
	};
	ctx.signal.addEventListener("abort", onAbort, {
		once: true,
	});

	const shell: RemoteShell = (strings, ...values) =>
		new RemoteCommandPromise(conn, buildRemoteCommand(strings, values));

	return {
		target,
		args: conn.args,
		multiplexed,
		$: shell,
		upload: async (path, content, uploadOptions = {}) => {
			const mode = uploadOptions.mode ?? 0o600;
			if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) {
				throw new Error(`ssh ${target}: upload mode must be a file mode like 0o600, got ${String(mode)}`);
			}
			const result = await runRemote(conn, {
				command: uploadCommand(path, mode),
				cwd: undefined,
				stdin: content,
				tty: false,
				nothrow: true,
				quiet: true,
			});
			if (result.exitCode !== 0) {
				const reason = result.stderr.trim();
				throw new Error(
					`ssh ${target}: upload to ${path} failed with code ${result.exitCode}${reason === "" ? "" : `: ${reason}`}`,
				);
			}
		},
		close,
		[Symbol.asyncDispose]: close,
	};
}
