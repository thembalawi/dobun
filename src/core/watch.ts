/**
 * File watching: fs.watch({recursive}) on static glob roots with an 80ms
 * trailing debounce and change coalescing. DOBUN_WATCH_POLL=1 (or an
 * fs.watch failure) switches to a 500ms mtime poller — the escape hatch for
 * Docker volumes, NFS, and other event-less filesystems.
 *
 * Both backends see the same files as the cache: every batch reads the git
 * file list again (`invalidateFileLists`), and a changed path counts only
 * when `expand` lists it for some target now or listed it before (a delete).
 * A change inside an ignored build directory therefore never re-runs a task
 * whose fingerprint would not see it.
 */

import { type FSWatcher, watch as fsWatch, statSync } from "node:fs";
import { join } from "node:path";
import { expand, invalidateFileLists } from "~/core/globs";
import { STATE_DIR } from "~/core/identity";
import { debugLog } from "~/core/logger";

export const DEBOUNCE_MS = 80;
export const POLL_MS = 500;

const IGNORED = [
	"node_modules",
	".git",
	STATE_DIR,
];

export interface Watcher {
	close(): void;
}

export interface WatchTarget {
	/** Absolute directory the fs backend observes (narrowed static root). */
	root: string;
	/** Base directory the patterns are relative to (the task cwd). */
	base: string;
	/** Glob patterns (relative to base) used by the poll fallback. */
	patterns: readonly string[];
}

function ignored(path: string): boolean {
	const normalized = path.replaceAll("\\", "/");
	return IGNORED.some((part) => normalized.includes(`/${part}/`) || normalized.startsWith(`${part}/`));
}

/** Absolute, forward-slash paths of every file the targets' patterns select now. */
async function fileSetOf(targets: readonly WatchTarget[]): Promise<Set<string>> {
	const files = new Set<string>();
	for (const target of targets) {
		try {
			for (const rel of await expand(target.patterns, target.base)) {
				files.add(join(target.base, rel).replaceAll("\\", "/"));
			}
		} catch (error) {
			debugLog("watch: expand failed for", target.base, error);
		}
	}
	return files;
}

/**
 * Pass on only the changed paths in the targets' file set, now or before.
 * A directory event counts when it holds such a file (a folder rename or
 * delete), and a bare root event (no filename) always counts.
 */
function inFileSet(
	targets: readonly WatchTarget[],
	onBatch: (paths: Set<string>) => void,
): (paths: Set<string>) => void {
	const roots = new Set(
		targets.flatMap((t) => [
			t.root.replaceAll("\\", "/"),
			t.base.replaceAll("\\", "/"),
		]),
	);
	let known = fileSetOf(targets);
	let chain: Promise<void> = known.then(() => {});
	return (paths) => {
		chain = chain.then(async () => {
			const before = await known;
			invalidateFileLists();
			const now = await fileSetOf(targets);
			known = Promise.resolve(now);
			const kept = new Set<string>();
			for (const path of paths) {
				const dir = `${path}/`;
				const holds = (set: Set<string>): boolean => {
					for (const file of set) {
						if (file.startsWith(dir)) {
							return true;
						}
					}
					return false;
				};
				if (roots.has(path) || now.has(path) || before.has(path) || holds(now) || holds(before)) {
					kept.add(path);
				}
			}
			if (kept.size > 0) {
				onBatch(kept);
			}
		});
		chain = chain.catch((error: unknown) => {
			debugLog("watch: filtering a batch failed:", error);
		});
	};
}

/**
 * Watch the targets; `onBatch` receives coalesced absolute paths. Falls back
 * to polling when fs.watch is unavailable or DOBUN_WATCH_POLL=1.
 */
export function startWatcher(targets: readonly WatchTarget[], onBatch: (paths: Set<string>) => void): Watcher {
	if (process.env.DOBUN_WATCH_POLL === "1") {
		return startPoller(targets, onBatch);
	}
	try {
		return startFsWatcher(targets, inFileSet(targets, onBatch));
	} catch (error) {
		debugLog("fs.watch failed, falling back to polling:", error);
		return startPoller(targets, onBatch);
	}
}

