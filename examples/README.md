# dobun examples

- `single-repo/do.ts`: a task file for a web app with a database. Docker infra,
  typed flags, a cached build, a dev server with a readiness probe, modes, an
  SSH deploy (`dobun/ssh`) and `--` passthrough to tests.
- `monorepo/`: a Bun workspace with a root `do.ts` and one per package. From
  `monorepo/`, `dobun build` builds `lib`, then `api` and `web`;
  `dobun -F ...api build` builds `api` and what it depends on.

They import from `"dobun"`. In this repository `tsconfig.json` points that
name at `src/`, so `bun run typecheck` checks every example against the
current source.
