# dun CLI

## Commands

| command | does |
| --- | --- |
| `dun` / `dun ls [--json]` | list tasks (`--json`: names, deps, steps, flags, tags) |
| `dun <task...> [flags] [-- args]` | run tasks and their deps |
| `dun <ns>` / `dun <ns> <task>` | list / run a namespace's tasks |
| `dun run <task>` | run a task named like a command (e.g. `ci`) |
| `dun -i` | interactive picker (asks for required flags) |
| `dun explain <task> [--json]` | plan, cache verdicts and why; never runs |
| `dun graph [--dot\|--json]` | dependency graph |
| `dun --print-env <task> [--reveal] [--json]` | env with provenance + schema check; secret-looking values are masked, `--reveal` shows them |
| `dun doctor [--json]` | every task's `requires` checks |
| `dun usage [task] [--since 30d] [--all] [--json]` | every task with its runs and last run, tasks never run highlighted, flag use; reads only `.dun/usage.jsonl`; never runs anything |
| `dun bg start <task> [flags]` | run detached; returns once its service is ready |
| `dun bg ps \| logs <task> [-f] \| stop [task...]` | manage background runs (`.dun/bg/`) |
| `dun ci <task...> [--all] [--base rev]` | CI run: affected only, grouped logs, failure recap, GitHub annotations and step summary |
| `dun ci init [--force]` | write `.github/workflows/ci.yml` |
| `dun affected <task...> [--base rev] [--github-output] [--json]` | `name=true\|false` per task |
| `dun hooks install \| uninstall \| list \| run <hook>` | git hooks from do.ts; written into the directory git already uses, git config is never changed |
| `dun prune --docker [--out dir]` | `out/json/` with every package.json + lockfile |
| `dun skill install [--global] [--force]` | copy this skill into `.claude/skills`; replaces only a folder dun installed, `--force` replaces any |
| `dun skill path` | print where the bundled skill lives |
| `dun init` | starter do.ts |
| `dun completion <bash\|zsh\|fish\|powershell>` | shell completion (also completes `bunx dun`) |

## Flags

Global flags go before the task name; `--mode`, `--yes`, `--from`, `--until` may also follow it.

| flag | meaning |
| --- | --- |
| `-m, --mode <name>` | a declared mode |
| `-y, --yes` | answer protect/confirm questions (only with the user's consent) |
| `--from <step>` / `--until <step>` | range of a task's steps |
| `--dry[=json]` | plan only |
| `--affected[=rev]` | only tasks affected by git changes (CI: PR base or previous push) |
| `-f, --force` | ignore the cache |
| `-w, --watch` | re-run on changes |
| `-j, --concurrency <n>` | parallelism |
| `--continue` | keep going after a failure |
| `--log-order stream\|grouped\|auto`, `--output-logs full\|errors-only\|none` | output shape |
| `-F, --filter <pattern>` | workspace packages |
| `--isolate` | run piped even at a terminal: own process group, stdin closed, output prefixed and masked |
| `--json` | JSON report on stdout |
| `--profile[=file]` | Chrome trace |

## Environment variables

| variable | effect |
| --- | --- |
| `DUN_READONLY=1` | refuse any task not marked `readonly` |
| `DUN_NO_LOCAL=1` | a global dun does not hand over to the repo's copy |
| `DUN_NO_USAGE=1` | do not record runs in `.dun/usage.jsonl` (off in CI anyway) |
| `DUN_NO_MASK=1` | do not mask secret values in piped logs |
| `DUN_MODE` | set by dun for tasks: the active mode |
| `NODE_ENV` | env cascade name when no modes are declared |
| `NO_COLOR` / `FORCE_COLOR` | color |
| `DUN_LOG=debug` | debug logging |
