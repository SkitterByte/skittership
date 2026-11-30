'use strict'

// Per-package release notes for a monorepo: each package releases from its own
// tag series (`<prefix><version>`), takes the commits whose changed files
// match its `paths`, and every run lists the footers no package claimed.

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const SCRIPTS = path.join(ROOT, 'assets', 'scripts')
const BIN = path.join(ROOT, 'bin', 'skittership.js')
const { loadConfig, resolvePackage, CONFIG_FILE } = require(path.join(SCRIPTS, 'lib', 'config.cjs'))
const { globMatcher } = require(path.join(SCRIPTS, 'lib', 'git-commits.cjs'))

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `skittership-${prefix}-`))
}

// --- config -----------------------------------------------------------------

function configIn(obj) {
  const dir = tmp('pkgcfg')
  fs.writeFileSync(path.join(dir, CONFIG_FILE), JSON.stringify(obj))
  return dir
}

test('packages is null when not configured — stays silent', () => {
  assert.strictEqual(loadConfig(configIn({ version: 1 })).packages, null)
  assert.strictEqual(loadConfig(configIn({ packages: null })).packages, null)
})

test('packages is kept exactly as written, defaults filled only on resolve', () => {
  const packages = { a: { paths: ['packages/a/**'] }, b: {} }
  const cfg = loadConfig(configIn({ packages }))
  assert.deepStrictEqual(cfg.packages, packages)

  const a = resolvePackage(cfg, 'a')
  assert.strictEqual(a.tagPrefix, 'a@')
  assert.strictEqual(a.releasesFile, 'RELEASES-a.md')
  assert.strictEqual(a.changelogFile, 'CHANGELOG-a.md')
  assert.strictEqual(a.legacyReleasesFile, null)
  assert.strictEqual(a.productName, 'a')
  assert.strictEqual(a.dir, null)
  assert.deepStrictEqual(a.paths, ['packages/a/**'])
  assert.strictEqual(a.scheme.tagFor('1.0.0'), 'a@1.0.0')
  assert.strictEqual(resolvePackage(cfg, 'b').paths, null)
  assert.strictEqual(resolvePackage(cfg, 'nope'), null)
  assert.strictEqual(resolvePackage(cfg, 'toString'), null)
})

test('with a dir, both files default beside its package.json; explicit paths win', () => {
  const cfg = loadConfig(
    configIn({
      packages: {
        api: { dir: 'packages/api/' },
        web: { dir: 'apps/web', releasesFile: 'NOTES.md', changelogFile: 'HISTORY.md' },
      },
    }),
  )
  const api = resolvePackage(cfg, 'api')
  assert.strictEqual(api.releasesFile, 'packages/api/RELEASES.md')
  assert.strictEqual(api.changelogFile, 'packages/api/CHANGELOG.md')
  assert.strictEqual(api.legacyReleasesFile, 'RELEASES-api.md')
  const web = resolvePackage(cfg, 'web')
  assert.strictEqual(web.releasesFile, 'NOTES.md')
  assert.strictEqual(web.changelogFile, 'HISTORY.md')
  assert.strictEqual(web.legacyReleasesFile, null)
})

test('a malformed package entry refuses, naming the package and field', () => {
  const cases = [
    [[], /packages must be an object/],
    [{ 'a b': {} }, /"a b" is not a usable package name/],
    [{ a: 'x' }, /packages\.a must be an object/],
    [{ a: { paths: [] } }, /packages\.a\.paths must be a non-empty array/],
    [{ a: { paths: 'packages/a' } }, /packages\.a\.paths must be a non-empty array/],
    [{ a: { releasesFile: '' } }, /packages\.a\.releasesFile must be a non-empty string/],
    [{ a: { changelogFile: '' } }, /packages\.a\.changelogFile must be a non-empty string/],
    [{ a: { tagPrefix: 'a' } }, /packages\.a\.tagPrefix: .*end in one of/],
    [{ a: { tagPrefix: 'a-v2' } }, /packages\.a\.tagPrefix: .*end in one of/],
  ]
  for (const [packages, message] of cases) {
    assert.throws(() => loadConfig(configIn({ packages })), message)
  }
})

