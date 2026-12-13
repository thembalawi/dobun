/**
 * `dobun ci init` — write a GitHub Actions workflow that runs `dobun ci <task>`.
 * Every action is pinned to a full commit SHA (a tag can be moved; a SHA
 * cannot), with the release it came from in a comment so updaters such as
 * Dependabot keep bumping it.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadProjectFromCwd } from "~/cli/load";
import type { GlobalFlags } from "~/cli/parse";
import { DobunError, EXIT } from "~/core/errors";
import { dim, green } from "~/core/logger";

/** Actions the workflow uses, pinned: `owner/repo`, full commit SHA, the release tag that SHA is. */
export const PINNED_ACTIONS = {
	checkout: {
		repo: "actions/checkout",
		sha: "d23441a48e516b6c34aea4fa41551a30e30af803",
		tag: "v6.1.0",
	},
	setupBun: {
		repo: "oven-sh/setup-bun",
		sha: "0c5077e51419868618aeaa5fe8019c62421857d6",
		tag: "v2.2.0",
	},
} as const;

const uses = (action: (typeof PINNED_ACTIONS)[keyof typeof PINNED_ACTIONS]): string =>
	`${action.repo}@${action.sha} # ${action.tag}`;

/** The workflow `ci init` writes. */
export function ciWorkflow(task: string, branch: string): string {
	return `name: CI

on:
  push:
    branches: [${branch}]
  pull_request:

permissions:
  contents: read

jobs:
  ${task.replaceAll(/[^A-Za-z0-9_-]/g, "-")}:
    runs-on: ubuntu-latest
    steps:
      - uses: ${uses(PINNED_ACTIONS.checkout)}
        with:
          fetch-depth: 0 # dobun compares against the PR base / previous push
          persist-credentials: false
      - uses: ${uses(PINNED_ACTIONS.setupBun)}
      - run: bun install --frozen-lockfile
      - run: bunx dobun ci ${task}
`;
}

/** The task CI should run: the usual "everything must pass" names, first match wins. */
const PREFERRED = [
	"check",
	"ci",
	"gate",
	"verify",
	"test",
	"build",
];

async function defaultBranch(cwd: string): Promise<string> {
	try {
		const proc = Bun.spawn(
			[
				"git",
				"symbolic-ref",
				"--quiet",
				"--short",
				"refs/remotes/origin/HEAD",
			],
			{
				cwd,
				stdout: "pipe",
				stderr: "ignore",
			},
		);
		const out = (await new Response(proc.stdout).text()).trim();
		if ((await proc.exited) === 0 && out.startsWith("origin/")) {
			return out.slice("origin/".length);
		}
	} catch {
		// no git — fall through
	}
	return "main";
}

export async function ciInitCommand(flags: GlobalFlags): Promise<number> {
	const project = await loadProjectFromCwd(flags.filter);
	const target = join(project.rootDir, ".github", "workflows", "ci.yml");
	if (existsSync(target) && !flags.force) {
		throw new DobunError("usage", `${target} already exists — re-run with --force to overwrite.`);
	}
	const task = PREFERRED.find((name) => project.tasks.has(name)) ?? "check";
	mkdirSync(join(project.rootDir, ".github", "workflows"), {
		recursive: true,
	});
	await Bun.write(target, ciWorkflow(task, await defaultBranch(project.rootDir)));
	console.log(`${green("✓")} wrote .github/workflows/ci.yml ${dim(`(runs "dobun ci ${task}")`)}`);
	if (!project.tasks.has(task)) {
		console.log(dim(`  no "${task}" task yet — add one to do.ts, or edit the workflow.`));
	}
	return EXIT.ok;
}
