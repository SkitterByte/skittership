---
github_issue_id: "#12"
---

# Phase 1 — `<sep>v` tag prefixes ⬜

> Spec: [00-overview.md](00-overview.md) · **Status:** Not started

**Goal:** `tagPrefix: "tendering-v"` validates and drives `--package`, and
neither `v*` nor `tendering-v*` tags leak into the other scheme.

## Tasks

- [ ] Relax `tagScheme`'s ending check in `assets/scripts/lib/git-commits.cjs`
      to a separator optionally followed by `v`. Update the error text and the
      `WHAT WOULD FOOL THIS` comment.
- [ ] Update the README `tagPrefix` row (`web-v` is now valid as written).
- [ ] Sync the dogfood copy under `scripts/`.
- [ ] Tests (`test/tag-scheme.test.js`, `test/release-packages.test.js`):
      `x-v`, `x/v`, `x_v`, `x.v` and `x@v` are accepted; `x-v2` and `xv` are
      refused. In a repo with both `v1.0.0` and `tendering-v0.1.0`, the root
      run never bases on `tendering-v*`, and `--package tendering` never
      bases on `v*`. Config validation surfaces the new rule.
- [ ] `pnpm test` green.
