---
github_issue_id: "#21"
---

# Phase 1 — Inference core + config keys ⬜

> Spec: [00-overview.md](00-overview.md)

**Goal:** a pure `inferBump` and the two config keys exist, proven by unit
tests that need no git.

## Tasks

- [ ] Add `scripts/lib/infer-bump.cjs` exporting
      `inferBump(commitLines, { current, zeroMajor = 'semver' })`. It takes
      `hash\0subject\0body` lines, parses each with `parseCommit`, and returns
      `{ bump, decidedBy, unparsed }` (Decisions 1, 3, 4, 7)
- [ ] Apply the 0.x shift only when `current` is a `0.y.z` version and
      `zeroMajor === 'semver'`
- [ ] Rename `countChanges` → `selectChanges` in `scripts/release.cjs` so it
      returns the kept commits. `gatherSeries` stores them on the series and
      sets `commits` to their length. Update the export and
      `test/release-changed.test.js`
- [ ] Validate `release.autoMajor` (boolean) and `release.zeroMajor`
      (`"semver"` | `"strict"`) in `validateRelease`, and document both in
      the `config.cjs` header comment
- [ ] Add `test/release-auto-bump.test.js` (unit): chore/ci/test only →
      patch; `Release-Note: none` → patch; a fix with a `Release-Note:` →
      patch; one feat → minor and named; `fix!:` and a `BREAKING CHANGE:`
      footer → major; on 0.x, semver gives breaking → minor and feat → patch,
      and strict gives major; an unparsed commit → patch and listed in
      `unparsed`; a feat plus an unparsed commit → minor, with the unparsed
      one still listed
- [ ] Extend `test/config.test.js`: valid and invalid values for
      `autoMajor` and `zeroMajor`
- [ ] Run `pnpm test`; it must be green
