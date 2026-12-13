/**
 * `dobun usage` output: the report and one task's view, plus the --since
 * parser. Kept apart from the command so it can be unit-tested without
 * loading the run planner.
 */

import { DobunError } from "~/core/errors";
import { bold, dim, yellow } from "~/core/logger";
import type { TaskUsage, UsageReport } from "~/core/usage-report";
import { YOUNG_MS } from "~/core/usage-report";

const DAY = 24 * 60 * 60 * 1000;

/** `30d`, `2w`, `12h` or a date (`2026-10-01`) -> epoch ms. */
export function parseSince(value: string, now = Date.now()): number {
	const relative = /^(\d+)([hdw])$/.exec(value);
	if (relative !== null) {
		const unit = {
			h: 60 * 60 * 1000,
			d: DAY,
			w: 7 * DAY,
		}[relative[2] as "h" | "d" | "w"];
		return now - Number(relative[1]) * unit;
	}
	const date = Date.parse(value);
	if (/^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(date)) {
		return date;
	}
	throw new DobunError("usage", `--since "${value}": use a span like 30d, 2w, 12h, or a date like 2026-10-01.`);
}

function day(t: number, now: number): string {
	const date = new Date(t);
	const sameYear = date.getFullYear() === new Date(now).getFullYear();
	return date.toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		...(sameYear
			? {}
			: {
					year: "numeric",
				}),
	});
}

export function ago(t: number, now: number): string {
	const s = Math.max(0, now - t) / 1000;
	if (s < 60) {
		return "just now";
	}
	if (s < 3600) {
		return `${Math.floor(s / 60)}m ago`;
	}
	if (s < 86_400) {
		return `${Math.floor(s / 3600)}h ago`;
	}
	const days = Math.floor(s / 86_400);
	return days < 30 ? `${days}d ago` : day(t, now);
}

