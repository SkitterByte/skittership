# Release Notes

What's new for users of skittership. For the full technical log see
[CHANGELOG.md](./CHANGELOG.md).

Generated from `Release-Note:` commit footers.

## 3.2.0 — 3 Dec 2026

### Release tooling
- **New** — release.cjs auto (or <package> auto) picks one series' bump from its commits the same way, and the README explains the rules, including 0.x versions and the guard on majors.
- **New** — release.cjs --changed --auto works out each changed series' version bump from its commits and shows which commit decided it, so cutting a release no longer needs a hand-picked bump.

## 3.1.0 — 2 Dec 2026

**Highlights:** In a monorepo, release.cjs --changed cuts every release series that changed since its own last tag in one command, running each check group once and refusing to cut a series with no real change.

### Release tooling
- **New** — In a monorepo, release.cjs --changed cuts every release series that changed since its own last tag in one command, running each check group once and refusing to cut a series with no real change.
- **New** — You can split your release checks into named groups with release.checks, and the root's preversion hook can skip work the groups already did by honouring RELEASE_CHECKS_DONE.

## 3.0.0 — 30 Nov 2026

### Release tooling
- **Action required** — A monorepo package's release notes and changelog now sit beside its package.json by default. If a package sets dir but not releasesFile, run git mv RELEASES-<name>.md <dir>/RELEASES.md (or set releasesFile to the old path) before your next release.
- **New** — Each package in a monorepo can now have its own changelog, built from that package's tags and paths with generate-changelog --package. Both generators now stop with an error on an option they do not recognise instead of writing it into the file.
- **New** — A repo that ships several products can now keep one product's changes out of the root release notes and changelog with excludePaths, while changes to shared code still appear in both.
- **New** — A monorepo package can now be tagged in the <component>-v<version> shape (for example tendering-v1.2.3), alongside the existing name@version form.

## 2.3.0 — 27 Nov 2026

### Release tooling
- **Fixed** — After a hotfix, the next release from main no longer lists the hotfix's fixes again as new. Main's release notes now include each hotfix's own section, in date order. Pick fixes onto main with git cherry-pick -x. Set releases.carriedHotfixNotes to "note" to show them as "Already on prod since <tag>" instead.

## 2.2.0 — 9 Nov 2026

**Highlights:** A new release command plans a release by default, cuts it with --yes (bump, notes, tests, your own pre-tag checks, commit, tag) and pushes only with --push, one tag at a time so CI always fires. It works per package in a monorepo.

