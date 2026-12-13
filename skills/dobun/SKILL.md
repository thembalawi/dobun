---
name: dobun
description: Use dobun, the TypeScript task runner for Bun. Use whenever a repo has a do.ts (or the user says dobun, "bunx dobun", "run the gate", "add a task"), and before running, listing, adding or changing tasks, wiring CI (`dobun ci`, `dobun affected`), git hooks, background services (`dobun bg`), modes (--mode prod), env files, replacing package.json scripts, turbo, makefiles or .githooks with dobun, or finding tasks that are never run (`dobun usage`).
---

# dobun

dobun runs the tasks in a repo's `do.ts` (and its `package.json` scripts) as a dependency graph, on Bun. Tasks are typed: dep names, flags and env are checked by TypeScript.

## Ground rules

- Bun only: `bunx dobun ...` or `dobun ...` (a global dobun hands over to the repo's installed copy). Never `npx`/`node`.
- **Look before you act.** `dobun ls --json` lists every task with its deps, steps, flags (types, choices, required), `readonly`/`destructive` tags and whether it asks for confirmation. `dobun <task> --help` shows one task. `dobun explain <task>` shows the plan without running it.
- **Never pass `--yes` on your own.** A task with `protect`/`confirm` asks before running; with no terminal it refuses. Only add `--yes` after the user explicitly agreed to run that task now. Prefer tasks marked `readonly: true` for unattended work; under `DOBUN_READONLY=1` dobun refuses everything else.
- **Env values are masked.** `dobun --print-env <task>` and piped logs hide secret-looking values (keys with `SECRET`, `TOKEN`, `PASSWORD`, `KEY`, `AUTH` and the like). Never add `--reveal` or `DOBUN_NO_MASK=1` on your own, and never paste a revealed value into chat, a file or a commit.
- Flags go after the task name (`dobun feed --source eco`), global flags before it (`dobun --dry feed`). `--mode`, `--yes`, `--from`, `--until` work in either place. Arguments after `--` go to the task's command.
- Exit codes: 0 ok, 1 a task failed, 2 usage/refused, 3 config error (bad do.ts / env), 130 interrupted.

## Running

```sh
dobun                         # list tasks
dobun test                    # run a task and its deps
dobun lint test               # several (shared deps run once)
dobun db reset                # namespaced task (same as db:reset)
dobun logs api -f             # positional value + flag
dobun gate --from typegen     # part of a task's steps
dobun up --mode prod          # mode: picks .env.prod etc.
dobun --dry gate              # plan only (--dry=json for machines)
dobun --print-env deploy      # where every env value came from (secrets masked; --reveal shows them)
dobun --affected test         # only if git changes touch it
dobun -w test                 # re-run on file changes
```

In workspaces a bare name runs the root task and every member's task of that name; `pkg#task` runs one package's task. When the root has its own task of that name, member package.json scripts are not added (the root task pulls them in with `deps: ["^name"]`).

## Writing tasks (do.ts)

```ts
import { defineTasks, ns } from "dobun";
import { z } from "zod";

export default defineTasks(
	{
		fix: "bunx biome check --write",                       // one command
		sync: ["bun run syncpack:fix", "bun install"],         // commands in order
		tsc: { desc: "Type-check", run: "bunx tsc --noEmit", readonly: true },
		test: { deps: ["tsc"], run: "bun test" },              // deps run first, in parallel
		gate: { steps: ["fix", "tsc", "test"] },               // one after another
		build: { inputs: ["src/**"], outputs: ["dist/**"], run: "bun build src/index.ts --outdir dist" }, // cached
		dev: { persistent: true, ready: { port: 3000 }, run: "bun --watch src/index.ts" },
		playwright: "bunx playwright test",
		e2e: { steps: ["dev", "playwright"] },                 // server up, tests, server stopped
		shoot: { steps: ["build", "playwright"], finally: ["fix"] }, // finally runs even on failure
		feed: {
			args: {
				source: z.enum(["eco", "all"]).default("all"),   // schema flag: validated + typed
				id: { type: "string", required: true },          // or an ArgSpec
			},
			positional: ["id"],                              // dobun feed C-0007
			run: async ({ $, args, env, mode, root, log }) => {
				await $`bun scripts/feed.ts ${args.source} ${args.id}`;
			},
		},
		deploy: {
			protect: "prod",                                   // asks in prod; --yes skips
			env: z.object({ VPS_HOST: z.string() }),           // validated before anything runs
			run: async ({ exec, env }) => {
				await exec(["ssh", `deploy@${env.VPS_HOST}`, "cd app && git pull && bunx dobun up --mode prod"]);
			},
		},
		db: ns({ reset: { deps: ["backup"], run: "bun db/reset.ts" }, backup: "bun db/backup.ts" }),
	},
	{
		modes: ["dev", "prod"],                              // first is the default
		hooks: { "pre-commit": { steps: ["fix", "tsc"], restage: true } },
		members: { tsc: { deps: ["^tsc"] } },                // workspace defaults (replaces turbo)
	},
);
```

- `modes: ["prod"]` on a task refuses every other `--mode`. `env: ["KEY"]` (a list of names) fails fast when a key is missing and types `ctx.env`; `env: []` tells the cache no env matters. `help` is the long text of `dobun <task> --help`; `desc` stays one line.
- `task()` is optional: `env`/`args`/`deps` on an object entry already type `run`'s context.
- A do.ts entry with no `run`/`steps` and the same name as a package.json script runs that script (so do.ts can add deps, `readonly`, inputs).
- Dep, step, finally and hook names are checked at compile time; run `bunx tsc --noEmit` after editing do.ts.
- Read env values inside `run` (`ctx.env`, or `$VAR` in a command), never at do.ts module scope: dobun imports do.ts before it knows the `--mode`, so `process.env` there has no `.env` values.
- Everything a task needs at runtime: `ctx.$` (Bun Shell in the task's cwd/env), `ctx.args`, `ctx.env`, `ctx.deps` (dep outputs), `ctx.rest`, `ctx.mode`, `ctx.root`, `ctx.cwd`, `ctx.exec` (spawn an argv, no shell; follows `ctx.signal`), `ctx.log`, `ctx.signal`. SSH sessions come from `import { ssh } from "dobun/ssh"` (`await using host = await ssh(ctx, "deploy@host")`), Compose tasks from `dobun/compose`.

Full field list, flag forms and context: [references/do-ts.md](references/do-ts.md).

## CI, hooks, services

```sh
bunx dobun ci check                  # in GitHub Actions: only what changed, folded logs, annotations
dobun ci init                        # writes .github/workflows/ci.yml
dobun affected deploy --github-output   # deploy=true|false for `if:` conditions
dobun hooks install                  # install the hooks declared in do.ts
dobun bg start dev; dobun bg ps; dobun bg logs dev -f; dobun bg stop
dobun doctor                         # run every task's `requires` checks
dobun prune --docker                 # out/json/: package.jsons + lockfile for a Docker layer
```

Commands and flags: [references/cli.md](references/cli.md). Replacing package.json scripts, turbo, makefiles, .githooks, paths-filter and compose wrappers: [references/recipes.md](references/recipes.md).

## Finding tasks nobody runs

`dobun usage` lists every task with its run count and last run, and highlights the tasks never run. It reads only dobun's own run log, `.dobun/usage.jsonl`. `dobun usage <task>` shows one task: runs, who asked (you, agents, hooks, as a dependency), average time and flag use. `--since 30d` sets a window, `--all` lists workspace scripts one by one, `--json` is the machine form: per task `runs`, `you`, `agent`, `hook`, `dep`, `neverRun`, `last`, `avgMs`, `fails`, `firstSeen` and `flags` (`given`, `runs`, `values` for `choices` flags), plus `runs`, `trackedSince`, `modes` and `hooks` for the whole log.

- `neverRun` is a proposal, not a verdict. With a young log (`trackedSince` under two weeks), a member script (`pkg#name`, may run in a container or through turbo), or a task only CI or a person outside this checkout calls, say so. List what you would delete and ask before deleting.
- Removing a task: also remove it from other tasks' `deps`/`steps`/`finally`, hooks and CI workflows, then run `bunx --bun tsc --noEmit`.

## When something fails

- `Unknown task "x"` → `dobun ls`; names in namespaces are `ns:task`, workspace ones `pkg#task`.
- `Task "x" requires --flag` / `invalid value` → `dobun x --help` lists flags, choices and positional values.
- `asks for confirmation and there is no terminal` → ask the user; re-run with `--yes` only if they agree.
- `DOBUN_READONLY is set: refusing ...` → only `readonly: true` tasks may run here.
- `Environment validation failed` → `dobun --print-env <task>` shows each value's source file.
- A task skipped as cached → `dobun explain <task>` says why; `--force` re-runs.
