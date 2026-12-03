---
github_issue_id: "#25"
---

# Phase 1 — install-global script + version hook 🔄

> Spec: [00-overview.md](00-overview.md) · **Status:** In progress

**Goal:** `pnpm run install:global` installs the latest tag as the
machine-wide `skittership`, and `pnpm version` re-runs it. Proven by fixture
tests over temporary directories.

## Tasks

- [x] Add `scripts/install-global.cjs` (Solution overview steps 1–4), with
      `--tag`, `--skip-install`, and the `SKITTERSHIP_GLOBAL_DIR` /
      `SKITTERSHIP_BIN_DIR` overrides
- [x] Refuse, and change nothing, when: no `v*` tag is found; the install
      clone has local changes; the bin path holds a file, or a symlink
      pointing outside the install. Name the path and the way out each time
- [x] Warn (exit 0) when the bin dir is not on PATH
- [x] Add a `blind spot` comment on the symlink check (negative-checks
      rule 2)
- [x] package.json: add `"install:global": "node scripts/install-global.cjs"`;
      set `postversion` to `node scripts/install-global.cjs && git push --follow-tags`
- [x] Make sure `install-global.cjs` is not in `init`'s shipped file lists,
      and dogfood-install.test.js still passes
- [x] Add `test/install-global.test.js` (fixture repo, temp install and bin
      dirs, `--skip-install`): a first install creates the clone at the tag
      and the symlink; a later tag moves it; an existing symlink into the
      install is replaced; a foreign file or symlink refuses; a dirty
      install refuses; a missing tag refuses. Add a stays-silent test: a
      re-run at the same tag changes nothing and prints no warning when the
      bin dir is on PATH
- [x] Run `pnpm test`; it must be green
- [x] Make the entry point executable in the clone (`chmod +x`, with
      `core.fileMode false` so the clone stays clean): `bin/skittership.js`
      is committed as 100644, and npm sets +x on install

## Manual steps

- [ ] Run the first real install from the primary checkout, then check the
      command from another directory:

  ```sh
  pnpm run install:global
  cd ~ && skittership --version
  ```
