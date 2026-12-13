/**
 * `dobun explain` wording: the profile line and the miss reasons in words.
 * Kept apart from the command so it can be unit-tested without loading the
 * run planner and the scheduler.
 */

import type { MissReason } from "~/core/cache";
import type { Profile } from "~/core/child";

/** One line on how the plan would run. */
export function profileText(profile: Profile, concurrency: number): string {
	return profile === "foreground"
		? "foreground (one task at a time, attached to this terminal)"
		: `piped (output captured by dobun) · concurrency ${concurrency}`;
}

function truncatedList(items: string[]): string {
	const shown = items.slice(0, 3).join(", ");
	return items.length > 3 ? `${shown}, +${items.length - 3} more` : shown;
}

/** Why a task would run again, in words. Env reasons name keys, never values. */
export function reasonText(reason: MissReason): string {
	switch (reason.kind) {
		case "no-manifest":
			return "no previous run";
		case "forced":
			return "--force";
		case "def-changed":
			return "task definition changed";
		case "mode-changed":
			return `mode changed (${reason.previous || "none"} -> ${reason.current || "none"})`;
		case "env-changed":
			return reason.keys !== undefined && reason.keys.length > 0
				? `env changed (${truncatedList([
						...reason.keys,
					])})`
				: "env changed";
		case "args-changed":
			return "args changed";
		case "rest-changed":
			return "passthrough args changed";
		case "deps-changed":
			return "dependency fingerprints changed";
		case "dep-outputs-changed":
			return "dependency outputs changed";
		case "outputs-missing":
			return "declared outputs missing";
		case "inputs-changed": {
			const parts: string[] = [];
			if (reason.modified.length > 0) {
				parts.push(`modified: ${truncatedList(reason.modified)}`);
			}
			if (reason.added.length > 0) {
				parts.push(`added: ${truncatedList(reason.added)}`);
			}
			if (reason.removed.length > 0) {
				parts.push(`removed: ${truncatedList(reason.removed)}`);
			}
			return `inputs changed (${parts.join("; ")})`;
		}
	}
}
