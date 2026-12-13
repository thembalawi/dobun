/**
 * `dobun usage` analysis — pure: dobun's own run log and the project in, a
 * report out. Its job is to show which tasks are never used.
 *
 * Every task defined in the project is listed with how often it ran, how it
 * was asked for, and when it last ran. A task "ran" when a recorded run
 * planned it: asked for by name, or pulled in as a dependency or step. A
 * task no recorded run planned is never run. Nothing else is read: no shell
 * history, no other files.
 */

import type { Project, TaskKind } from "~/core/model";
import type { UsageEnd, UsageStart } from "~/core/usage";

/** Tracking younger than this is too short to call a task unused with confidence. */
export const YOUNG_MS = 14 * 24 * 60 * 60 * 1000;

export interface UsageInput {
	project: Project;
	starts: readonly UsageStart[];
	ends: ReadonlyMap<string, UsageEnd>;
	/** When each task / `task --flag` / `mode:name` was first seen (epoch ms). */
	seen: Readonly<Record<string, number>>;
	/** Only count runs at or after this time (epoch ms). */
	since?: number;
	now: number;
}

export interface FlagUsage {
	flag: string;
	/** Runs that passed the flag. */
	given: number;
	/** Runs of the task asked for on its own since the flag first appeared. */
	runs: number;
	/** Counts per value, for flags with choices (the only values the log keeps). */
	values?: Record<string, number>;
}

export interface TaskUsage {
	name: string;
	kind: TaskKind;
	group?: string;
	desc?: string;
	/** Recorded runs that planned this task, however it got there. */
	runs: number;
	/** Asked for by name by a person. */
	you: number;
	/** Asked for by name by an agent (AI_AGENT, CLAUDECODE, ...). */
	agent: number;
	/** Run by a git hook. */
	hook: number;
	/** Planned without being asked for: a dep, a step, a nested dobun run. */
	dep: number;
	/** No recorded run planned it. */
	neverRun: boolean;
	last?: number;
	/** Average time of the runs that did work (cache hits excluded). */
	avgMs?: number;
	fails: number;
	service: boolean;
	/** When dobun first saw the task in do.ts. */
	firstSeen?: number;
	flags: FlagUsage[];
}

export interface UsageReport {
	since?: number;
	now: number;
	/** Recorded runs in the window. */
	runs: number;
	/** First recorded run in the window. */
	firstRun?: number;
	/** When tracking started (oldest first-seen mark). */
	trackedSince?: number;
	/** Every task, most runs first; never-run tasks last, by name. */
	tasks: TaskUsage[];
	modes: {
		name: string;
		runs: number;
	}[];
	hooks: {
		name: string;
		runs: number;
	}[];
}

function bump(map: Map<string, number>, key: string, by = 1): void {
	map.set(key, (map.get(key) ?? 0) + by);
}

