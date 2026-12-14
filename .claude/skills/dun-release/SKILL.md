---
name: dun-release
description: Prepare a dun release. Use when the owner asks to publish, release, ship or cut a version, bump the version, write the changelog entry for a version, or asks how a release reaches npm. It covers the version bump and changelog commit, the release workflow, and the owner's first publish. It never publishes by itself.
---

# Releasing dun

A release is one commit on `main` that changes `version` in `package.json` and adds the matching section to `CHANGELOG.md`. The release workflow does the rest after the owner's approval click. Never publish, tag, push or run `gh workflow run` unless the owner asks for exactly that.

## Decide

- A user-visible change (behaviour, CLI surface, API, fix) needs a new version. Docs, CI, tests and refactors do not: merge them without a bump and the workflow skips with no approval request.
- Version 0.x: a breaking change bumps the minor, a feature or fix bumps the patch.

## Prepare the commit

1. Run the verify commands from `CLAUDE.md` until typecheck, lint and test are green.
2. Run `bun run build`, then `bun pm pack --dry-run`. The list holds `dist/` and `skills/` only, no `.map` file, and `dist/reference.json` exists. The workflow enforces the same with `bun scripts/check-pack.ts` on the packed tarball.
3. In one commit:
   - Set `version` in `package.json`.
   - Add the section to `CHANGELOG.md` directly under the intro: `## <version> - <YYYY-MM-DD>` and one bullet per user-visible change, written for users. Why: the workflow cuts this section out by its exact heading and uses it as the GitHub Release notes. Never write `## v<version>` or a link in the heading.
   - Update `README.md`, `skills/dun/`, and the help text if behaviour changed.
4. Delete `dist/` and any `.tgz` before committing (both are ignored).

## What the workflow does

`.github/workflows/release.yml` runs on a push to `main` that changes `package.json` or the workflow, and on manual dispatch.

- `version`: compares `package.json` with the registry. A version already on npm stops here, and so does every run while the package is not on npm at all (the first publish is the owner's hand), so no doomed approval is ever asked.
- `build`: install, check, build, `bun pm pack`; uploads the tarball. No publish identity exists in this job.
- `publish`: environment `npm`, which waits for the owner's approval. Publishes the built tarball with `npm publish --access public` under the job's OIDC identity, with provenance. No checkout and no install run in this job.
- `release`: tags `v<version>` and creates the GitHub Release from the changelog section. For a version published earlier it tags the commit the npm provenance names; a version without provenance (the hand-published first one) is never tagged by the workflow, only warned about.

Why `npm` appears only in `publish`: `bun publish` cannot exchange OIDC for a token or attach provenance.

## First publish (owner's hand)

The first version (0.1.0) has no trusted publisher yet. Prepare it; the owner publishes. The order is fixed: the owner publishes 0.1.0 by hand first, and only then is `main` pushed or the workflow dispatched. Why: before the package exists on npm the workflow cannot publish, and the provenance that names a commit does not exist for a hand publish. The workflow stops without an approval request while the package is missing, and never tags a version that has no provenance.

1. From the release commit: `bun run build`, then `bun pm pack --destination pack`, then `bun scripts/check-pack.ts pack/mbalawi-dun-<version>.tgz`. Record `git rev-parse HEAD`: that commit is what gets tagged in step 5. Report the file list of `pack/mbalawi-dun-<version>.tgz` and the commit.
2. The owner creates a granular npm token (read and write, 1 day), and runs in his own terminal: `read -rs NPM_CONFIG_TOKEN && export NPM_CONFIG_TOKEN && bun publish ./pack/mbalawi-dun-<version>.tgz --access public && unset NPM_CONFIG_TOKEN`. The token never enters chat, files or shell history.
3. If npm refuses the name, stop and ask the owner; never pick another name yourself.
4. Only now, when the owner asks: push `main` (it must contain the recorded commit). The workflow sees the version on npm, asks no approval, and warns that it has no provenance to tag.
5. When the owner asks, tag the recorded commit by hand: write the `## <version>` section of `CHANGELOG.md` to a notes file, then `gh release create v<version> --repo thembalawi/dun --target <recorded commit> --title v<version> --notes-file <notes file>`. Never tag `main`'s head instead: it may have moved past the published commit.
6. On npmjs.com the owner adds the trusted publisher: GitHub Actions, owner `thembalawi`, repository `dun`, workflow `release.yml`, environment `npm`, and allows direct publish. Why: a new entry only stages, and expires unused after 48 hours.
7. Within 48 hours, release the next patch version through the workflow. It validates the trusted publisher and is the first version with provenance.
8. The owner sets the package to "Require two-factor authentication and disallow tokens" and revokes the token.

## Check afterwards

- `gh run list --workflow release.yml` and `gh run view <id>` show the run; the owner approves the `npm` environment in GitHub.
- `bun info @mbalawi/dun version` reads the registry.
- An OIDC or authentication error in `publish` points at the trusted publisher settings on npmjs.com. Only the owner can change them.
