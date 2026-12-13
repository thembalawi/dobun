<p align="center">
  <img src="media/logo.svg" alt="dobun" width="96" height="96">
</p>

# dobun

A typed task runner for Bun. Your tasks live in one `do.ts`.

<p align="center">
  <img src="media/demo.svg" alt="dobun running a typed do.ts" width="800">
</p>

```sh
bun add -d dobun
```

```ts
// do.ts
import { defineTasks } from "dobun";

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
dobun               # list the tasks
dobun check         # lint and test in parallel, tsc first
dobun build         # check, then build; skipped when nothing changed
dobun dev           # a service: dependents wait until port 3000 answers
dobun explain build # why it will run or skip, without running it
```

- Typed: a typo in `deps`, a wrong flag or a missing env key fails in your editor, not in the run.
- Parallel: independent tasks run together, a failure stops the rest, and `steps` and `finally` cover the ordered cases.
- Cached: tasks skip when their input files, mode and env are unchanged, and `explain` names what changed.
- Services: readiness checks, watch mode and background runs.
- Workspaces and CI: `^build` deps replace turbo, `--affected` and `dobun ci` run only what changed, git hooks come from `do.ts`.
- Agents: `--json`, `--dry=json`, a read-only mode and a skill (`dobun skill install`).

Optional subpaths: `dobun/ssh` for deploys over SSH, `dobun/compose` for Docker Compose tasks.

Docs: [mbalawi.com/dobun/docs](https://mbalawi.com/dobun/docs)

## Requirements

Bun 1.4 or newer. TypeScript 6 for typed `env` and `args` without a wrapper, with `@types/bun` installed (the published types import from `"bun"`). No runtime dependencies.

Env files are read once the `--mode` is known, after `do.ts` has loaded: read their values inside a task (`ctx.env`, `$VAR`), not at module scope.

## License

MIT. Not affiliated with Bun or Oven.