test('excludePaths is null when absent, kept as written, and refused when malformed', () => {
  assert.strictEqual(loadConfig(configIn({ version: 1 })).excludePaths, null)
  assert.strictEqual(loadConfig(configIn({ excludePaths: null })).excludePaths, null)
  assert.deepStrictEqual(loadConfig(configIn({ excludePaths: ['services/**'] })).excludePaths, ['services/**'])
  for (const bad of [[], 'services/**', [''], [3], {}]) {
    assert.throws(
      () => loadConfig(configIn({ excludePaths: bad })),
      /excludePaths must be a non-empty array of path globs/,
      JSON.stringify(bad),
    )
  }
})

// --- globs ------------------------------------------------------------------

test('globMatcher: ** crosses directories, * and ? do not', () => {
  const m = globMatcher('packages/**/src/*.js')
  assert.ok(m('packages/a/src/x.js'))
  assert.ok(m('packages/a/b/src/x.js'))
  assert.ok(m('packages/src/x.js'))
  assert.ok(!m('packages/a/src/d/x.js'))
  assert.ok(globMatcher('a/?.md')('a/b.md'))
  assert.ok(!globMatcher('a/?.md')('a/bc.md'))
  assert.ok(globMatcher('packages/common/**')('packages/common/deep/file.js'))
  assert.ok(!globMatcher('packages/common/**')('packages/commonx/file.js'))
})

test('globMatcher: a plain path matches itself and everything beneath it', () => {
  const m = globMatcher('packages/common')
  assert.ok(m('packages/common'))
  assert.ok(m('packages/common/a/b.js'))
  assert.ok(!m('packages/commonx/a.js'))
  assert.ok(globMatcher('./packages/common/')('packages/common/a.js'))
})

// --- the generator, against a monorepo --------------------------------------

const PACKAGES = {
  a: { paths: ['packages/common/**', 'packages/a/**'], dir: 'packages/a' },
  b: { paths: ['packages/common/**', 'packages/b/**'], releasesFile: 'B-NOTES.md' },
}

function monorepo({ packages = PACKAGES, releases = {}, extra = {} } = {}) {
  const dir = tmp('monorepo')
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' })
  git('init', '-q', '-b', 'main', '.')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 'T')
  fs.writeFileSync(
    path.join(dir, CONFIG_FILE),
    JSON.stringify({ version: 1, releases: { productName: 'mono', ...releases }, packages, ...extra }),
  )
  git('add', '--', CONFIG_FILE)
  git('commit', '-q', '-m', 'chore: init')
  let n = 0
  const commit = (file, message) => {
    n += 1
    const abs = path.join(dir, file)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, `${n}\n`)
    git('add', '--', file)
    git('commit', '-q', '-m', message)
  }
  return { dir, git, commit }
}

const note = (type, scope, text) => `${type}(${scope}): ${text}\n\nRelease-Note: ${text}.`

function generate(dir, ...args) {
  return run('generate-releases.cjs', dir, ...args)
}

function changelog(dir, ...args) {
  return run('generate-changelog.cjs', dir, ...args)
}

function run(script, dir, ...args) {
  const { RELEASE_BASE_TAG: _unset, ...env } = process.env
  const r = spawnSync('node', [path.join(SCRIPTS, script), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env,
  })
  return { status: r.status, out: r.stdout + r.stderr }
}

const read = (dir, file) => {
  const p = path.join(dir, file)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null
}

