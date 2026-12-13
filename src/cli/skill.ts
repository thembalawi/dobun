/**
 * `dobun skill install [--global] [--force]` — copy the agent skill that ships
 * with dobun (skills/dobun, Vercel skills layout) into `.claude/skills/dobun`
 * of the repo, or of the home directory with --global. `dobun skill path`
 * prints where the bundled copy lives. (`bunx skills add thembalawi/dobun`
 * works too.)
 *
 * An existing folder is replaced only when dobun installed it (it holds the
 * marker file) or it already matches the bundled skill exactly; anything
 * else may hold someone's edits, so install refuses unless `force` is set.
 */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { loadProjectFromCwd } from "~/cli/load";
import { DobunError, EXIT } from "~/core/errors";
import { dim, green } from "~/core/logger";

/** Written into every installed skill folder: "dobun put this here, it may replace it". */
export const SKILL_MARKER = ".installed-by-dobun";

export interface SkillOptions {
	/** Replace an existing folder dobun did not install (`--force`). */
	force?: boolean;
}

/** The skill directory next to the running CLI (src/ in a checkout, dist/ when installed). */
export function bundledSkill(entry: string = process.argv[1] as string): string {
	return join(dirname(resolve(entry)), "..", "skills", "dobun");
}

/** Every file under a directory, as sorted relative paths. */
function filesUnder(dir: string, prefix = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		const rel = prefix === "" ? name : `${prefix}/${name}`;
		if (statSync(path).isDirectory()) {
			out.push(...filesUnder(path, rel));
		} else {
			out.push(rel);
		}
	}
	return out.sort();
}

/** Whether `target` holds exactly the files of `source`, byte for byte. */
function sameTree(source: string, target: string): boolean {
	try {
		const a = filesUnder(source);
		const b = filesUnder(target).filter((rel) => rel !== SKILL_MARKER);
		return (
			a.length === b.length
			&& a.every((rel, i) => rel === b[i] && readFileSync(join(source, rel)).equals(readFileSync(join(target, rel))))
		);
	} catch {
		return false;
	}
}

/** Whether install may replace what is at `target` without --force. */
export function replaceable(source: string, target: string): boolean {
	return !existsSync(target) || existsSync(join(target, SKILL_MARKER)) || sameTree(source, target);
}

export async function skillCommand(
	action: "install" | "path",
	global: boolean,
	options: SkillOptions = {},
): Promise<number> {
	const source = bundledSkill();
	if (!existsSync(join(source, "SKILL.md"))) {
		throw new DobunError("config-not-found", `The bundled skill is missing (${source}).`);
	}
	if (action === "path") {
		console.log(source);
		return EXIT.ok;
	}
	const base = global ? homedir() : ((await loadProjectFromCwd().catch(() => undefined))?.rootDir ?? process.cwd());
	const target = join(base, ".claude", "skills", "dobun");
	const shown = (global ? target : relative(process.cwd(), target) || target).replaceAll("\\", "/");
	if (options.force !== true && !replaceable(source, target)) {
		throw new DobunError(
			"usage",
			`${shown} already exists and was not installed by dobun — it may hold your own edits. Move it away, or re-run with --force to replace it.`,
		);
	}
	rmSync(target, {
		recursive: true,
		force: true,
	});
	mkdirSync(dirname(target), {
		recursive: true,
	});
	cpSync(source, target, {
		recursive: true,
	});
	writeFileSync(
		join(target, SKILL_MARKER),
		"Installed by dobun skill install. dobun replaces this folder on the next install; delete this file to keep your edits.\n",
	);
	console.log(`${green("✓")} installed the dobun skill in ${shown}`);
	console.log(dim("  other agents: bunx skills add thembalawi/dobun"));
	return EXIT.ok;
}
