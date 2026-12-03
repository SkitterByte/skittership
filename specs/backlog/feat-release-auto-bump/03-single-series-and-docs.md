---
github_issue_id: "#23"
---

# Phase 3 — Single-series `auto` + docs ⬜

> Spec: [00-overview.md](00-overview.md)

**Goal:** `release.cjs [<package>] auto` infers the bump for one series, and
`--auto` is documented wherever release.cjs is.

## Tasks

- [ ] Accept the positional `auto` (and `--allow-major`) in `parseArgs`. In
      `gather`, select the series' commits the same way `gatherSeries` does,
      then infer. Refuse `nothing changed since <tag> — nothing to infer`
      when there are none (Decision 8)
- [ ] Apply the same major guard under `--yes`, and print the bump and its
      deciding commits in `formatPlan`. Add `bump` and `bumpReason` to the
      JSON summary
- [ ] Update the usage block at the top of `scripts/release.cjs` and the
      `CHANGED_USAGE` string
- [ ] Update `README.md` ("Cutting a release" and "Every changed series at
      once"): document `--auto`, the rules, the 0.x shift, `--allow-major`,
      `autoMajor`, `zeroMajor` and unparsed commits
- [ ] Add tests: single-series `auto` on root and on a package; a refusal
      with no change; a major guard refusal; the JSON fields
- [ ] Run `pnpm test`; it must be green
