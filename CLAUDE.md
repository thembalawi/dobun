# dobun

A typed task runner for Bun. Users write a `do.ts`; dobun runs it as a dependency graph. Package `dobun`, command `dobun`, state in `.dobun/`, environment variables `DOBUN_*`. Bun only, ESM, `engines.bun >= 1.4.0`.

## Working rules

- **Bun only.** `bun install`, `bun run`, `bun test`, `bun <file>`, `bunx --bun <bin>`. Never `node`, `npx`, `pnpm`, `yarn` or `corepack`. Why: Node silently runs any bin with a `node` shebang, and dobun is tested only on Bun.
- **The one npm exception** is the `publish` job of `.github/workflows/release.yml`: `npm publish` of the already built tarball. Why: npm exchanges the job's OIDC identity for a short-lived token and adds provenance; `bun publish` can do neither.
- **Zero runtime dependencies.** `dependencies` stays empty; use Bun built-ins (`$`, `Bun.spawn`, `Bun.Glob`, `Bun.hash`, `node:util parseArgs`). Why: the package installs fast and has nothing to audit.
- **Never publish, tag or push** unless the owner asks. The first publish of a version line is the owner's hand; later ones go through the release workflow and its approval click.
- `.claude/settings.json` still allows every `git` and `bunx --bun` command, `bun run <file>`, `bun scripts/*` and dobun tasks unprompted, and these can run any code, including a full `gh`; its deny list blocks only publishing and force pushes. The approval click on the `npm` environment is the real gate.
- **Secrets stay out of chat, commits, logs and files.** Why: the repository is public.
- Never name another tool or a former name of this package in code, docs, tests or messages.
- Commit messages: one imperative line saying what and why; a body only when the line cannot carry it.

## Verify

- `bun run typecheck` runs `tsc --noEmit` under Bun and also checks the type tests in `test/types/`, `examples/` and `do.ts`.
- `bun run lint` runs Biome (tabs, 120 columns); `bun run fix` applies it. Do not hand-format.
- `bun run test` runs the suite in parallel; one file: `bun test test/integration/cache.test.ts`.
- `bun run build` writes `dist/` and `dist/reference.json`; `bun pm pack --dry-run` lists what ships (no `.map` files).
- `bun src/cli.ts check` runs typecheck, lint and test through the repo's own `do.ts`.
- Done means typecheck, lint and test are green. Iterate with targeted tests; run all three before handing back.

## Run model

- Every task body runs in exactly one child process through `src/core/child.ts`: a command through `bun --no-env-file exec`, a `package.json` script through `bun --no-env-file run`, a function through `bun --no-env-file <self> __worker` (`src/cli/worker.ts`, driven over IPC). Why: one path means the same cwd, env, retry, timeout and cache behaviour for every kind of task.
- The runner resolves the whole env and hands it to the child; `--no-env-file` stops Bun from loading `.env` again. The runner drops what Bun preloaded from `.env` before it imports any do.ts (`dropBunPreload` in `src/core/envresolve.ts`, called by `loadProjectFromCwd`). Why: otherwise `.env` beats `.env.<mode>`, and do.ts module scope would see dev values under `--mode prod`.
- Two stdio profiles, chosen in `src/cli/run.ts` (`chooseProfile`):
  - foreground: stdin and stdout are terminals, the plan runs one task at a time, no task has a timeout, and none of `--json`, `ci`, `--isolate`, `--profile`, `--log-order` or `--output-logs` is set. Stdio is inherited, so prompts and `ssh -t` work.
  - piped: everything else. Stdin closed, output multiplexed and masked, own process group, abort over IPC, 5 s grace, then a group kill (`kill(-pid)`; `taskkill /T /F` on Windows, `src/core/lifecycle.ts`).
- The worker must leave through `process.exit`; the open IPC channel keeps it alive otherwise. In races use a clearable `setTimeout`, never `Bun.sleep`.
- Cache fingerprints are computed when a task starts (`decideCache`), never up front. Why: a task's inputs may be its dependency's outputs.
- Services (`persistent`) unblock dependents when spawned and hold no concurrency slot.
- Bun Shell `.lines()` does not stream (oven-sh/bun#8365); multiplexed output stays on `Bun.spawn` pipes.
- Env files are parsed byte-matched to Bun 1.4 (`$VAR` expands even in single quotes; `\$` always unescapes). Do not change this to dotenv-spec behaviour. Provenance (which file set each key) must survive any change.
- `.dobun/usage.jsonl` records every run (start and end line). Recording must never throw or slow a run. `dobun usage` reads only this log. Never read shell history or any file outside the project.

## The registry rule

- `src/cli/registry.ts` is the only place a command, flag or environment variable is declared. Parsing, `--help`, completion and `dist/reference.json` read from it. Why: five hand-kept lists drifted apart before.
- A new flag is one entry there, then its behaviour. `test/integration/registry-agreement.test.ts` fails when help or completion names something the registry does not.
- `__worker` and `__complete` stay out of help and completion.
- `src/cli.ts` statically imports only `cli/local`, `cli/parse`, `core/errors` and `core/logger`; every command is a dynamic import. Why: startup time.

## Conventions

- Path alias `~/*` is `src/*`. `src/index.ts` and `src/types.ts` use relative imports; their emitted declarations must not contain `~`.
- `src/types.ts` is type-only; StandardSchemaV1 is inlined, so no schema library.
- Examples in `examples/` and the do.ts example in `skills/dobun/SKILL.md` import from `"dobun"`; `tsconfig.json` maps that name to `src/`. The skill's example is byte-identical to `test/types/skill-example.ts` (`test/unit/skill.test.ts`).
- Errors: throw `DobunError(code, message, detail)`; exit codes 0, 1, 2, 3 and 130 map from the code (`src/core/errors.ts`).
- stderr lines go through `stderrLine` (`src/core/logger.ts`), never `console.error`. Why: Bun paints `console.error` red under `FORCE_COLOR=1`, which piped tasks get (`test/unit/stderr.test.ts`).
- A task's error text is masked once in `makeStart` (`src/cli/run.ts`) before the status line, the report, the final error and CI annotations read it.
- `verbatimModuleSyntax` is on, so use `import type`. `noUncheckedIndexedAccess` is on.
- `scripts/build.ts` reads its entries from `exports` and `bin` in `package.json`. A new subpath is an `exports` entry and a `src/<name>.ts`.

## Tests

- Integration tests spawn the real CLI (`runCli` in `test/integration/helpers.ts`) against `test/fixtures/<name>/`. A test that copies a fixture to a temp directory uses `copyFixture`, which rewrites the fixture's import of `src/index`.
- `bun test` sets `NODE_ENV=test` in spawned CLIs. Pass `NODE_ENV: "development"` to test the `.env.local` layer.
- Usage-log tests clear `CI`, `AI_AGENT`, `CLAUDECODE` and `DOBUN_NESTED`, because the suite may run under an agent or inside a dobun task.
- Timing-sensitive tests poll with deadlines (`waitFor`), never fixed sleeps. Watch tests wait for the second occurrence of a marker.
- Coverage is a report, not a gate. `bunfig.toml` lists the files only child processes run, each with its reason; run coverage serially (`bun run coverage`).

## Releasing

Use `.claude/skills/dobun-release/SKILL.md`. Never publish, tag or push a release without the owner.
