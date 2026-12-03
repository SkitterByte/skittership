# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.2.0] - 2026-12-03

### Added
- **scripts**: release.cjs <series> auto + docs
- **scripts**: release.cjs --changed --auto
- **scripts**: infer a series' bump from commits

## [3.1.0] - 2026-12-02

### Added
- **scripts**: cut every changed series at once
- **scripts**: plan release.cjs --changed
- **scripts**: release.checks groups for release.cjs

## [3.0.0] - 2026-11-30

### Added
- **scripts**: generate-changelog --package
- **scripts**: excludePaths for the root walk
- **scripts**: allow a v after the tag separator

### Changed
- **scripts**: package files default under dir

## [2.3.0] - 2026-11-27

### Fixed
- **scripts**: drop hotfix notes carried onto main

## [2.2.0] - 2026-11-09

### Added
- **scripts**: warn on recorded hashes lost to rebase
- **scripts**: add a plan-first release command
- **scripts**: ship a staged-release approver
- **releases**: name a commit range with --range
- **releases**: per-package notes in a monorepo

### Changed
- **scripts**: route tag names through a scheme

## [2.1.0] - 2026-10-21

### Added
- **releases**: retro-fill note-less releases
- **releases**: section for note-less releases
- **init**: ship the release:hotfix command
- **scripts**: add release-hotfix command

### Fixed
- **scripts**: base changelogs on the ancestor tag
- **scripts**: order -hotfix.N versions correctly

## [2.0.7] - 2026-10-13

### Fixed
- **scripts**: refuse a version that is already tagged
- **scripts**: drop cherry-picked hotfix commits

## [2.0.6] - 2026-09-15

## [2.0.5] - 2026-09-15

### Fixed
- **scripts**: stop reporting an update that did not happen

## [2.0.4] - 2026-09-15

### Added
- **init**: explain the first upgrade where it happens

### Fixed
- **release**: gate approve on the staged status

## [2.0.3] - 2026-09-15

### Added
- **init**: migrate the version hook in place
- **init**: keep managed files you have edited
- **init**: record what each install wrote
- **scripts**: report the commit range a generator used

### Fixed
- **scripts**: stop rewriting released sections
- correct tag range and honour update release flags

## [2.0.2] - 2026-09-15

### Added
- **release**: add npm run approve for staged releases
- **release**: stage releases for 2FA approval

### Fixed
- **scripts**: accept any package manager lockfile
- **release**: resolve a version to its stage-id
- **release**: match repository.url case to the GitHub org
- **release**: let trusted publishing find no credentials

## [2.0.1] - 2026-09-14

### Fixed
- **releases**: order and prune retro sections

## [2.0.0] - 2026-09-14

### Fixed
- **releases**: runnable --retro, guarded version commit
- **commit**: bound commits to an explicit pathspec

## [1.1.0] - 2026-08-04

### Fixed
- ship generators as .cjs and refresh managed scripts on install

## [1.0.0] - 2026-07-13

### Added
- scaffold skittership release installer