export function analyzeUsage(input: UsageInput): UsageReport {
	const { project, since } = input;
	const starts = input.starts.filter((s) => since === undefined || s.t >= since);

	const runs = new Map<string, number>();
	const you = new Map<string, number>();
	const agent = new Map<string, number>();
	const hook = new Map<string, number>();
	const dep = new Map<string, number>();
	const last = new Map<string, number>();
	const fails = new Map<string, number>();
	const time = new Map<
		string,
		{
			total: number;
			count: number;
		}
	>();
	/** Start times of runs that asked for one task on its own (the only runs that record flags). */
	const alone = new Map<string, number[]>();
	const given = new Map<string, Map<string, number>>();
	const values = new Map<string, Map<string, number>>();
	const modeRuns = new Map<string, number>();
	const hookRuns = new Map<string, number>();

	for (const start of starts) {
		const asked = new Set(start.tasks);
		for (const name of start.tasks) {
			if (start.via === "hook") {
				bump(hook, name);
			} else if (start.via === "nested") {
				bump(dep, name);
			} else if (start.agent !== undefined) {
				bump(agent, name);
			} else {
				bump(you, name);
			}
		}
		for (const name of new Set(start.ran)) {
			bump(runs, name);
			if (!asked.has(name)) {
				bump(dep, name);
			}
			if (start.t > (last.get(name) ?? 0)) {
				last.set(name, start.t);
			}
		}
		if (start.mode !== undefined) {
			bump(modeRuns, start.mode);
		}
		if (start.hook !== undefined) {
			bump(hookRuns, start.hook);
		}
		if (start.tasks.length === 1 && start.via !== "hook" && start.via !== "nested") {
			const name = start.tasks[0] as string;
			alone.set(name, [
				...(alone.get(name) ?? []),
				start.t,
			]);
			let counts = given.get(name);
			if (counts === undefined) {
				counts = new Map();
				given.set(name, counts);
			}
			for (const token of start.flags ?? []) {
				const eq = token.indexOf("=");
				const flag = eq === -1 ? token : token.slice(0, eq);
				bump(counts, flag);
				if (eq !== -1) {
					const key = `${name} --${flag}`;
					let seenValues = values.get(key);
					if (seenValues === undefined) {
						seenValues = new Map();
						values.set(key, seenValues);
					}
					bump(seenValues, token.slice(eq + 1));
				}
			}
		}
		const end = input.ends.get(start.id);
		for (const [name, ms] of Object.entries(end?.ms ?? {})) {
			const entry = time.get(name) ?? {
				total: 0,
				count: 0,
			};
			entry.total += ms;
			entry.count++;
			time.set(name, entry);
		}
		for (const name of end?.failed ?? []) {
			bump(fails, name);
		}
	}

	const tasks: TaskUsage[] = [];
	for (const task of project.tasks.values()) {
		if (task.kind === "hook") {
			continue;
		}
		const asked = alone.get(task.name) ?? [];
		const flags: FlagUsage[] = Object.entries(task.args).map(([flag, def]) => {
			const added = input.seen[`${task.name} --${flag}`] ?? 0;
			const usage: FlagUsage = {
				flag,
				given: given.get(task.name)?.get(flag) ?? 0,
				runs: asked.filter((t) => t >= added).length,
			};
			if (def.choices !== undefined) {
				usage.values = Object.fromEntries(values.get(`${task.name} --${flag}`) ?? []);
			}
			return usage;
		});
		const timing = time.get(task.name);
		const count = runs.get(task.name) ?? 0;
		const firstSeen = input.seen[task.name];
		tasks.push({
			name: task.name,
			kind: task.kind,
			...(task.group !== undefined
				? {
						group: task.group,
					}
				: {}),
			...(task.desc !== undefined
				? {
						desc: task.desc,
					}
				: {}),
			runs: count,
			you: you.get(task.name) ?? 0,
			agent: agent.get(task.name) ?? 0,
			hook: hook.get(task.name) ?? 0,
			dep: dep.get(task.name) ?? 0,
			neverRun: count === 0,
			...(last.has(task.name)
				? {
						last: last.get(task.name),
					}
				: {}),
			...(timing !== undefined && timing.count > 0
				? {
						avgMs: Math.round(timing.total / timing.count),
					}
				: {}),
			fails: fails.get(task.name) ?? 0,
			service: task.persistent,
			...(firstSeen !== undefined
				? {
						firstSeen,
					}
				: {}),
			flags,
		});
	}
	tasks.sort((a, b) => b.runs - a.runs || (b.last ?? 0) - (a.last ?? 0) || a.name.localeCompare(b.name));

	const seenTimes = Object.values(input.seen);
	return {
		...(since !== undefined
			? {
					since,
				}
			: {}),
		now: input.now,
		runs: starts.length,
		...(starts.length > 0
			? {
					firstRun: Math.min(...starts.map((s) => s.t)),
				}
			: {}),
		...(seenTimes.length > 0
			? {
					trackedSince: Math.min(...seenTimes),
				}
			: {}),
		tasks,
		modes: project.modes.map((name) => ({
			name,
			runs: modeRuns.get(name) ?? 0,
		})),
		hooks: [
			...project.hooks.keys(),
		].map((name) => ({
			name,
			runs: hookRuns.get(name) ?? 0,
		})),
	};
}
