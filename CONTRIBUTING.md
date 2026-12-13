# Contributing to dobun

Thanks for helping. dobun is small on purpose: a typed task runner for Bun with no runtime dependencies.

## Setup

Bun 1.4 or newer is the only prerequisite.

```sh
bun install
```

## Commands

```sh
bun run test             # the suite (integration tests spawn the real CLI)
bun test test/integration/cache.test.ts   # one file
bun run typecheck        # tsc under Bun; also checks test/types/ and examples/
bun run lint             # Biome (tabs, 120 columns); bun run fix applies it
bun run build            # dist/ and dist/reference.json
bun src/cli.ts <args>    # run the CLI from source
bun src/cli.ts check     # typecheck, lint and test through the repo's own do.ts
```

A change is done when `bun run typecheck`, `bun run lint` and `bun run test` are green.

## Rules

1. **Bun only.** Use `bun` and `bunx --bun`; never `node`, `npm` or `npx`.
2. **No runtime dependencies.** `devDependencies` only. Use Bun built-ins (`$`, `Bun.spawn`, `Bun.Glob`, `Bun.hash`, `node:util parseArgs`).
3. **One run path.** Every task runs in a child process through `src/core/child.ts`. A feature works the same for a command, a script and a function task.
4. **One registry.** A command, flag or environment variable is declared once, in `src/cli/registry.ts`. Help, completion, parsing and `reference.json` read from it.

## Tests

- Integration tests spawn the real CLI (`runCli` in `test/integration/helpers.ts`) against `test/fixtures/<name>/`.
- A test that changes files copies its fixture to a temporary directory with `copyFixture()`.
- Timing-sensitive tests poll with deadlines (`waitFor`), never fixed sleeps.
- Types are tested in `test/types/` with `@ts-expect-error`, enforced by `bun run typecheck`.

## Docs

A behaviour change updates `README.md` when the README mentions it, the agent skill in `skills/dobun/`, and `CHANGELOG.md` when users see it. The full docs live at [mbalawi.com/dobun/docs](https://mbalawi.com/dobun/docs).

## Commits and pull requests

One imperative line saying what and why. Keep a pull request to one change.
