/**
 * Child process lifecycle: a cooperative stop first, then a tree kill.
 *
 * There is no cross-platform tree-kill primitive in Bun. Piped children are
 * spawned detached on POSIX (their own process group) and killed with
 * kill(-pid); Windows uses `taskkill /T /F`, which walks the tree by parent
 * pid.
 *
 * The cooperative step depends on the child: a function-task worker gets an
 * IPC `abort` (its `ctx.signal` fires), a command or script gets SIGTERM
 * (its whole group on POSIX). Windows has no SIGTERM for console programs,
 * so a command there goes straight to the tree kill. After the grace period
 * the tree is killed; on POSIX the group is swept once more after the leader
 * exits, so a grandchild that outlived its parent is not left behind.
 */

import { readFileSync } from "node:fs";
import { uptime } from "node:os";
import type { Subprocess } from "bun";
import { debugLog } from "~/core/logger";

export const GRACE_MS = 5000;

const IS_WINDOWS = process.platform === "win32";

export interface ChildTraits {
	/** The child answers an IPC `abort` (a function-task worker). */
	ipc: boolean;
	/** The child leads its own process group (piped profile on POSIX). */
	group: boolean;
}

export interface ManagedChild {
	name: string;
	proc: Subprocess;
	traits: ChildTraits;
}

export class Lifecycle {
	readonly #children = new Set<ManagedChild>();
	readonly #traits = new WeakMap<Subprocess, ChildTraits>();
	readonly #aborter = new AbortController();
	#shuttingDown = false;
	#interrupted = false;

	get shuttingDown(): boolean {
		return this.#shuttingDown;
	}

	/** Set by `halt()`: the run was interrupted from the terminal. */
	get interrupted(): boolean {
		return this.#interrupted;
	}

	/** Aborted the moment shutdown/killAll begins — cancels retry delays etc. */
	get signal(): AbortSignal {
		return this.#aborter.signal;
	}

	track(name: string, proc: Subprocess, traits: ChildTraits): void {
		const child: ManagedChild = {
			name,
			proc,
			traits,
		};
		this.#children.add(child);
		this.#traits.set(proc, traits);
		proc.exited.finally(() => this.#children.delete(child));
	}

	/** Stop one child cooperatively; escalate to a tree kill after grace. */
	async stop(proc: Subprocess, graceMs = GRACE_MS): Promise<void> {
		await stopChild(
			proc,
			this.#traits.get(proc) ?? {
				ipc: false,
				group: false,
			},
			graceMs,
		);
	}

	/** Graceful stop of every tracked child (used on Ctrl-C / fail-fast). */
	async shutdown(graceMs = GRACE_MS): Promise<void> {
		this.#shuttingDown = true;
		this.#aborter.abort();
		await Promise.all(
			[
				...this.#children,
			].map((child) => stopChild(child.proc, child.traits, graceMs)),
		);
	}

	/**
	 * Start no more tasks and cancel retry delays, but leave running children
	 * alone (a foreground Ctrl-C: the terminal already signalled them).
	 */
	halt(): void {
		this.#interrupted = true;
		this.#shuttingDown = true;
		this.#aborter.abort();
	}

	/** Immediate, non-cooperative kill of everything (second Ctrl-C). */
	killAll(): void {
		this.#shuttingDown = true;
		this.#aborter.abort();
		for (const child of this.#children) {
			void killTree(child.proc, child.traits.group);
		}
	}
}

function running(proc: Subprocess): boolean {
	return proc.exitCode === null && proc.signalCode === null;
}

/** Signal a POSIX process group; false when there is none left. */
function signalGroup(pid: number, signal: NodeJS.Signals): boolean {
	try {
		process.kill(-pid, signal);
		return true;
	} catch {
		return false;
	}
}

/** Resolve when `proc` exits or after `ms`, whichever is first; true when it exited. */
async function exitedWithin(proc: Subprocess, ms: number): Promise<boolean> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<false>((resolve) => {
		timer = setTimeout(() => resolve(false), ms);
	});
	const winner = await Promise.race([
		proc.exited.then(() => true as const),
		timeout,
	]);
	clearTimeout(timer);
	return winner;
}

/** The cooperative step for one child; false when there is none (go straight to the kill). */
function askToStop(proc: Subprocess, traits: ChildTraits): boolean {
	if (traits.ipc) {
		try {
			proc.send({
				type: "abort",
			});
			return true;
		} catch {
			// IPC gone — fall through to a signal.
		}
	}
	if (IS_WINDOWS) {
		return false;
	}
	if (traits.group && signalGroup(proc.pid, "SIGTERM")) {
		return true;
	}
	proc.kill("SIGTERM");
	return true;
}

