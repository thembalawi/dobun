# Recipes

## package.json scripts

Nothing to do: scripts are tasks already (`dun test` runs `bun run test`). Move a script into do.ts when it needs deps, flags, caching or a description:

```ts
// was: "check": "bun run fix && bun run tsc && bun test"
check: { steps: ["fix", "tsc", "test"] },
// keep the script, add metadata: an entry without run/steps runs the same-named script
test: { deps: ["tsc"], readonly: true },
```

Remove scripts that only call dun (`"gate": "dun gate"`) — dun ignores them anyway.

## 5-line `run` wrappers

```ts
// was: run: async ({ $ }) => { await $`bun run fix`; }
fix: "bun run fix",
```

## Re-validating flags inside run

```ts
// was: args: { source: { type: "string" } } + z.enum(X).parse(args.source)
args: { source: z.enum(X).default("all") },
```

## turbo

```ts
// was: "tsc": "turbo run tsc && tsc" with turbo.json dependsOn ["^tsc"]
export default defineTasks(
	{ tsc: { deps: ["^tsc"], run: "tsc" } },             // members first, root last
	{ members: { tsc: { deps: ["^tsc"], inputs: ["src/**", "package.json"] } } },
);
```

Then delete turbo.json and the turbo devDependency.

## `--i-know-this-is-production` / assertNotProduction

```ts
"db-reset": { protect: "prod", run: ... }   // asks in prod; scripts pass --yes
```

Declare `modes: ["dev", "prod"]` and drop custom `MODE` env handling: `ctx.mode` and `.env.<mode>` files come for free.

## pid files and stop tasks

```ts
"look-serve": { persistent: true, ready: { port: 3100 }, run: ... },
```

`dun bg start look-serve` / `dun bg stop look-serve` replace the pid file code. For "start server, run checks, stop": `{ steps: ["look-serve", "look-shoot"] }` — services started as dependencies stop when the run ends.

## Docker compose wrappers

```ts
import { compose } from "@mbalawi/dun/compose";
...compose({ files: (mode) => ["docker-compose.base.yml", `docker-compose.${mode}.yml`], wait: true }),
```

## .githooks + prepare script

```ts
defineTasks(tasks, { hooks: { "pre-commit": { steps: ["fix", "typegen", "tsc"], restage: true } } });
```

Run `dun hooks install` once per clone. It writes into the hooks directory git already uses and never changes git config; a hook file it did not write is backed up first. Then delete `.githooks/` and the `prepare` script.

## CI

```yaml
- uses: actions/checkout@<commit sha>
  with: { fetch-depth: 0 }
- uses: oven-sh/setup-bun@<commit sha>
- run: bun install --frozen-lockfile
- run: bunx --no-install dun ci check
```

`dun ci init` writes this with every action pinned to a commit SHA. To gate a job on changes (replaces dorny/paths-filter), give the task `inputs` and:

```yaml
- id: changes
  run: bunx --no-install dun affected deploy --github-output
- if: steps.changes.outputs.deploy == 'true'
  run: bunx --no-install dun deploy --mode prod --yes
```

## makefile deploys over ssh

```ts
import { ssh } from "@mbalawi/dun/ssh";

// in defineTasks:
deploy: {
	protect: "prod",
	env: z.object({ VPS: z.string() }),
	run: async (ctx) => {
		await using vps = await ssh(ctx, ctx.env.VPS);
		await vps.$`cd ~/app && git fetch origin && git reset --hard origin/main`;
		await vps.$`cd ~/app && bunx --no-install dun up --mode prod`.tty();
	},
},
```

## Generated Dockerfile COPY blocks

`dun prune --docker`, then `COPY out/json/ ./` + `RUN bun install --frozen-lockfile` + `COPY . .`.

## Leftovers after the move

Remove by hand what the move left behind: package.json scripts a do.ts task now hides (`"test": "turbo run test"` next to a do.ts `test`), do.ts entries whose `run` is `bun run <their own name>` (drop the `run`), and scripts that only call dun. Tasks nobody runs show up in `dun usage` once dun has recorded a few weeks of runs; `dun usage --since 30d` narrows the window.
