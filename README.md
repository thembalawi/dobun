<p align="center">
  <img src="media/logo.svg" alt="dun" width="96" height="96">
</p>

# dun

A typed task runner for Bun. Your tasks live in one `do.ts`.

<p align="center">
  <img src="media/demo.svg" alt="dun running a typed do.ts" width="800">
</p>

```sh
bun add -d @mbalawi/dun
```

```ts
// do.ts
import { defineTasks } from "@mbalawi/dun";

export default defineTasks({
  lint: "bunx --bun biome check .",
  tsc: { inputs: ["src/**/*.ts", "tsconfig.json"], env: [], run: "bunx --bun tsc --noEmit" },
  test: { deps: ["tsc"], run: "bun test" },
  check: { desc: "Everything before a commit", deps: ["lint", "test"] },
  dev: { persistent: true, ready: { port: 3000 }, run: "bun --hot src/main.ts" },
  build: { deps: ["check"], inputs: ["src/**"], outputs: ["dist/**"], run: "bun build src/main.ts --outdir dist" },
});
```

```sh
dun               # list the tasks
dun check         # lint and test in parallel, tsc first
dun build         # check, then build; skipped when nothing changed
dun dev           # a service: dependents wait until port 3000 answers
dun explain build # why it will run or skip, without running it
```

- Typed: a typo in `deps`, a wrong flag or a missing env key fails in your editor, not in the run.
- Parallel: independent tasks run together, a failure stops the rest, and `steps` and `finally` cover the ordered cases.
- Cached: tasks skip when their input files, mode and env are unchanged, and `explain` names what changed.
- Services: readiness checks, watch mode and background runs.
- Workspaces and CI: `^build` deps replace turbo, `--affected` and `dun ci` run only what changed, git hooks come from `do.ts`.
- Agents: `--json`, `--dry=json`, a read-only mode and a skill: `bunx skills add https://mbalawi.com/dun`, or `dun skill install`.

Optional subpaths: `@mbalawi/dun/ssh` for deploys over SSH, `@mbalawi/dun/compose` for Docker Compose tasks.

Docs: [mbalawi.com/dun/docs](https://mbalawi.com/dun/docs)

## Requirements

Bun 1.4 or newer. TypeScript 6 for typed `env` and `args` without a wrapper, with `@types/bun` installed (the published types import from `"bun"`). No runtime dependencies.

Env files are read once the `--mode` is known, after `do.ts` has loaded: read their values inside a task (`ctx.env`, `$VAR`), not at module scope.

## License

MIT. Not affiliated with Bun or Oven.
