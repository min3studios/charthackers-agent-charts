# CI

- Every PR and main push runs the four existing workspace check phases and the
  public-content gate. `just check` runs those same application checks locally.
- `pr-title.yml` requires Conventional Commit PR titles (squash-merge commits).
  Pass event text through `env`, never interpolate it into `run` scripts.
  Required check names are listed in CONTRIBUTING.md; keep them in sync.
- Tea is the pinned public submodule. CI needs no private repository credentials.
- Actions have read-only repository access. Never run untrusted pull-request
  code with production credentials or use `pull_request_target` for builds.
- Application releases use the documented signing-Mac commands. CI does not
  publish updates or deploy separately owned hosted services.
