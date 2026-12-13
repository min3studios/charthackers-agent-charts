# Contributing to ChartHackers Agent Charts

This repository is a ChartHackers build of
[OpenChart](https://github.com/longsurf-ai/openchart). These rules keep `main`
releasable and the history easy to read, both for maintainers and for anyone
reviewing the project from outside.

## The short version

1. Branch from `main` using a [branch name](#branches) like `feat/indicator-library`.
2. Commit in small steps; write [Conventional Commit](#commits) messages.
3. Run `just check` locally, then open a pull request using the template.
4. CI must pass and review comments must be resolved.
5. The PR is **squash-merged**; its title becomes the single commit on `main`.

`main` is protected: nobody pushes to it directly, including admins.

## Branches

| Prefix      | Use for                                      | Example                       |
| ----------- | -------------------------------------------- | ----------------------------- |
| `feat/`     | New user-facing capability                   | `feat/update-agent-models`    |
| `fix/`      | Bug fixes                                    | `fix/tea-metadata-encoding`   |
| `chore/`    | Tooling, dependencies, CI, repository upkeep | `chore/repo-governance`       |
| `docs/`     | Documentation only                           | `docs/indicator-authoring`    |
| `refactor/` | Internal change with no behavior change      | `refactor/chart-theme-tokens` |
| `sync/`     | Merging upstream OpenChart (see below)       | `sync/upstream-2026-12-20`    |

Use lowercase words joined by hyphens. One topic per branch; branches are deleted
automatically after merge.

## Commits

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```text
type(optional-scope): short imperative summary

Why the change was needed and what it does. Wrap at ~72 characters.
```

Types: `feat`, `fix`, `chore`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`,
`style`, `revert`. Add `!` after the type for breaking changes
(`feat(models)!: …`). Common scopes: `ui`, `theme`, `models`, `tea`, `alerts`,
`charts`, `tooling`, `ci`, `deps`, `upstream`.

**PR titles must follow the same format.** CI checks this, because the PR title
becomes the commit message on `main`.

## Pull requests

- Fill in the template: what changed, why, how it was verified, and risks.
- Include screenshots for visible UI changes.
- Keep PRs focused. Split unrelated changes into separate branches.
- Link the issue it resolves (`Closes #12`) when there is one.
- Resolve every review conversation before merging.

### Required checks

Every PR runs [CI](.github/workflows/ci.yml):

| Check                  | What it does                                                 |
| ---------------------- | ------------------------------------------------------------ |
| `Check (check:static)` | Schema check, ESLint, Prettier                               |
| `Check (typecheck)`    | TypeScript across all workspaces                             |
| `Check (test:core)`    | Server, common and desktop tests                             |
| `Check (test:app)`     | App (React) tests                                            |
| `Public content`       | Blocks internal notes, local paths and committed credentials |
| `PR title`             | Enforces the Conventional Commit title format                |

Run the same application checks locally with `just check`.

## Merging

- **Feature, fix and chore PRs: squash merge.** One clean, titled commit per PR
  keeps `main` readable (`git log --oneline` reads like a changelog).
- **Upstream syncs (`sync/` branches): merge commit.** Squashing would discard
  OpenChart's history and make every later sync conflict.
- Rebase merges are disabled.

## Syncing with upstream OpenChart

```sh
git remote add upstream https://github.com/longsurf-ai/openchart.git  # once
git fetch upstream --no-tags   # OpenChart's release tags are not ours
git switch -c sync/upstream-$(date +%F) main
git merge upstream/main
just install --frozen-lockfile && just check
```

Open the PR as `chore(upstream): sync OpenChart <version or date>` and merge it
with a **merge commit**. ChartHackers branding lives in a few files
(`app/src/styles/*`, `app/src/components/ui/brand/charthackers-mark.tsx`, the
sidebar header and the empty-chat hero) to keep conflicts small.

## Versioning and releases

The project follows [Semantic Versioning](https://semver.org/). The version
lives in one place, `platform/desktop/package.json`, and each release is a
`vX.Y.Z` tag with a matching [GitHub Release](https://github.com/min3studios/charthackers-agent-charts/releases).

Before 1.0, bump the **minor** version for features or breaking changes and
the **patch** version for fixes only. After 1.0, breaking changes bump the
**major** version. The first ChartHackers release, 0.2.0, follows OpenChart 0.1.25.

To release:

1. On a `chore/release-vX.Y.Z` branch, run `just release-prepare X.Y.Z`. It
   bumps the version in `package.json` and `bun.lock`, adds a draft entry to
   `platform/desktop/src/changelog/changelog.json` (shown in
   Settings → Changelog) and lists the PRs merged since the last release.
2. Rewrite the draft entry for users, following
   [its guide](platform/desktop/src/changelog/AGENTS.md).
3. Open `chore(release): vX.Y.Z` and squash-merge it once CI passes.

Merging it runs [Release](.github/workflows/release.yml). That workflow tags
the merge commit `vX.Y.Z` and publishes a GitHub Release. The notes start with
the changelog entry, followed by every merged PR grouped by its `type:` label
(see [.github/release.yml](.github/release.yml)), so label your PRs. Tags are
never moved or deleted.

Releases do not yet include signed installers. The
[macOS release runbook](docs/operations/desktop-release.md) is OpenChart's own
signed build process: it uses Longsurf's certificate and download host. A
production build only checks for updates when it is built with
`OPENCHART_UPDATE_URL` pointing at a feed of our own, so builds from this repo
never update themselves to stock OpenChart.

## Secrets and local state

- Never commit credentials, tokens, `.env` files or machine-local paths. The only
  environment files allowed are `app/.env.development` and `app/.env.production`,
  which hold Clerk **publishable** keys only; CI rejects anything else.
- CI scans the full history with gitleaks on every PR. If a secret is ever
  pushed, rotate it immediately; removing it from history is not enough.
- Report security issues privately; see [SECURITY.md](SECURITY.md).

## Toolchain

Node.js 24, npm 11.11+, Bun 1.4.2 or newer, and Just. `just install` refuses
older Bun releases because they produce a broken Tea install. See the
[development guide](docs/development.md) and the per-directory `AGENTS.md` files
before changing code, and [app/DESIGN.md](app/DESIGN.md) before changing the UI.
