'use strict'

// A suffix hotfix is released from its own tag line, then its fixes are
// cherry-picked onto main. The notes for those fixes already shipped — to prod,
// in the hotfix's own RELEASES.md section — so main's next section must not
// present them as new:
//
//   v1.0.0 ── F1 ── (hotfix.1) ── F2 ── (hotfix.2)             hotfix/x
//      └──── M ── F1′ ── F2″ ── S ── HEAD (1.1.0)             main
//
//   F1′  a clean cherry-pick of F1, no -x line        → patch-id path
//   F2″  a reworked pick of F2 carrying -x            → cherry-picked-from path
//   S    shares F1's subject, changes something else  → kept (stays silent)
//
// And main's RELEASES.md gains each hotfix's section, read from the hotfix
// tag's own RELEASES.md, in date order, exactly once.

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const SCRIPTS = path.join(__dirname, '..', 'assets', 'scripts')
const RELEASES = path.join(SCRIPTS, 'generate-releases.cjs')

// Each commit gets its own minute, so "created before" is never a tie.
const DAY0 = Date.UTC(2026, 0, 5, 9, 0, 0) / 1000

function cleanEnv() {
  const { RELEASE_BASE_TAG: _unset, ...env } = process.env
  return env
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skittership-carried-'))
  let clock = DAY0
  const tick = () => {
    clock += 60
    const at = `@${clock} +0000`
    return { ...cleanEnv(), GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }
  }
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe', env: tick() })
  const write = (file, text) => fs.writeFileSync(path.join(dir, file), text)
  const pkg = (version) => write('package.json', JSON.stringify({ name: 't', version }))
  const commit = (file, text, message) => {
    write(file, text)
    git('add', '--', file)
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD').trim()
  }
  const generate = (...args) =>
    execFileSync('node', [RELEASES, ...args], { cwd: dir, encoding: 'utf8', env: cleanEnv() })
  // What `npm version` does on a release: bump, regenerate, commit, tag.
  const release = (version) => {
    pkg(version)
    generate()
    git('add', '--', 'package.json', 'RELEASES.md')
    git('commit', '-q', '-m', version)
    git('tag', `v${version}`)
  }

  git('init', '-q', '-b', 'main', '.')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 'T')
  pkg('1.0.0')
  git('add', '--', 'package.json')
  git('commit', '-q', '-m', 'chore: init')
  commit('base.txt', 'base\n', 'feat(core): base\n\nRelease-Note: The base feature.')
  git('tag', 'v1.0.0')

  git('checkout', '-q', '-b', 'hotfix/x', 'v1.0.0')
  const f1 = commit('hops.txt', 'hops\n', 'fix(core): count hops\n\nRelease-Note: Hop counts are now correct.')
  release('1.0.0-hotfix.1')
  const f2 = commit('names.txt', 'trimmed\n', 'fix(core): trim names\n\nRelease-Note: Names are trimmed.')
  release('1.0.0-hotfix.2')

  git('checkout', '-q', 'main')
  commit('m.txt', 'm\n', 'feat(core): unrelated\n\nRelease-Note: An unrelated improvement.')
  git('cherry-pick', f1)
  commit(
    'names.txt',
    'trimmed, reworked for main\n',
    `fix(core): trim names\n\nRelease-Note: Names are trimmed.\n\n(cherry picked from commit ${f2})`,
  )
  commit('loops.txt', 'loops\n', 'fix(core): count hops\n\nRelease-Note: Hop counts survive loops.')
  return { dir, git, pkg, commit, generate, release, f1, f2 }
}

const read = (dir) => fs.readFileSync(path.join(dir, 'RELEASES.md'), 'utf8')
const headings = (text) => [...text.matchAll(/^## (\S+)/gm)].map((m) => m[1])
const sectionOf = (text, version) => {
  const at = text.indexOf(`## ${version} `)
  if (at < 0) return ''
  const next = text.indexOf('\n## ', at + 1)
  return next < 0 ? text.slice(at) : text.slice(at, next)
}

test('main’s next release drops notes already shipped by a hotfix', () => {
  const { dir, release } = fixture()
  release('1.1.0')
  const section = sectionOf(read(dir), '1.1.0')
  assert.match(section, /An unrelated improvement/)
  assert.doesNotMatch(section, /Hop counts are now correct/, 'clean pick: patch-id path')
  assert.doesNotMatch(section, /Names are trimmed/, 'reworked pick: -x path')
})

test('a main commit that only shares a hotfix commit’s subject is kept', () => {
  const { dir, release } = fixture()
  release('1.1.0')
  assert.match(sectionOf(read(dir), '1.1.0'), /Hop counts survive loops/)
})

test('carriedHotfixNotes: "note" lists a carried note as already on prod', () => {
  const { dir, release } = fixture()
  fs.writeFileSync(
    path.join(dir, 'skittership.config.json'),
    JSON.stringify({ releases: { carriedHotfixNotes: 'note' } }),
  )
  release('1.1.0')
  const section = sectionOf(read(dir), '1.1.0')
  assert.match(section, /Already on prod since v1\.0\.0-hotfix\.1: Hop counts are now correct\./)
  assert.match(section, /Already on prod since v1\.0\.0-hotfix\.2: Names are trimmed\./)
  assert.doesNotMatch(section, /\*\*Fixed\*\* — Hop counts are now correct/)
})

test('main’s RELEASES.md gains each hotfix section, by date, once', () => {
  const { dir, release, generate } = fixture()
  release('1.1.0')
  generate() // regeneration on a tagged version must not duplicate anything
  const text = read(dir)
  assert.deepStrictEqual(headings(text), ['1.1.0', '1.0.0-hotfix.2', '1.0.0-hotfix.1'])
  assert.match(sectionOf(text, '1.0.0-hotfix.1'), /Hop counts are now correct/)
  assert.match(sectionOf(text, '1.0.0-hotfix.2'), /Names are trimmed/)
})

test('--retro on main gives the same sections, without the carried notes', () => {
  const { dir, release, generate } = fixture()
  release('1.1.0')
  fs.rmSync(path.join(dir, 'RELEASES.md'))
  generate('--retro')
  const text = read(dir)
  assert.deepStrictEqual(headings(text), ['1.1.0', '1.0.0-hotfix.2', '1.0.0-hotfix.1', '1.0.0'])
  const section = sectionOf(text, '1.1.0')
  assert.match(section, /An unrelated improvement/)
  assert.match(section, /Hop counts survive loops/)
  assert.doesNotMatch(section, /Hop counts are now correct|Names are trimmed/)
})

// Stays-silent: a hotfix cut AFTER main's release cannot have shipped that
// release's work first, so a backport of it leaves main's section alone.
test('a hotfix created after the release does not strip it', () => {
  const { dir, git, commit, release, generate } = fixture()
  const late = commit('late.txt', 'late\n', 'fix(core): late fix\n\nRelease-Note: The late fix.')
  release('1.1.0')
  git('checkout', '-q', 'hotfix/x')
  git('cherry-pick', late)
  release('1.0.0-hotfix.3')
  git('checkout', '-q', 'main')
  fs.rmSync(path.join(dir, 'RELEASES.md'))
  generate('--retro')
  assert.match(sectionOf(read(dir), '1.1.0'), /The late fix/)
})