export async function stopChild(proc: Subprocess, traits: ChildTraits, graceMs = GRACE_MS): Promise<void> {
	if (!running(proc)) {
		sweepGroup(proc, traits.group);
		return;
	}
	if (askToStop(proc, traits) && (await exitedWithin(proc, graceMs))) {
		sweepGroup(proc, traits.group);
		return;
	}
	await killTree(proc, traits.group);
}

/** POSIX: SIGKILL whatever is left in a finished child's group (a grandchild that outlived it). */
function sweepGroup(proc: Subprocess, group: boolean): void {
	if (group && !IS_WINDOWS) {
		signalGroup(proc.pid, "SIGKILL");
	}
}

/** Kill a process and everything it started: `taskkill /T /F` on Windows, the process group on POSIX. */
export async function killTree(proc: Subprocess, group = true): Promise<void> {
	if (!running(proc)) {
		sweepGroup(proc, group);
		return;
	}
	debugLog("killTree", proc.pid);
	if (IS_WINDOWS) {
		await taskkill(proc.pid);
		// taskkill can race with processes spawned mid-walk — retry once.
		if (running(proc)) {
			await taskkill(proc.pid);
		}
	} else if (!(group && signalGroup(proc.pid, "SIGKILL"))) {
		proc.kill("SIGKILL");
	}
	await exitedWithin(proc, 1000);
	sweepGroup(proc, group);
}

async function taskkill(pid: number): Promise<void> {
	const killer = Bun.spawn(
		[
			"taskkill",
			"/T",
			"/F",
			"/PID",
			String(pid),
		],
		{
			stdout: "ignore",
			stderr: "ignore",
		},
	);
	await killer.exited;
}

/** Whether a pid names a live process (EPERM: it exists, just not ours to signal). */
export function pidAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * Kill a process tree known only by pid (`dobun bg stop`): `taskkill /T /F`
 * on Windows; on POSIX SIGKILL to its process group, else to the pid.
 */
export async function killPidTree(pid: number): Promise<void> {
	if (IS_WINDOWS) {
		await taskkill(pid);
		return;
	}
	if (!signalGroup(pid, "SIGKILL")) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// already gone
		}
	}
}

/** What a pid file records about the process it names. */
export interface PidRecord {
	pid: number;
	/** When the record was written (ms since the epoch). */
	startedAt: number;
	/** Arguments after the entry script, as spawned. */
	argv: readonly string[];
	/** The entry script the process was started with. */
	entry?: string;
}

/** Clock slack between the boot time derived from uptime and a record's timestamp. */
const BOOT_SLACK_MS = 5000;

/** When the machine last booted, in ms since the epoch. */
export function bootTime(): number {
	return Date.now() - uptime() * 1000;
}

/** The command line of a live process, or undefined when it cannot be read (Windows, or the process is gone). */
export function commandLineOf(pid: number): string | undefined {
	if (process.platform === "win32") {
		return undefined;
	}
	if (process.platform === "linux") {
		try {
			return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ").trim();
		} catch {
			return undefined;
		}
	}
	try {
		const ps = Bun.spawnSync(
			[
				"ps",
				"-o",
				"command=",
				"-p",
				String(pid),
			],
			{
				stdout: "pipe",
				stderr: "ignore",
			},
		);
		const text = ps.stdout.toString().trim();
		return ps.exitCode === 0 && text !== "" ? text : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Whether a pid record (a `dobun bg` state file) still describes the run it was written for. Its pid
 * must be alive and the record newer than the last boot; on POSIX the live
 * process's command line must also hold the recorded entry and arguments,
 * so a pid the OS reused for another program is not mistaken for the run.
 */
export function recordLive(
	state: PidRecord,
	commandLine: (pid: number) => string | undefined = commandLineOf,
	booted: number = bootTime(),
): boolean {
	if (!pidAlive(state.pid)) {
		return false;
	}
	if (state.startedAt + BOOT_SLACK_MS < booted) {
		return false;
	}
	if (process.platform === "win32") {
		return true;
	}
	const line = commandLine(state.pid);
	if (line === undefined) {
		return false;
	}
	return [
		...(state.entry !== undefined
			? [
					state.entry,
				]
			: []),
		...state.argv,
	].every((word) => line.includes(word));
}

/** POSIX children of the piped profile get their own process group so kill(-pid) reaches the tree. */
export function spawnDetachedFlag(): boolean {
	return !IS_WINDOWS;
}
