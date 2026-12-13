/**
 * `dobun usage [task] [--since 30d] [--all] [--json]`.
 *
 * Which tasks are never used: every task in do.ts with its run count and
 * last run, never-run tasks set apart. Reads only dobun's own run log
 * (`.dobun/usage.jsonl`, written by every run) — never shell history or any
 * other file. Never runs a task.
 */

import { loadProjectFromCwd } from "~/cli/load";
import type { Command, GlobalFlags } from "~/cli/parse";
import { resolveRequested, resolveWords } from "~/cli/plan";
import { parseSince, renderTaskUsage, renderUsage } from "~/cli/usage-render";
import { DobunError, EXIT } from "~/core/errors";
import type { Project, Task } from "~/core/model";
import { markSeen, readUsageLog } from "~/core/usage";
import type { UsageReport } from "~/core/usage-report";
import { analyzeUsage } from "~/core/usage-report";

type UsageCommand = Extract<
	Command,
	{
		kind: "usage";
	}
>;

export function buildUsageReport(
	project: Project,
	options: {
		since?: number;
		now?: number;
	} = {},
): UsageReport {
	markSeen(project);
	const log = readUsageLog(project.rootDir);
	return analyzeUsage({
		project,
		starts: log.starts,
		ends: log.ends,
		seen: log.seen,
		...(options.since !== undefined
			? {
					since: options.since,
				}
			: {}),
		now: options.now ?? Date.now(),
	});
}

/** The one task `dobun usage <words>` names. */
function targetTask(project: Project, words: readonly string[]): Task {
	const resolved = resolveWords(project, words, []);
	if ("namespace" in resolved) {
		throw new DobunError("usage", `"${resolved.namespace}" is a namespace — name one of its tasks.`);
	}
	const tasks = resolveRequested(project, resolved.names);
	if (tasks.length !== 1) {
		throw new DobunError(
			"usage",
			`"${words.join(" ")}" matches ${tasks.length} tasks (${tasks.map((t) => t.name).join(", ")}) — name one.`,
		);
	}
	return tasks[0] as Task;
}

export async function usageCommand(command: UsageCommand, flags: GlobalFlags): Promise<number> {
	const project = await loadProjectFromCwd(flags.filter);
	const since = command.since !== undefined ? parseSince(command.since) : undefined;
	const target = command.task.length > 0 ? targetTask(project, command.task) : undefined;
	const report = buildUsageReport(
		project,
		since !== undefined
			? {
					since,
				}
			: {},
	);
	const task = target === undefined ? undefined : report.tasks.find((t) => t.name === target.name);
	if (target !== undefined && task === undefined) {
		throw new DobunError("usage", `"${target.name}" is a git hook's task — dobun usage counts hooks in the report.`);
	}
	if (flags.json) {
		console.log(JSON.stringify(task ?? report, null, 2));
		return EXIT.ok;
	}
	console.log(task === undefined ? renderUsage(report, command.all) : renderTaskUsage(report, task));
	return EXIT.ok;
}
