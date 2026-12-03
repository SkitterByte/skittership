---
github_issue_id: "#26"
---

# Phase 2 — Publish on request + docs ✅

> Spec: [00-overview.md](00-overview.md) · **Status:** Done

**Goal:** a tag push no longer publishes, and an npm publish remains one
command away. The docs describe the machine-wide flow.

## Tasks

- [x] `.github/workflows/publish.yml`: remove the `push: tags` trigger and
      keep `workflow_dispatch`. Make sure the tag/version check still reads
      the dispatched ref (`GITHUB_REF_NAME`), and refuses a dispatch from a
      branch rather than a tag
- [x] package.json: add
      `"publish:npm": "gh workflow run publish.yml --ref v$npm_package_version"`
- [x] Rewrite CLAUDE.md "Releasing this package": `pnpm version` cuts, tags,
      installs globally and pushes. Nothing publishes. `pnpm run publish:npm`
      followed by `pnpm approve` is the occasional npm release. Keep the
      "never `npm publish` by hand" warning
- [x] README "Install": add the machine-wide path (`pnpm run install:global`
      in a checkout, then `skittership init/update` in a project) beside the
      `npx` path
- [x] Add `test/publish-workflow.test.js`: a workflow test
      that publish.yml has no `push:` trigger and does have
      `workflow_dispatch`
- [x] Run `pnpm test`; it must be green