### Release tooling
- **New** — Releases now warn, without stopping, when a commit hash recorded in your repo (such as a docs page's verified: line) is no longer in the history being tagged, which is what a rebase leaves behind.
- **New** — A new release command plans a release by default, cuts it with --yes (bump, notes, tests, your own pre-tag checks, commit, tag) and pushes only with --push, one tag at a time so CI always fires. It works per package in a monorepo.
- **New** — Projects that publish with npm staged publishing can now turn on release.staged to get an approve command that finds the stage-id for a version (or a monorepo package) and approves it.
- **New** — You can now choose exactly which commits a changelog or release-notes section covers with --range <from>..<to>, instead of relying on the previous tag.
- **New** — Monorepos can now generate release notes per package, each from its own tag series (for example pkg@1.2.0) and its own paths, with any note that belongs to no package listed rather than silently dropped.

## 2.1.0 — 21 Oct 2026

**Highlights:** You can now cut a hotfix as v1.2.3-hotfix.1 with npm run release:hotfix: exactly the prod release plus the fix, never a patch number test or demo may already use. If you edited the shipped release scripts, update keeps your copies, so run update --force and re-apply your edits. That also points release:hotfix at the new script.

### Release tooling
- **New** — Backfilling your release notes with releases:retro now gives every past release an entry, including those with no user-facing changes, instead of leaving gaps between versions.
- **New** — Every release now gets an entry in your release notes, even one with nothing user-facing. It reads "No user-facing changes in this release.", so the newest entry always matches the version you shipped. Set releases.emptyRelease to change the wording, or to false to keep the old behaviour.
- **New** — You can now cut a hotfix as v1.2.3-hotfix.1 with npm run release:hotfix: exactly the prod release plus the fix, never a patch number test or demo may already use. If you edited the shipped release scripts, update keeps your copies, so run update --force and re-apply your edits. That also points release:hotfix at the new script.
- **Fixed** — Changelogs and release notes now start from the release your branch actually builds on, so a second hotfix no longer repeats the first one. After a hotfix, the next main release lists the cherry-picked fix again, since environments that deploy main get it only then. Set RELEASE_BASE_TAG to choose the base yourself.
- **Fixed** — Hotfix releases named like 1.2.0-hotfix.2 now appear in the right order in the changelog and release notes, newest first, instead of landing below an earlier hotfix.

## 2.0.7 — 13 Oct 2026

### Release tooling
- **Fixed** — Bumping to a version that is already tagged, as happens on main after a hotfix, now stops before anything is committed and tells you the next free version to use. It previously left behind a version commit with no tag.
- **Fixed** — The first release after a hotfix no longer lists the hotfix's changes a second time in your changelog and release notes. If you have edited your copy of lib/git-commits.cjs, merge this change into it rather than overwriting it.

## 2.0.5 — 15 Sep 2026

### Release tooling
- **Fixed** — Running the changelog or release-notes generator between releases now tells you what it did. It previously reported success without changing anything, while silently leaving out every commit made since the last release; it now says the version is already tagged, that the file is unchanged, and how many commits are waiting for the next version bump.

## 2.0.4 — 15 Sep 2026

### Installer
- **New** — Upgrading now explains itself. When skittership keeps every managed file because it has no record of what it last wrote — which is what happens the first time you upgrade to a version that keeps one — it now says so and tells you how to take the new files safely, instead of leaving a run that looks like it did nothing. The guidance is also in the notes installed into your project.

## 2.0.3 — 15 Sep 2026

### General
- **Fixed** — Generating a changelog or release notes between releases now covers the right commits. Standing on a release tag previously rewrote that section with your entire history, and standing on an older tag produced nothing at all. Running skittership update also now respects --no-version-hook instead of wiring the hook regardless.

### Installer
- **New** — Upgrading now adds any missing step to your version script rather than replacing the whole thing, so a release hook you have customised keeps working across upgrades. If a step is missing from the middle, or the safety check is out of position, skittership tells you and leaves the script alone rather than rewriting it.
- **New** — Upgrading skittership no longer overwrites managed files you have edited. Running skittership update now tells the difference between its own older copy and your changes, keeps yours, and lists what it left alone — re-run with --force to take the new version anyway. On your first upgrade nothing is recorded yet, so run it once with --force to take the new files and start the record.
- **New** — You can now tell which version of skittership installed your files. Every install and update records the installing version and a fingerprint of each file it wrote, and the run reports the version it upgraded you from. Commit the new .skittership-manifest.json — a later update uses it to tell your edits from an old copy of ours.

### Release tooling
- **New** — Changelog and release-notes generation now prints the commit range it used, so a run that covers the wrong span is obvious at a glance instead of only showing up in the diff.
- **Fixed** — Regenerating a changelog or release notes no longer damages an already-released section. It previously re-dated a shipped release to today and could fold in work done after that release; both are fixed, and the commit-message rule now accepts a Refs: trailer from your ticketing provider rather than forbidding it.

## 2.0.2 — 15 Sep 2026

### Release tooling
- **Fixed** — Releasing from a pnpm, yarn or bun project now works. The release guard treated your lockfile as an unexpected staged file and stopped the release every time; it now recognises the lockfiles of every package manager, while still catching files another session left staged.

## 2.0.1 — 14 Sep 2026

### Release tooling
- **Fixed** — Backfilling past releases now keeps them in version order and clears out entries left behind by an earlier run, so a regenerated changelog or release-notes file no longer lists releases out of order or files a note under a version it did not ship in.

## 2.0.0 — 14 Sep 2026

### Commit skill
- **Fixed** — The /commit skill now names every file it stages and commits with that exact pathspec, so a commit can no longer sweep in a directory's unrelated files or pick up work another session left staged in the same checkout.

### Release tooling
- **Fixed** — Backfilling past releases now works — `npm run changelog:retro` and `npm run releases:retro` run as installed instead of failing with a usage error. Releases are also safer: if anything unexpected gets staged while the release files are generated, the release stops before committing or tagging rather than sweeping those files in.
