# dobun CLI

## Commands

| command | does |
| --- | --- |
| `dobun` / `dobun ls [--json]` | list tasks (`--json`: names, deps, steps, flags, tags) |
| `dobun <task...> [flags] [-- args]` | run tasks and their deps |
| `dobun <ns>` / `dobun <ns> <task>` | list / run a namespace's tasks |
| `dobun run <task>` | run a task named like a command (e.g. `ci`) |
| `dobun -i` | interactive picker (asks for required flags) |
| `dobun explain <task> [--json]` | plan, cache verdicts and why; never runs |
| `dobun graph [--dot\|--json]` | dependency graph |
| `dobun --print-env <task> [--reveal] [--json]` | env with provenance + schema check; secret-looking values are masked, `--reveal` shows them |
| `dobun doctor [--json]` | every task's `requires` checks |
| `dobun usage [task] [--since 30d] [--all] [--json]` | every task with its runs and last run, tasks never run highlighted, flag use; reads only `.dobun/usage.jsonl`; never runs anything |
| `dobun bg start <task> [flags]` | run detached; returns once its service is ready |
| `dobun bg ps \| logs <task> [-f] \| stop [task...]` | manage background runs (`.dobun/bg/`) |
| `dobun ci <task...> [--all] [--base rev]` | CI run: affected only, grouped logs, failure recap, GitHub annotations and step summary |
| `dobun ci init [--force]` | write `.github/workflows/ci.yml` |
| `dobun affected <task...> [--base rev] [--github-output] [--json]` | `name=true\|false` per task |
| `dobun hooks install \| uninstall \| list \| run <hook>` | git hooks from do.ts; written into the directory git already uses, git config is never changed |
| `dobun prune --docker [--out dir]` | `out/json/` with every package.json + lockfile |
| `dobun skill install [--global] [--force]` | copy this skill into `.claude/skills`; replaces only a folder dobun installed, `--force` replaces any |
| `dobun skill path` | print where the bundled skill lives |
| `dobun init` | starter do.ts |
| `dobun completion <bash\|zsh\|fish\|powershell>` | shell completion (also completes `bunx dobun`) |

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
| `DOBUN_READONLY=1` | refuse any task not marked `readonly` |
| `DOBUN_NO_LOCAL=1` | a global dobun does not hand over to the repo's copy |
| `DOBUN_NO_USAGE=1` | do not record runs in `.dobun/usage.jsonl` (off in CI anyway) |
| `DOBUN_NO_MASK=1` | do not mask secret values in piped logs |
| `DOBUN_MODE` | set by dobun for tasks: the active mode |
| `NODE_ENV` | env cascade name when no modes are declared |
| `NO_COLOR` / `FORCE_COLOR` | color |
| `DOBUN_LOG=debug` | debug logging |