test("--package writes that package's notes from its own series, attributed by path", () => {
  const { dir, git, commit } = monorepo()
  commit('packages/a/x.js', note('feat', 'a', 'A one'))
  git('tag', 'a@1.0.0')
  commit('packages/b/x.js', note('feat', 'b', 'B one'))
  git('tag', 'b@1.0.0')
  commit('packages/a/y.js', note('feat', 'a', 'A two'))
  commit('packages/b/y.js', note('fix', 'b', 'B two'))
  commit('packages/common/z.js', note('fix', 'common', 'Shared fix'))

  const r = generate(dir, '--package', 'a', '1.1.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /a@1\.0\.0\.\.HEAD/)
  const notes = read(dir, 'packages/a/RELEASES.md')
  assert.match(notes, /^# Release Notes\n\nWhat's new for users of a\./)
  assert.match(notes, /## 1\.1\.0 — /)
  assert.match(notes, /A two/)
  assert.match(notes, /Shared fix/)
  assert.doesNotMatch(notes, /A one|B one|B two/)
  assert.strictEqual(read(dir, 'RELEASES.md'), null)
})

test('a shared-path commit lands in both packages, once each', () => {
  const { dir, commit } = monorepo()
  commit('packages/common/z.js', note('fix', 'common', 'Shared fix'))

  assert.strictEqual(generate(dir, '--package', 'a', '1.0.0').status, 0)
  assert.strictEqual(generate(dir, '--package', 'b', '1.0.0').status, 0)
  for (const file of ['packages/a/RELEASES.md', 'B-NOTES.md']) {
    assert.strictEqual(read(dir, file).match(/Shared fix/g).length, 1, file)
  }
})

test('footers no package claims are listed, and left out', () => {
  const { dir, commit } = monorepo()
  commit('packages/a/x.js', note('feat', 'a', 'A one'))
  commit('docs/guide.md', note('feat', 'docs', 'A docs page'))
  commit('docs/other.md', 'docs: tidy\n\nRelease-Note: none')

  const r = generate(dir, '--package', 'a', '1.0.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /1 Release-Note footer\(s\) match no configured package/)
  assert.match(r.out, /    feat\(docs\): A docs page/)
  assert.doesNotMatch(r.out, /docs: tidy/)
  assert.doesNotMatch(read(dir, 'packages/a/RELEASES.md'), /A docs page/)
})

test('a package with no tags yet is a first release, not a refusal — stays silent', () => {
  const { dir, git, commit } = monorepo()
  commit('packages/b/x.js', note('feat', 'b', 'B one'))
  git('tag', 'b@1.0.0')
  git('tag', 'v0.9.0')
  commit('packages/a/x.js', note('feat', 'a', 'A one'))

  const r = generate(dir, '--package', 'a', '1.0.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /all history — no tags/)
  assert.doesNotMatch(r.out, /✖|match no configured package/)
  assert.match(read(dir, 'packages/a/RELEASES.md'), /A one/)
})

test('a range with no footers writes the placeholder, and lists no orphans — stays silent', () => {
  const { dir, git, commit } = monorepo()
  commit('packages/a/x.js', note('feat', 'a', 'A one'))
  git('tag', 'a@1.0.0')
  commit('packages/a/y.js', 'chore(a): tidy')

  const r = generate(dir, '--package', 'a', '1.0.1')
  assert.strictEqual(r.status, 0, r.out)
  assert.doesNotMatch(r.out, /match no configured package/)
  assert.match(read(dir, 'packages/a/RELEASES.md'), /## 1\.0\.1 — .*\n\nNo user-facing changes in this release\./)
})

test('emptyRelease: false writes no section for a package with no notes', () => {
  const { dir, commit } = monorepo({ releases: { emptyRelease: false } })
  commit('packages/b/x.js', note('feat', 'b', 'B one'))

  const r = generate(dir, '--package', 'a', '1.0.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.doesNotMatch(read(dir, 'packages/a/RELEASES.md') || '', /## 1\.0\.0/)
})

test('the version comes from the package dir when none is passed', () => {
  const { dir, commit } = monorepo()
  commit('packages/a/package.json', 'chore(a): add manifest')
  fs.writeFileSync(path.join(dir, 'packages/a/package.json'), JSON.stringify({ version: '3.2.1' }))
  commit('packages/a/x.js', note('feat', 'a', 'A one'))

  assert.strictEqual(generate(dir, '--package', 'a').status, 0)
  assert.match(read(dir, 'packages/a/RELEASES.md'), /## 3\.2\.1 — /)
})

test('no version and no dir refuses, naming both ways to supply one', () => {
  const { dir, commit } = monorepo()
  commit('packages/b/x.js', note('feat', 'b', 'B one'))
  const r = generate(dir, '--package', 'b')
  assert.strictEqual(r.status, 1)
  assert.match(r.out, /pass the version, or set packages\.b\.dir/)
})

test('an unknown package refuses, listing the configured ones', () => {
  const { dir } = monorepo()
  const r = generate(dir, '--package', 'c', '1.0.0')
  assert.strictEqual(r.status, 1)
  assert.match(r.out, /No package "c" .* configured: a, b/)
})

test('--package with no packages configured refuses', () => {
  const { dir } = monorepo({ packages: null })
  const r = generate(dir, '--package', 'a', '1.0.0')
  assert.strictEqual(r.status, 1)
  assert.match(r.out, /configures no packages/)
})

test('tagPrefix "<name>-v": --package bases on its own -v tag, and the root never does', () => {
  const packages = { tendering: { tagPrefix: 'tendering-v', paths: ['services/tendering/**'] } }
  const { dir, git, commit } = monorepo({ packages })
  commit('services/tendering/a.md', note('feat', 'tenders', 'Tendering one'))
  git('tag', 'tendering-v0.1.0')
  commit('src/a.ts', note('feat', 'reqs', 'Reqs one'))
  git('tag', 'v1.0.0')
  commit('services/tendering/b.md', note('feat', 'tenders', 'Tendering two'))
  commit('src/b.ts', note('feat', 'reqs', 'Reqs two'))

  const pkg = generate(dir, '--package', 'tendering', '0.2.0')
  assert.strictEqual(pkg.status, 0, pkg.out)
  assert.match(pkg.out, /tendering-v0\.1\.0\.\.HEAD/)
  const notes = read(dir, 'RELEASES-tendering.md')
  assert.match(notes, /Tendering two/)
  assert.doesNotMatch(notes, /Tendering one|Reqs/)

  const root = generate(dir, '1.1.0')
  assert.strictEqual(root.status, 0, root.out)
  assert.match(root.out, /v1\.0\.0\.\.HEAD/)
  assert.doesNotMatch(root.out, /tendering-v/)
})

test('without --package, a configured packages map changes nothing', () => {
  const { dir, git, commit } = monorepo()
  commit('packages/a/x.js', note('feat', 'a', 'A one'))
  git('tag', 'v1.0.0')
  commit('packages/b/x.js', note('feat', 'b', 'B one'))

  const r = generate(dir, '1.1.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /v1\.0\.0\.\.HEAD/)
  assert.doesNotMatch(r.out, /match no configured package/)
  assert.match(read(dir, 'RELEASES.md'), /B one/)
  assert.strictEqual(read(dir, 'packages/a/RELEASES.md'), null)
})

// --- excludePaths: the root walk leaves other products out -----------------

const MIXED = { tendering: { tagPrefix: 'tendering-v', paths: ['services/tendering/**', 'packages/**'] } }

function mixed() {
  const repo = monorepo({ packages: MIXED, extra: { excludePaths: ['services/**'] } })
  repo.commit('src/a.ts', note('feat', 'reqs', 'Reqs base'))
  repo.git('tag', 'v1.0.0')
  repo.commit('services/tendering/a.md', note('feat', 'tenders', 'Tendering only'))
  repo.commit('src/b.ts', note('feat', 'reqs', 'Reqs only'))
  return repo
}

test('excludePaths: RELEASES.md takes the root note and leaves the excluded one out', () => {
  const { dir } = mixed()
  const r = generate(dir, '1.1.0')
  assert.strictEqual(r.status, 0, r.out)
  const notes = read(dir, 'RELEASES.md')
  assert.match(notes, /Reqs only/)
  assert.doesNotMatch(notes, /Tendering only/)
  assert.match(r.out, /1 commit\(s\) touching only excludePaths were left out/)
})

test('excludePaths: CHANGELOG.md takes the root commit and leaves the excluded one out', () => {
  const { dir } = mixed()
  const r = changelog(dir, '1.1.0')
  assert.strictEqual(r.status, 0, r.out)
  const log = read(dir, 'CHANGELOG.md')
  assert.match(log, /Reqs only/)
  assert.doesNotMatch(log, /Tendering only/)
  assert.match(r.out, /1 commit\(s\) touching only excludePaths were left out/)
})

test('excludePaths: a commit touching an excluded and a shared path appears in both products', () => {
  const { dir, git } = mixed()
  fs.mkdirSync(path.join(dir, 'packages/common'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'services/tendering'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'packages/common/x.js'), 'x\n')
  fs.writeFileSync(path.join(dir, 'services/tendering/x.md'), 'x\n')
  git('add', '--', 'packages/common/x.js', 'services/tendering/x.md')
  git('commit', '-q', '-m', note('fix', 'common', 'Shared fix'))

  assert.strictEqual(generate(dir, '1.1.0').status, 0)
  assert.match(read(dir, 'RELEASES.md'), /Shared fix/)
  assert.strictEqual(changelog(dir, '1.1.0').status, 0)
  assert.match(read(dir, 'CHANGELOG.md'), /Shared fix/)
  const pkg = generate(dir, '--package', 'tendering', '0.1.0')
  assert.strictEqual(pkg.status, 0, pkg.out)
  assert.match(read(dir, 'RELEASES-tendering.md'), /Shared fix/)
  assert.match(read(dir, 'RELEASES-tendering.md'), /Tendering only/)
})

test('excludePaths: an empty commit is kept, since it has no paths to judge — stays silent', () => {
  const { dir, git } = mixed()
  git('commit', '-q', '--allow-empty', '-m', note('feat', 'reqs', 'Empty but noted'))
  const r = generate(dir, '1.1.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(read(dir, 'RELEASES.md'), /Empty but noted/)
})

test('excludePaths: --retro leaves excluded commits out of each tag', () => {
  const { dir, git } = mixed()
  git('tag', 'v1.1.0')
  assert.strictEqual(generate(dir, '--retro').status, 0)
  assert.strictEqual(changelog(dir, '--retro').status, 0)
  for (const file of ['RELEASES.md', 'CHANGELOG.md']) {
    assert.match(read(dir, file), /Reqs only/, file)
    assert.doesNotMatch(read(dir, file), /Tendering only/, file)
  }
})

test('excludePaths: nothing excluded prints no count line — stays silent', () => {
  const repo = monorepo({ packages: MIXED, extra: { excludePaths: ['services/**'] } })
  repo.commit('src/a.ts', note('feat', 'reqs', 'Reqs base'))
  repo.git('tag', 'v1.0.0')
  repo.commit('src/b.ts', note('feat', 'reqs', 'Reqs only'))
  for (const r of [generate(repo.dir, '1.1.0'), changelog(repo.dir, '1.1.0')]) {
    assert.strictEqual(r.status, 0, r.out)
    assert.doesNotMatch(r.out, /excludePaths/)
  }
})

test('excludePaths: --package ignores it — a package walk is attributed by its paths', () => {
  const { dir } = mixed()
  const r = generate(dir, '--package', 'tendering', '0.1.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.doesNotMatch(r.out, /excludePaths/)
  assert.match(read(dir, 'RELEASES-tendering.md'), /Tendering only/)
})

test('--package --retro pairs that package’s tags only', () => {
  const { dir, git, commit } = monorepo()
  commit('packages/a/x.js', note('feat', 'a', 'A one'))
  git('tag', 'a@1.0.0')
  commit('packages/b/x.js', note('feat', 'b', 'B one'))
  git('tag', 'b@5.0.0')
  commit('packages/a/y.js', note('fix', 'a', 'A two'))
  git('tag', 'a@1.0.1')

  const r = generate(dir, '--package', 'a', '--retro')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /a@1\.0\.0: wrote 1 note/)
  assert.match(r.out, /a@1\.0\.1: wrote 1 note/)
  assert.doesNotMatch(r.out, /b@5/)
  const notes = read(dir, 'packages/a/RELEASES.md')
  assert.ok(notes.indexOf('## 1.0.1') < notes.indexOf('## 1.0.0'))
  assert.match(notes.slice(notes.indexOf('## 1.0.1'), notes.indexOf('## 1.0.0')), /A two/)
  assert.doesNotMatch(notes, /B one|5\.0\.0/)
})

// --- the pre-3.0.0 root file ------------------------------------------------

test('a leftover RELEASES-<name>.md is named with the git mv, when the new file is missing', () => {
  const { dir, git, commit } = monorepo()
  fs.writeFileSync(path.join(dir, 'RELEASES-a.md'), '# Release Notes\n')
  git('add', '--', 'RELEASES-a.md')
  git('commit', '-q', '-m', 'chore: old notes')
  commit('packages/a/x.js', note('feat', 'a', 'A one'))

  const r = generate(dir, '--package', 'a', '1.0.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /RELEASES-a\.md exists, but a's notes now default to packages\/a\/RELEASES\.md/)
  assert.match(r.out, /git mv RELEASES-a\.md packages\/a\/RELEASES\.md/)
  assert.match(r.out, /set packages\.a\.releasesFile to "RELEASES-a\.md"/)
})

test('no leftover file, the file already moved, or an explicit releasesFile — stays silent', () => {
  // Nothing at the old path.
  let repo = monorepo()
  repo.commit('packages/a/x.js', note('feat', 'a', 'A one'))
  assert.doesNotMatch(generate(repo.dir, '--package', 'a', '1.0.0').out, /now default to/)

  // Both present: the move already happened and the old file is kept on purpose.
  repo = monorepo()
  fs.writeFileSync(path.join(repo.dir, 'RELEASES-a.md'), 'old\n')
  repo.commit('packages/a/RELEASES.md', 'chore: moved notes')
  repo.commit('packages/a/x.js', note('feat', 'a', 'A one'))
  assert.doesNotMatch(generate(repo.dir, '--package', 'a', '1.0.0').out, /now default to/)

  // releasesFile set: the old default no longer applies to this package.
  repo = monorepo({ packages: { a: { ...PACKAGES.a, releasesFile: 'RELEASES-a.md' }, b: PACKAGES.b } })
  fs.writeFileSync(path.join(repo.dir, 'RELEASES-a.md'), '# Release Notes\n')
  repo.commit('packages/a/x.js', note('feat', 'a', 'A one'))
  const r = generate(repo.dir, '--package', 'a', '1.0.0')
  assert.doesNotMatch(r.out, /now default to/)
  assert.match(read(repo.dir, 'RELEASES-a.md'), /A one/)
})

test('a configured file in a folder not yet made is written, folder and all', () => {
  const packages = { a: { paths: ['packages/a/**'], releasesFile: 'docs/a/NOTES.md', changelogFile: 'docs/a/LOG.md' } }
  const { dir, commit } = monorepo({ packages })
  commit('packages/a/x.js', note('feat', 'a', 'A one'))
  assert.strictEqual(generate(dir, '--package', 'a', '1.0.0').status, 0)
  assert.strictEqual(changelog(dir, '--package', 'a', '1.0.0').status, 0)
  assert.match(read(dir, 'docs/a/NOTES.md'), /A one/)
  assert.match(read(dir, 'docs/a/LOG.md'), /A one/)
})

// --- generate-changelog --package -------------------------------------------

test("changelog --package writes only that package's commits, from its own series, to its own file", () => {
  const { dir, git, commit } = monorepo()
  commit('packages/a/x.js', 'feat(a): A one')
  git('tag', 'a@1.0.0')
  commit('packages/b/x.js', 'feat(b): B one')
  commit('packages/a/y.js', 'feat(a): A two')
  commit('packages/common/z.js', 'fix(common): Shared fix')
  commit('docs/readme.md', 'docs: Unclaimed docs')

  const r = changelog(dir, '--package', 'a', '1.1.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /a@1\.0\.0\.\.HEAD/)
  assert.match(r.out, /1 commit\(s\) match no configured package/)
  const log = read(dir, 'packages/a/CHANGELOG.md')
  assert.match(log, /## \[1\.1\.0\]/)
  assert.match(log, /A two/)
  assert.match(log, /Shared fix/)
  assert.doesNotMatch(log, /A one|B one|Unclaimed docs/)
  assert.strictEqual(read(dir, 'CHANGELOG.md'), null)
})

test('changelog --package honours changelogFile and reads the version from dir', () => {
  const packages = { a: { paths: ['packages/a/**'], dir: 'packages/a', changelogFile: 'packages/a/HISTORY.md' } }
  const { dir, commit } = monorepo({ packages })
  fs.mkdirSync(path.join(dir, 'packages/a'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'packages/a/package.json'), JSON.stringify({ name: 'a', version: '2.3.4' }))
  commit('packages/a/x.js', 'feat(a): A one')

  const r = changelog(dir, '--package', 'a')
  assert.strictEqual(r.status, 0, r.out)
  assert.match(read(dir, 'packages/a/HISTORY.md'), /2\.3\.4[\s\S]*A one/)
})

test('changelog --package with no commits claimed prints no unclaimed line — stays silent', () => {
  // Tagged first, so the fixture's own unclaimed `chore: init` is history.
  const { dir, git, commit } = monorepo()
  commit('packages/a/x.js', 'feat(a): A one')
  git('tag', 'a@1.0.0')
  commit('packages/a/y.js', 'feat(a): A two')
  const r = changelog(dir, '--package', 'a', '1.1.0')
  assert.strictEqual(r.status, 0, r.out)
  assert.doesNotMatch(r.out, /match no configured package/)
})

test('changelog --package --retro pairs that package’s tags only', () => {
  const { dir, git, commit } = monorepo()
  commit('packages/a/x.js', 'feat(a): A one')
  git('tag', 'a@1.0.0')
  commit('packages/b/x.js', 'feat(b): B one')
  git('tag', 'v5.0.0')
  commit('packages/a/y.js', 'feat(a): A two')
  git('tag', 'a@1.0.1')

  const r = changelog(dir, '--package', 'a', '--retro')
  assert.strictEqual(r.status, 0, r.out)
  const log = read(dir, 'packages/a/CHANGELOG.md')
  assert.ok(log.indexOf('## [1.0.1]') < log.indexOf('## [1.0.0]'))
  assert.match(log.slice(log.indexOf('## [1.0.1]'), log.indexOf('## [1.0.0]')), /A two/)
  assert.doesNotMatch(log, /B one|5\.0\.0/)
})

for (const [label, script] of [
  ['releases', 'generate-releases.cjs'],
  ['changelog', 'generate-changelog.cjs'],
]) {
  test(`${label}: a bare --package, an unknown package or an unknown flag exits non-zero, writing nothing`, () => {
    const { dir, git, commit } = monorepo()
    commit('packages/a/x.js', note('feat', 'a', 'A one'))
    git('tag', 'v1.0.0')
    commit('packages/a/y.js', note('feat', 'a', 'A two'))
    const before = fs.readdirSync(dir).sort()

    for (const args of [['--package'], ['--package', '--retro'], ['--package', 'c', '1.1.0'], ['--bogus', '1.1.0'], ['1.1.0', '--packge', 'a']]) {
      const r = run(script, dir, ...args)
      assert.strictEqual(r.status, 1, `${args.join(' ')}: ${r.out}`)
      assert.deepStrictEqual(fs.readdirSync(dir).sort(), before, args.join(' '))
    }
    assert.match(run(script, dir, '--bogus', '1.1.0').out, /unknown option --bogus/)
    assert.match(run(script, dir, '--package').out, /--package needs a package name/)
  })
}

// --- init / update carry it through -----------------------------------------

function project(extra = {}) {
  const dir = tmp('pkginit')
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 't', version: '1.0.0' }))
  fs.writeFileSync(
    path.join(dir, CONFIG_FILE),
    JSON.stringify({
      version: 1,
      changelog: { enabled: true, file: 'CHANGELOG.md' },
      releases: { enabled: true, file: 'RELEASES.md', productName: 't', scopeAreas: {} },
      versionHook: true,
      ...extra,
    }),
  )
  return dir
}

const skittership = (dir, cmd) =>
  execFileSync('node', [BIN, cmd, '--yes', '--no-claude-md'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' })

test('init and update write packages back exactly as written', () => {
  const packages = { a: { paths: ['packages/a/**'] }, 'b-c': { tagPrefix: 'bc/', dir: 'pkgs/bc' } }
  for (const cmd of ['init', 'update']) {
    const dir = project({ packages })
    skittership(dir, cmd)
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'))
    assert.deepStrictEqual(cfg.packages, packages, cmd)
  }
})

test('init and update add no packages key where there was none — stays silent', () => {
  for (const cmd of ['init', 'update']) {
    const dir = project()
    skittership(dir, cmd)
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'))
    assert.ok(!('packages' in cfg), cmd)
  }
})

test('init and update write excludePaths back exactly as written', () => {
  for (const cmd of ['init', 'update']) {
    const dir = project({ excludePaths: ['services/**', 'tools/x'] })
    skittership(dir, cmd)
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'))
    assert.deepStrictEqual(cfg.excludePaths, ['services/**', 'tools/x'], cmd)
  }
})

test('init and update add no excludePaths key where there was none — stays silent', () => {
  for (const cmd of ['init', 'update']) {
    const dir = project()
    skittership(dir, cmd)
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, CONFIG_FILE), 'utf8'))
    assert.ok(!('excludePaths' in cfg), cmd)
  }
})