function startFsWatcher(targets: readonly WatchTarget[], onBatch: (paths: Set<string>) => void): Watcher {
	const pending = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const flush = (): void => {
		timer = undefined;
		if (pending.size > 0) {
			const batch = new Set(pending);
			pending.clear();
			onBatch(batch);
		}
	};

	const watchers: FSWatcher[] = [];
	let closed = false;
	let fallback: Watcher | undefined;
	const closeFsWatchers = (): void => {
		clearTimeout(timer);
		for (const watcher of watchers) {
			watcher.close();
		}
		watchers.length = 0;
	};
	// Async watcher errors (EPERM when a watched dir is deleted on Windows,
	// EMFILE, ...) must not crash the session — close the fs backend cleanly
	// and hand over to the poller.
	const onWatcherError = (error: unknown): void => {
		if (closed || fallback !== undefined) {
			return;
		}
		debugLog("fs.watch error, switching to polling:", error);
		closeFsWatchers();
		fallback = startPoller(targets, onBatch);
	};

	try {
		for (const target of targets) {
			const watcher = fsWatch(
				target.root,
				{
					recursive: true,
				},
				(_event, filename) => {
					// A null filename means "something changed" — flag the root itself.
					const abs = filename === null ? target.root : join(target.root, filename.toString());
					if (ignored(abs)) {
						return;
					}
					pending.add(abs.replaceAll("\\", "/"));
					clearTimeout(timer);
					timer = setTimeout(flush, DEBOUNCE_MS);
				},
			);
			watcher.on("error", onWatcherError);
			watchers.push(watcher);
		}
	} catch (error) {
		// Partial failure: close what we opened, then let startWatcher's catch
		// fall back to a single poller (never both backends at once).
		closeFsWatchers();
		throw error;
	}
	return {
		close: () => {
			closed = true;
			closeFsWatchers();
			fallback?.close();
		},
	};
}

function startPoller(targets: readonly WatchTarget[], onBatch: (paths: Set<string>) => void): Watcher {
	let closed = false;
	const known = new Map<string, number>();
	let primed = false;

	const scan = async (): Promise<void> => {
		const changed = new Set<string>();
		const seen = new Set<string>();
		// One failing glob expansion (transient FS error) must not silently kill
		// the whole poll loop — but an incomplete `seen` set also must not be
		// mistaken for mass deletion, so the deletion sweep is skipped that tick.
		let sweepSafe = true;
		// New untracked files and .gitignore edits must show up on this tick.
		invalidateFileLists();
		for (const target of targets) {
			let expanded: string[];
			try {
				expanded = await expand(target.patterns, target.base);
			} catch (error) {
				debugLog("poll: expand failed for", target.base, error);
				sweepSafe = false;
				continue;
			}
			for (const rel of expanded) {
				const abs = join(target.base, rel).replaceAll("\\", "/");
				if (ignored(abs)) {
					continue;
				}
				seen.add(abs);
				let mtime: number;
				try {
					mtime = statSync(abs).mtimeMs;
				} catch {
					continue;
				}
				const prior = known.get(abs);
				if (prior === undefined || prior !== mtime) {
					known.set(abs, mtime);
					if (primed) {
						changed.add(abs);
					}
				}
			}
		}
		if (sweepSafe) {
			for (const path of known.keys()) {
				if (!seen.has(path)) {
					known.delete(path);
					if (primed) {
						changed.add(path); // deletion
					}
				}
			}
		}
		primed = true;
		if (changed.size > 0 && !closed) {
			onBatch(changed);
		}
	};

	// Clearable timer, never Bun.sleep: close() must be able to cancel the
	// wait so shutdown isn't held up to POLL_MS by a pending sleep.
	let pollTimer: ReturnType<typeof setTimeout> | undefined;
	let wake: (() => void) | undefined;
	const loop = async (): Promise<void> => {
		while (!closed) {
			await scan();
			if (closed) {
				break;
			}
			await new Promise<void>((resolve) => {
				wake = resolve;
				pollTimer = setTimeout(resolve, POLL_MS);
			});
			clearTimeout(pollTimer);
			wake = undefined;
		}
	};
	void loop().catch((error) => {
		debugLog("poll loop crashed:", error);
	});
	return {
		close: () => {
			closed = true;
			clearTimeout(pollTimer);
			wake?.();
		},
	};
}
