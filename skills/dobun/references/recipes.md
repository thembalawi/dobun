# Recipes

## package.json scripts

Nothing to do: scripts are tasks already (`dobun test` runs `bun run test`). Move a script into do.ts when it needs deps, flags, caching or a description:

```ts
// was: "check": "bun run fix && bun run tsc && bun test"
check: { steps: ["fix", "tsc", "test"] },
// keep the script, add metadata: an entry without run/steps runs the same-named script
test: { deps: ["tsc"], readonly: true },
```

Remove scripts that only call dobun (`"gate": "dobun gate"`) — dobun ignores them anyway.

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

`dobun bg start look-serve` / `dobun bg stop look-serve` replace the pid file code. For "start server, run checks, stop": `{ steps: ["look-serve", "look-shoot"] }` — services started as dependencies stop when the run ends.

## Docker compose wrappers

```ts
import { compose } from "dobun/compose";
...compose({ files: (mode) => ["docker-compose.base.yml", `docker-compose.${mode}.yml`], wait: true }),
```

## .githooks + prepare script

```ts
defineTasks(tasks, { hooks: { "pre-commit": { steps: ["fix", "typegen", "tsc"], restage: true } } });
```

Run `dobun hooks install` once per clone. It writes into the hooks directory git already uses and never changes git config; a hook file it did not write is backed up first. Then delete `.githooks/` and the `prepare` script.

## CI

```yaml
- uses: actions/checkout@<commit sha>
  with: { fetch-depth: 0 }
- uses: oven-sh/setup-bun@<commit sha>
- run: bun install --frozen-lockfile
- run: bunx dobun ci check
```

`dobun ci init` writes this with every action pinned to a commit SHA. To gate a job on changes (replaces dorny/paths-filter), give the task `inputs` and:

```yaml
- id: changes
  run: bunx dobun affected deploy --github-output
- if: steps.changes.outputs.deploy == 'true'
  run: bunx dobun deploy --mode prod --yes
```

## makefile deploys over ssh

```ts
import { ssh } from "dobun/ssh";

// in defineTasks:
deploy: {
	protect: "prod",
	env: z.object({ VPS: z.string() }),
	run: async (ctx) => {
		await using vps = await ssh(ctx, ctx.env.VPS);
		await vps.$`cd ~/app && git fetch origin && git reset --hard origin/main`;
		await vps.$`cd ~/app && bunx dobun up --mode prod`.tty();
	},
},
```

## Generated Dockerfile COPY blocks

`dobun prune --docker`, then `COPY out/json/ ./` + `RUN bun install --frozen-lockfile` + `COPY . .`.

## Leftovers after the move

Remove by hand what the move left behind: package.json scripts a do.ts task now hides (`"test": "turbo run test"` next to a do.ts `test`), do.ts entries whose `run` is `bun run <their own name>` (drop the `run`), and scripts that only call dobun. Tasks nobody runs show up in `dobun usage` once dobun has recorded a few weeks of runs; `dobun usage --since 30d` narrows the window.