export function duration(ms: number): string {
	if (ms < 1000) {
		return `${ms}ms`;
	}
	if (ms < 60_000) {
		return `${(ms / 1000).toFixed(1)}s`;
	}
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.round((ms % 60_000) / 1000);
	return minutes < 60 ? `${minutes}m ${seconds}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const num = (n: number): string => (n === 0 ? "-" : String(n));

function table(rows: string[][], align: ("l" | "r")[]): string[] {
	const widths = align.map((_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
	return rows.map((row) =>
		row
			.map((cell, i) => (align[i] === "r" ? cell.padStart(widths[i] as number) : cell.padEnd(widths[i] as number)))
			.join("  ")
			.trimEnd(),
	);
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** A workspace member's task (`pkg#script`). */
const isMember = (task: TaskUsage): boolean => task.name.includes("#");

function header(report: UsageReport): string {
	const parts: string[] = [];
	if (report.runs === 0) {
		parts.push("no runs recorded yet — dobun records every run from now on (.dobun/usage.jsonl)");
	} else {
		parts.push(`${plural(report.runs, "run")} recorded since ${day(report.firstRun as number, report.now)}`);
	}
	if (report.since !== undefined) {
		parts.push(`window: since ${day(report.since, report.now)}`);
	}
	return dim(parts.join(" · "));
}

/** Note on a never-run task that was added after tracking began: it has had less time. */
function addedNote(report: UsageReport, task: TaskUsage): string {
	const { now, trackedSince } = report;
	return task.firstSeen !== undefined
		&& trackedSince !== undefined
		&& task.firstSeen - trackedSince > DAY
		&& now - task.firstSeen < YOUNG_MS
		? `added ${ago(task.firstSeen, now)}`
		: "";
}

export function renderUsage(report: UsageReport, all: boolean): string {
	const { now } = report;
	const lines: string[] = [
		header(report),
	];

	const ran = report.tasks.filter((t) => !t.neverRun);
	if (ran.length > 0) {
		lines.push("", bold(`ran — ${ran.length} of ${plural(report.tasks.length, "task")}`));
		const rendered = table(
			[
				[
					"",
					"runs",
					"last",
					"avg",
					"fails",
				],
				...ran.map((t) => [
					t.name,
					String(t.runs),
					t.last !== undefined ? ago(t.last, now) : "-",
					t.service ? "service" : t.avgMs !== undefined ? duration(t.avgMs) : "-",
					num(t.fails),
				]),
			],
			[
				"l",
				"r",
				"r",
				"r",
				"r",
			],
		);
		lines.push(dim(`  ${rendered[0]}`), ...rendered.slice(1).map((r) => `  ${r}`));
	}

	const never = report.tasks.filter((t) => t.neverRun).sort((a, b) => a.name.localeCompare(b.name));
	const listed = all ? never : never.filter((t) => !isMember(t));
	const folded = all ? [] : never.filter(isMember);
	if (never.length > 0) {
		lines.push(
			"",
			yellow(
				bold(
					`never run — ${never.length} of ${plural(report.tasks.length, "task")}${report.since !== undefined ? " in this window" : ""}`,
				),
			),
		);
		const rows = listed.map((t) => [
			t.name,
			t.kind === "script" ? "package.json" : (t.group ?? ""),
			addedNote(report, t),
		]);
		for (const row of table(rows, [
			"l",
			"l",
			"l",
		])) {
			lines.push(`  ${yellow("○")} ${row}`);
		}
		if (folded.length > 0) {
			const byPkg = new Map<string, string[]>();
			for (const t of folded) {
				const [pkg, local] = t.name.split("#") as [
					string,
					string,
				];
				byPkg.set(pkg, [
					...(byPkg.get(pkg) ?? []),
					local,
				]);
			}
			lines.push(dim(`  workspace scripts (turbo, bun --filter or a container may still run them):`));
			for (const [pkg, names] of byPkg) {
				lines.push(`  ${yellow("○")} ${pkg}: ${names.join(", ")}`);
			}
		}
	} else if (report.tasks.length > 0) {
		lines.push("", "every task has run at least once");
	}

	const counts: string[] = [];
	if (report.modes.length > 0 && report.runs > 0) {
		counts.push(`${bold("modes")}  ${report.modes.map((m) => `${m.name} ${m.runs}`).join(dim(" · "))}`);
	}
	if (report.hooks.length > 0) {
		counts.push(`${bold("hooks")}  ${report.hooks.map((h) => `${h.name} ${h.runs}`).join(dim(" · "))}`);
	}
	if (counts.length > 0) {
		lines.push("", ...counts);
	}

	const age = report.trackedSince === undefined ? 0 : now - report.trackedSince;
	if (never.length > 0 && age < YOUNG_MS) {
		lines.push(
			"",
			yellow(
				`tracking started ${report.trackedSince === undefined ? "now" : ago(report.trackedSince, now)}: give it a couple of weeks before deleting a task for never running.`,
			),
		);
	}
	lines.push("", dim("one task: dobun usage <task> · a window: --since 30d · for scripts and agents: --json"));
	return lines.join("\n");
}

export function renderTaskUsage(report: UsageReport, task: TaskUsage): string {
	const { now } = report;
	const lines = [
		`${bold(task.name)}${task.desc !== undefined ? dim(` — ${task.desc}`) : ""}`,
		header(report),
		"",
	];
	const row = (label: string, value: string): void => {
		lines.push(`  ${dim(label.padEnd(10))}${value}`);
	};
	if (task.neverRun) {
		const added = addedNote(report, task);
		row("runs", yellow(`never run${added !== "" ? ` (${added})` : ""}`));
	} else {
		const runs: string[] = [
			plural(task.runs, "run"),
		];
		if (task.last !== undefined) {
			runs.push(`last ${ago(task.last, now)}`);
		}
		if (task.avgMs !== undefined) {
			runs.push(`avg ${duration(task.avgMs)}`);
		}
		if (task.fails > 0) {
			runs.push(`${task.fails} failed`);
		}
		row("runs", runs.join(" · "));
		row("asked by", `you ${task.you} · agents ${task.agent} · hooks ${task.hook} · as a dependency ${task.dep}`);
	}
	if (task.firstSeen !== undefined) {
		row("tracked", `since ${day(task.firstSeen, now)}`);
	}
	if (task.flags.length > 0) {
		lines.push("", `  ${dim("flags")}`);
		const rows = task.flags.map((f) => {
			const values =
				f.values === undefined
					? ""
					: Object.entries(f.values)
							.sort((a, b) => b[1] - a[1])
							.map(([v, n]) => `${v} ${n}`)
							.join(" · ");
			return [
				`--${f.flag}`,
				f.given === 0 ? "never given" : `${f.given}×`,
				values,
				dim(`of ${plural(f.runs, "run")} since added`),
			];
		});
		for (const r of table(rows, [
			"l",
			"l",
			"l",
			"l",
		])) {
			lines.push(`    ${r}`);
		}
	}
	return lines.join("\n");
}
