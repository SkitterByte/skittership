'use strict'

// release.cjs --changed: one run over every release series (the root plus
// each package), cutting the ones that changed since their own last tag.

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')

const ASSET_SCRIPTS = path.join(__dirname, '..', 'assets', 'scripts')
const { parseChangedArgs, resolveChanged, selectChanges, applyInferred, guardMajors } = require(path.join(ASSET_SCRIPTS, 'release.cjs'))

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `skittership-${prefix}-`))

// --- pure ---------------------------------------------------------------------

test('parseChangedArgs: series flags, repeated --skip, and the simple flags', () => {
  const opts = parseChangedArgs(
    ['--changed', '--root', 'minor', '--pkg', '1.2.3', '--skip', 'web', '--skip', 'web', '--force', '--json'],
    ['root', 'pkg', 'web'],
  )
  assert.deepStrictEqual(opts.flags, { root: 'minor', pkg: '1.2.3' })
  assert.deepStrictEqual(opts.skips, ['web'])
  assert.strictEqual(opts.force, true)
  assert.strictEqual(opts.json, true)
  assert.strictEqual(opts.yes, false)
})

test('parseChangedArgs: refusals', () => {
  assert.throws(() => parseChangedArgs(['--changed', '--root', 'minor', '--push']), /--push needs --yes/)
  assert.throws(() => parseChangedArgs(['--changed', '--root']), /--root needs a bump/)
  assert.throws(() => parseChangedArgs(['--changed', '--root', '--yes']), /--root needs a bump/)
  assert.throws(() => parseChangedArgs(['--changed', '--skip']), /--skip needs a series name/)
  assert.throws(() => parseChangedArgs(['--changed', '--root', 'minor', '--root', 'patch']), /--root is given twice/)
  assert.throws(() => parseChangedArgs(['--changed', 'minor']), /usage: release\.cjs --changed/)
  assert.throws(() => parseChangedArgs(['--changed'], ['root', 'yes']), /series "yes" has the same name as a flag/)
  assert.throws(() => parseChangedArgs(['--changed'], ['root', 'auto']), /series "auto" has the same name as a flag/)
  assert.throws(() => parseChangedArgs(['--changed', '--allow-major']), /--allow-major needs --auto/)
})

test('parseChangedArgs: --auto and --allow-major', () => {
  const opts = parseChangedArgs(['--changed', '--auto', '--allow-major', '--root', 'patch'], ['root'])
  assert.strictEqual(opts.auto, true)
  assert.strictEqual(opts.allowMajor, true)
  assert.deepStrictEqual(opts.flags, { root: 'patch' })
})

test('applyInferred: changed series inferred, flags win, skips and unchanged left alone', () => {
  const series = [
    { name: 'a', changed: true, current: '1.0.0', changes: ['h1\0feat: x\0'] },
    { name: 'b', changed: true, current: '1.0.0', changes: ['h2\0feat: y\0'] },
    { name: 'c', changed: true, current: '1.0.0', changes: ['h3\0fix!: z\0'] },
    { name: 'd', changed: false, current: '1.0.0', changes: [] },
  ]
  const { flags, reasons } = applyInferred(series, { b: 'patch' }, ['c'])
  assert.deepStrictEqual(flags, { a: 'minor', b: 'patch' })
  assert.strictEqual(reasons.a.source, 'inferred')
  assert.deepStrictEqual(reasons.a.commits, [{ hash: 'h1', subject: 'feat: x' }])
  assert.strictEqual(reasons.b.source, 'explicit')
  assert.ok(!('c' in reasons) && !('d' in reasons))
})

test('guardMajors: an inferred major refuses unless allowed; explicit majors pass', () => {
  const inferred = { name: 'root', cut: true, bump: 'major', bumpReason: { source: 'inferred', commits: [{ hash: 'abcdef12', subject: 'fix!: x' }] } }
  assert.throws(() => guardMajors([inferred]), /inferred major: root ← fix!: x \(abcdef1\) — .*--allow-major/)
  assert.doesNotThrow(() => guardMajors([inferred], { allowMajor: true }))
  assert.doesNotThrow(() => guardMajors([inferred], { autoMajor: true }))
  const explicit = { ...inferred, bumpReason: { source: 'explicit', commits: [] } }
  assert.doesNotThrow(() => guardMajors([explicit]))
  assert.doesNotThrow(() => guardMajors([{ ...inferred, cut: false }]))
})

const S = (name, changed, baseTag = `${name}@1.0.0`) => ({ name, changed, baseTag })

test('resolveChanged: cuts the flagged changed series, in the given order', () => {
  const r = resolveChanged([S('pkg', true), S('root', true)], { root: 'minor', pkg: 'patch' }, [], false)
  assert.deepStrictEqual(r.cut, ['pkg', 'root'])
  assert.deepStrictEqual(r.states, { pkg: 'changed', root: 'changed' })
})

test('resolveChanged: every changed series without a flag is named in one refusal', () => {
  assert.throws(
    () => resolveChanged([S('pkg', true), S('web', true), S('root', true)], { root: 'minor' }, [], false),
    /changed with no bump: pkg, web — give each/,
  )
  const r = resolveChanged([S('pkg', true), S('root', true)], { root: 'minor' }, ['pkg'], false)
  assert.deepStrictEqual(r.cut, ['root'])
  assert.strictEqual(r.states.pkg, 'skipped')
})

test('resolveChanged: an unchanged flagged series refuses unless --force', () => {
  const series = [S('pkg', false), S('root', false, 'v1.0.0')]
  assert.throws(() => resolveChanged(series, { root: 'minor' }, [], false), /nothing changed since the last tag: root \(v1\.0\.0\)/)
  const r = resolveChanged(series, { root: 'minor' }, [], true)
  assert.deepStrictEqual(r.cut, ['root'])
  assert.strictEqual(r.states.root, 'unchanged')
})

test('resolveChanged: unknown series, a flag plus a skip, and nothing to cut refuse', () => {
  const series = [S('pkg', false), S('root', false)]
  assert.throws(() => resolveChanged(series, { nope: 'minor' }, [], false), /unknown series: nope — known: pkg, root/)
  assert.throws(() => resolveChanged(series, {}, ['nope'], false), /unknown series: nope/)
  assert.throws(() => resolveChanged(series, { pkg: 'patch' }, ['pkg'], true), /pkg: given both a bump and --skip/)
  assert.throws(() => resolveChanged(series, {}, [], false), /nothing to cut/)
})

test('selectChanges: ignored files, release commits and the attribution', () => {
  const c = (subject, files) => ({ line: `h\0${subject}\0`, files })
  const walked = [
    c('feat: a', ['src/a.js']),
    c('docs: b', ['specs/b.md']),
    c('chore(release): pkg@1.0.1', ['packages/pkg/package.json']),
    c('chore: empty', []),
  ]
  const ignore = (f) => f.startsWith('specs/')
  const isReleaseCommit = (s) => s === 'chore(release): pkg@1.0.1'
  assert.deepStrictEqual(selectChanges(walked, { own: () => true, ignore, isReleaseCommit }), [
    'h\0feat: a\0',
    'h\0chore: empty\0',
  ])
  assert.deepStrictEqual(
    selectChanges(walked, { own: (files) => files.some((f) => f.startsWith('src/')), ignore, isReleaseCommit }),
    ['h\0feat: a\0'],
  )
  assert.strictEqual(selectChanges(walked, { own: () => true }).length, 4)
})

// --- fixture: a root series and one package -----------------------------------

function repo({ release = {}, excludePaths = ['packages/pkg/**'], tagged = true } = {}) {
  const dir = tmp('changed')
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main', '.')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 'T')
  git('config', 'tag.gpgSign', 'false')
  fs.cpSync(ASSET_SCRIPTS, path.join(dir, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', version: '1.0.0' }, null, 2) + '\n')
  fs.writeFileSync(
    path.join(dir, 'skittership.config.json'),
    JSON.stringify({
      version: 1,
      packages: { pkg: { dir: 'packages/pkg', paths: ['packages/pkg/**', 'shared/**'] } },
      ...(excludePaths ? { excludePaths } : {}),
      release: { test: 'node -e "process.exit(0)"', changeIgnore: ['specs/**', '*.md'], ...release },
    }),
  )
  fs.mkdirSync(path.join(dir, 'packages/pkg'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'packages/pkg/package.json'),
    JSON.stringify({ name: '@x/pkg', version: '1.0.0' }, null, 2) + '\n',
  )
  git('add', '-A')
  git('commit', '-q', '-m', 'chore: init')
  if (tagged) {
    git('tag', 'v1.0.0')
    git('tag', 'pkg@1.0.0')
  }
  const commit = (file, message) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), `${Math.random()}\n`)
    git('add', '--', file)
    git('commit', '-q', '-m', message)
  }
  return { dir, git, commit }
}

function release(dir, args) {
  const { RELEASE_BASE_TAG: _a, RELEASE_CHECKS_DONE: _b, RELEASE_SERIES: _c, ...base } = process.env
  const r = spawnSync('node', ['scripts/release.cjs', ...args], { cwd: dir, encoding: 'utf8', env: base })
  return { status: r.status, stdout: r.stdout, out: r.stdout + r.stderr }
}

const tags = (git) => git('tag', '--list').split('\n').filter(Boolean).sort()

test('--changed --root minor --pkg patch plans both, package first, and changes nothing', () => {
  const { dir, git, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')
  const head = git('rev-parse', 'HEAD')

  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /pkg +changed +1\.0\.0 → 1\.0\.1 +tag pkg@1\.0\.1 +\(base: pkg@1\.0\.0, 1 commit\(s\) since\)/)
  assert.match(r.out, /root +changed +1\.0\.0 → 1\.1\.0 +tag v1\.1\.0 +\(base: v1\.0\.0, 1 commit\(s\) since\)/)
  assert.ok(r.out.indexOf('    pkg@1.0.1') < r.out.indexOf('    v1.1.0'), r.out)
  const pushes = r.out.slice(r.out.indexOf('then, yourself'))
  assert.match(pushes, /git push origin main\n {4}git push origin pkg@1\.0\.1\n {4}git push origin v1\.1\.0/)
  assert.doesNotMatch(pushes.split('\n').slice(1).join('\n'), /--tags|--follow-tags/)
  assert.match(r.out, /plan only — nothing changed/)
  assert.strictEqual(git('rev-parse', 'HEAD'), head)
  assert.strictEqual(git('status', '--porcelain'), '')
  assert.deepStrictEqual(tags(git), ['pkg@1.0.0', 'v1.0.0'])
})

test('a root whose only commits touch changeIgnore paths is unchanged: refused, then cut plan with --force', () => {
  const { dir, commit } = repo()
  commit('specs/x/00-overview.md', 'docs(spec): x')
  commit('README.md', 'docs: readme')

  const r = release(dir, ['--changed', '--root', 'minor'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /nothing changed since the last tag: root \(v1\.0\.0\) — drop its flag, or --force/)

  const forced = release(dir, ['--changed', '--root', 'minor', '--force'])
  assert.strictEqual(forced.status, 0, forced.out)
  assert.match(forced.out, /root +unchanged +1\.0\.0 → 1\.1\.0/)
  assert.match(forced.out, /--force — cutting root with no change/)
})

test('a changed series with no flag is refused by name, and --skip gets past it', () => {
  const { dir, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')

  const r = release(dir, ['--changed', '--root', 'minor'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /✖ release: changed with no bump: pkg — /)

  const none = release(dir, ['--changed'])
  assert.match(none.out, /changed with no bump: pkg, root/)

  const skipped = release(dir, ['--changed', '--root', 'minor', '--skip', 'pkg'])
  assert.strictEqual(skipped.status, 0, skipped.out)
  assert.match(skipped.out, /pkg +skipped/)
  assert.doesNotMatch(skipped.out, /git push origin pkg@/)
})

test('unknown series and nothing to cut refuse', () => {
  const { dir } = repo()
  const unknown = release(dir, ['--changed', '--nope', 'minor'])
  assert.strictEqual(unknown.status, 1)
  assert.match(unknown.out, /unknown series: nope — known: pkg, root/)
  assert.match(release(dir, ['--changed', '--skip', 'nope']).out, /unknown series: nope/)
  const nothing = release(dir, ['--changed'])
  assert.strictEqual(nothing.status, 1)
  assert.match(nothing.out, /nothing to cut/)
})

test('a commit under a path both series share marks both changed', () => {
  const { dir, commit } = repo()
  commit('shared/x.js', 'feat(shared): x')
  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /pkg +changed/)
  assert.match(r.out, /root +changed/)
})

test('a package’s own release commit does not mark the root changed', () => {
  // No excludePaths, so only the release-commit rule can leave it out.
  const { dir, git, commit } = repo({ excludePaths: null })
  commit('packages/pkg/package.json', 'chore(release): pkg@1.0.1')
  git('tag', 'pkg@1.0.1')
  const r = release(dir, ['--changed', '--root', 'minor'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /nothing changed since the last tag: root/)
})

test('a release-shaped subject naming no real tag is still a change', () => {
  const { dir, commit } = repo({ excludePaths: null })
  commit('src/a.js', 'chore(release): pkg@9.9.9')
  const r = release(dir, ['--changed', '--root', 'minor'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /root +changed/)
})

test('a series with no earlier tag counts as changed — stays silent', () => {
  const { dir } = repo({ tagged: false })
  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /pkg +changed .*\(base: no earlier tag\)/)
  assert.match(r.out, /root +changed .*\(base: no earlier tag\)/)
  assert.doesNotMatch(r.out, /✖/)
})

test('the plan lists the check groups once, with the series being cut', () => {
  const { dir, commit } = repo({
    release: {
      checks: {
        shared: { command: 'sh shared.sh', series: '*' },
        root: { command: 'sh root.sh', series: ['root'] },
        pkg: { command: 'sh pkg.sh', series: ['pkg'] },
      },
    },
  })
  commit('packages/pkg/a.js', 'feat(pkg): a')
  const r = release(dir, ['--changed', '--pkg', 'patch'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /sh shared\.sh +# check group: shared\n {4}sh pkg\.sh +# check group: pkg\n {4}\(RELEASE_SERIES=pkg\)/)
  assert.doesNotMatch(r.out, /root\.sh/)
})

test('--json prints the planned series on stdout', () => {
  const { dir, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  const r = release(dir, ['--changed', '--pkg', 'patch', '--json'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(JSON.parse(r.stdout), {
    series: [
      {
        name: 'pkg',
        version: '1.0.1',
        tag: 'pkg@1.0.1',
        baseTag: 'pkg@1.0.0',
        commits: 1,
        bump: 'patch',
        bumpReason: null,
        commit: null,
      },
    ],
    checks: ['release.test'],
    pushed: false,
  })
})

// --- cutting ------------------------------------------------------------------

// A script each check group runs: appends `<group>:<RELEASE_SERIES>` to a log,
// then exits with the code given.
function groupScript() {
  const dir = tmp('chglog')
  const log = path.join(dir, 'log')
  const script = path.join(dir, 'group.cjs')
  fs.writeFileSync(
    script,
    `const [name, code] = process.argv.slice(2)
require('fs').appendFileSync(${JSON.stringify(log)}, name + ':' + process.env.RELEASE_SERIES + '\\n')
process.exit(Number(code || 0))
`,
  )
  const cmd = (name, code = 0) => `node ${JSON.stringify(script)} ${name} ${code}`
  const read = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [])
  return { cmd, read }
}

/** Give the fixture's root package.json scripts, committed. */
function rootScripts(dir, git, scripts) {
  const file = path.join(dir, 'package.json')
  const json = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...json, scripts }, null, 2) + '\n')
  git('add', '--', 'package.json')
  git('commit', '-q', '-m', 'chore: scripts')
}

function addRemote(git) {
  const origin = tmp('chgorigin')
  execFileSync('git', ['init', '-q', '--bare', origin])
  const hook = path.join(origin, 'hooks', 'pre-receive')
  fs.writeFileSync(hook, `#!/bin/sh\nwc -l | tr -d ' ' >> "${path.join(origin, 'pushes.log')}"\n`)
  fs.chmodSync(hook, 0o755)
  git('remote', 'add', 'origin', origin)
  return origin
}

test('--yes cuts both: the package first, then the root, two commits and two tags', () => {
  const { dir, git, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')

  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(git('log', '-2', '--format=%s').split('\n'), ['1.1.0', 'chore(release): pkg@1.0.1'])
  assert.strictEqual(git('rev-parse', 'pkg@1.0.1^{commit}'), git('rev-parse', 'HEAD~1'))
  assert.strictEqual(git('rev-parse', 'v1.1.0^{commit}'), git('rev-parse', 'HEAD'))
  assert.strictEqual(git('status', '--porcelain'), '')
  assert.match(r.out, /✅ Cut pkg@1\.0\.1 \([0-9a-f]{7}\), v1\.1\.0 \([0-9a-f]{7}\)/)
  assert.match(r.out, /git push origin main\n {2}git push origin pkg@1\.0\.1\n {2}git push origin v1\.1\.0/)
})

test('--push pushes the branch once, then one push per tag, in cut order', () => {
  const { dir, git, commit } = repo()
  const origin = addRemote(git)
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')

  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch', '--yes', '--push'])
  assert.strictEqual(r.status, 0, r.out)
  const remote = (...args) => execFileSync('git', args, { cwd: origin, encoding: 'utf8' }).trim()
  assert.strictEqual(remote('rev-parse', 'main'), git('rev-parse', 'HEAD'))
  assert.strictEqual(remote('rev-parse', 'pkg@1.0.1^{commit}'), git('rev-parse', 'HEAD~1'))
  assert.strictEqual(remote('rev-parse', 'v1.1.0^{commit}'), git('rev-parse', 'HEAD'))
  assert.deepStrictEqual(fs.readFileSync(path.join(origin, 'pushes.log'), 'utf8').trim().split('\n'), ['1', '1', '1'])
  assert.ok(r.out.indexOf('→ git push origin pkg@1.0.1') < r.out.indexOf('→ git push origin v1.1.0'), r.out)
})

test('a failing check group cuts nothing: no bump, no notes, no commit, no tag', () => {
  const g = groupScript()
  const { dir, git, commit } = repo({ release: { checks: { shared: { command: g.cmd('shared', 5), series: '*' } } } })
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')
  const head = git('rev-parse', 'HEAD')

  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch', '--yes'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /check group "shared" failed \(exit 5\) — nothing was cut/)
  assert.strictEqual(git('rev-parse', 'HEAD'), head)
  assert.strictEqual(git('status', '--porcelain'), '')
  assert.deepStrictEqual(tags(git), ['pkg@1.0.0', 'v1.0.0'])
})

test('each check group runs exactly once, covering the series being cut', () => {
  const checks = (g) => ({
    shared: { command: g.cmd('shared'), series: '*' },
    root: { command: g.cmd('root'), series: ['root'] },
    pkg: { command: g.cmd('pkg'), series: ['pkg'] },
  })
  const both = groupScript()
  const a = repo({ release: { checks: checks(both) } })
  a.commit('packages/pkg/a.js', 'feat(pkg): a')
  a.commit('src/b.js', 'feat(core): b')
  const r = release(a.dir, ['--changed', '--root', 'minor', '--pkg', 'patch', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(both.read(), ['shared:pkg,root', 'root:pkg,root', 'pkg:pkg,root'])

  const pkgOnly = groupScript()
  const b = repo({ release: { checks: checks(pkgOnly) } })
  b.commit('packages/pkg/a.js', 'feat(pkg): a')
  const r2 = release(b.dir, ['--changed', '--pkg', 'patch', '--yes'])
  assert.strictEqual(r2.status, 0, r2.out)
  assert.deepStrictEqual(pkgOnly.read(), ['shared:pkg', 'pkg:pkg'])
})

test('with no release.checks, release.test runs once for the whole run', () => {
  const g = groupScript()
  const { dir, commit } = repo({ release: { test: g.cmd('test') } })
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')
  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(g.read(), ['test:pkg,root'])
})

test('the root’s version command gets RELEASE_CHECKS_DONE=1, and its version hook still writes notes', () => {
  const envLog = path.join(tmp('chgenv'), 'env')
  const { dir, git, commit } = repo()
  rootScripts(dir, git, {
    preversion: `node -e "require('fs').writeFileSync('${envLog}', String(process.env.RELEASE_CHECKS_DONE))"`,
    version: 'node scripts/generate-releases.cjs && git add RELEASES.md',
  })
  commit('src/b.js', 'feat(core): b\n\nRelease-Note: You can do B.')

  const r = release(dir, ['--changed', '--root', 'minor', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.strictEqual(fs.readFileSync(envLog, 'utf8'), '1')
  assert.match(fs.readFileSync(path.join(dir, 'RELEASES.md'), 'utf8'), /## 1\.1\.0[\s\S]*You can do B/)
  assert.strictEqual(git('rev-parse', 'v1.1.0^{commit}'), git('rev-parse', 'HEAD'))
})

test('a failed second cut keeps the first, names both halves, and a re-run plans only the second', () => {
  const { dir, git, commit } = repo()
  rootScripts(dir, git, { preversion: 'node -e "process.exit(1)"' })
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')

  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch', '--yes'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /cutting root failed: /)
  assert.match(r.out, /cut: {5}pkg@1\.0\.1 — these keep their commits and tags/)
  assert.match(r.out, /not cut: root/)
  assert.ok(tags(git).includes('pkg@1.0.1'))
  assert.ok(!tags(git).includes('v1.1.0'))
  assert.strictEqual(git('log', '-1', '--format=%s'), 'chore(release): pkg@1.0.1')

  const again = release(dir, ['--changed', '--root', 'minor'])
  assert.strictEqual(again.status, 0, again.out)
  assert.match(again.out, /pkg +unchanged/)
  assert.match(again.out, /root +changed/)
  assert.doesNotMatch(again.out, /git push origin pkg@/)
})

test('--json after a cut prints each series with its commit', () => {
  const { dir, git, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')
  const r = release(dir, ['--changed', '--root', 'minor', '--pkg', 'patch', '--yes', '--json'])
  assert.strictEqual(r.status, 0, r.out)
  const result = JSON.parse(r.stdout)
  assert.deepStrictEqual(
    result.series.map((s) => [s.name, s.version, s.tag, s.baseTag, s.commits]),
    [
      ['pkg', '1.0.1', 'pkg@1.0.1', 'pkg@1.0.0', 1],
      ['root', '1.1.0', 'v1.1.0', 'v1.0.0', 1],
    ],
  )
  assert.strictEqual(result.series[0].commit, git('rev-parse', 'HEAD~1'))
  assert.strictEqual(result.series[1].commit, git('rev-parse', 'HEAD'))
  assert.deepStrictEqual(result.checks, ['release.test'])
  assert.strictEqual(result.pushed, false)
})

// --- --auto -------------------------------------------------------------------

test('--auto: chore/ci/test commits and Release-Note: none plan patch', () => {
  const { dir, commit } = repo()
  commit('src/a.js', 'chore: tidy')
  commit('src/b.js', 'ci: cache')
  commit('src/c.js', 'test: more\n\nRelease-Note: none')
  const r = release(dir, ['--changed', '--auto'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /root +changed +1\.0\.0 → 1\.0\.1 .* patch ← no feat or breaking change/)
})

test('--auto: one feat plans minor and the plan names that commit', () => {
  const { dir, git, commit } = repo()
  commit('src/a.js', 'fix: a\n\nRelease-Note: A is fixed.')
  commit('src/b.js', 'feat(tasks): sort-by')
  const hash = git('rev-parse', '--short=7', 'HEAD')
  const r = release(dir, ['--changed', '--auto'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, new RegExp(`root +changed +1\\.0\\.0 → 1\\.1\\.0 .* minor ← feat\\(tasks\\): sort-by \\(${hash}\\)`))
})

test('--auto: fix!: plans major, --yes refuses until --allow-major or autoMajor, and the refusal cuts nothing', () => {
  const { dir, git, commit } = repo()
  commit('src/a.js', 'fix!: drop the old flag')
  const head = git('rev-parse', 'HEAD')

  const plan = release(dir, ['--changed', '--auto'])
  assert.strictEqual(plan.status, 0, plan.out)
  assert.match(plan.out, /root +changed +1\.0\.0 → 2\.0\.0 .* major ← fix!: drop the old flag/)
  assert.match(plan.out, /note: +inferred major for root — --yes refuses without --allow-major/)

  const refused = release(dir, ['--changed', '--auto', '--yes'])
  assert.strictEqual(refused.status, 1, refused.out)
  assert.match(refused.out, /✖ release: inferred major: root ← fix!: drop the old flag/)
  assert.strictEqual(git('rev-parse', 'HEAD'), head)
  assert.deepStrictEqual(tags(git), ['pkg@1.0.0', 'v1.0.0'])
  assert.strictEqual(git('status', '--porcelain'), '')

  const allowed = release(dir, ['--changed', '--auto', '--allow-major', '--yes'])
  assert.strictEqual(allowed.status, 0, allowed.out)
  assert.ok(tags(git).includes('v2.0.0'), allowed.out)
})

test('--auto: release.autoMajor lets an inferred major through', () => {
  const { dir, git, commit } = repo({ release: { autoMajor: true } })
  commit('src/a.js', 'feat!: new api')
  const r = release(dir, ['--changed', '--auto', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.ok(tags(git).includes('v2.0.0'), r.out)
})

test('--auto: an explicit major is not guarded', () => {
  const { dir, git, commit } = repo()
  commit('src/a.js', 'fix: a')
  const r = release(dir, ['--changed', '--auto', '--root', 'major', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.ok(tags(git).includes('v2.0.0'), r.out)
})

test('--auto: two series with different inferred bumps are each cut in one run', () => {
  const { dir, git, commit } = repo()
  commit('packages/pkg/a.js', 'fix(pkg): a')
  commit('src/b.js', 'feat(core): b')
  const r = release(dir, ['--changed', '--auto', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(tags(git), ['pkg@1.0.0', 'pkg@1.0.1', 'v1.0.0', 'v1.1.0'])
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'packages/pkg/package.json'), 'utf8')).version, '1.0.1')
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '1.1.0')
})

test('--auto: an explicit flag overrides inference, and --skip still skips', () => {
  const { dir, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  commit('src/b.js', 'feat(core): b')
  const r = release(dir, ['--changed', '--auto', '--root', 'patch', '--skip', 'pkg'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /root +changed +1\.0\.0 → 1\.0\.1 .* patch \(given\)/)
  assert.match(r.out, /pkg +skipped/)
  assert.doesNotMatch(r.out, /pkg@1\.1\.0/)
})

test('--auto: an unparsed commit counts as patch and is listed', () => {
  const { dir, commit } = repo()
  commit('src/a.js', 'Update some things')
  const r = release(dir, ['--changed', '--auto'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /root +changed +1\.0\.0 → 1\.0\.1 .* patch ← no feat or breaking change/)
  assert.match(r.out, /unparsed: [0-9a-f]{7} Update some things +# counted as patch/)
})

test('--auto: a 0.x series shifts down a level under the default zeroMajor', () => {
  const { dir, git, commit } = repo()
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'app', version: '0.3.0' }, null, 2) + '\n')
  git('add', '--', 'package.json')
  git('commit', '-q', '-m', 'chore: zero')
  git('tag', 'v0.3.0')
  commit('src/a.js', 'fix!: x')
  const r = release(dir, ['--changed', '--auto', '--skip', 'pkg'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /root +changed +0\.3\.0 → 0\.4\.0 .* minor ← fix!: x \([0-9a-f]{7}\) \(0\.x: one level down\)/)
})

test('--auto --json carries bump and bumpReason per series', () => {
  const { dir, git, commit } = repo()
  commit('src/b.js', 'feat(core): b')
  const hash = git('rev-parse', '--short', 'HEAD') // the walk's %h
  const r = release(dir, ['--changed', '--auto', '--json'])
  assert.strictEqual(r.status, 0, r.out)
  const [root] = JSON.parse(r.stdout).series
  assert.strictEqual(root.name, 'root')
  assert.strictEqual(root.bump, 'minor')
  assert.deepStrictEqual(root.bumpReason, {
    source: 'inferred',
    commits: [{ hash, subject: 'feat(core): b' }],
    unparsed: [],
  })
})

test('--auto: an unchanged series is not bumped and not reported as needing one — stays silent', () => {
  const { dir, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  const r = release(dir, ['--changed', '--auto', '--json'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /root +unchanged +1\.0\.0 +\(base/)
  assert.doesNotMatch(r.out, /changed with no bump/)
  assert.doesNotMatch(r.out, /root .*←/)
  assert.deepStrictEqual(JSON.parse(r.stdout).series.map((s) => s.name), ['pkg'])
})

// --- single-series auto -------------------------------------------------------

test('release.cjs auto infers the root bump over the same commits --changed uses', () => {
  const { dir, commit } = repo()
  commit('packages/pkg/a.js', 'feat!: pkg only — excluded from the root')
  commit('specs/x.md', 'feat: ignored by changeIgnore')
  commit('src/b.js', 'feat(core): b')
  const r = release(dir, ['auto'])
  assert.strictEqual(r.status, 0, r.out)
  assert.match(r.out, /release: app +1\.0\.0 → 1\.1\.0/)
  assert.match(r.out, /bump: +minor ← feat\(core\): b \([0-9a-f]{7}\)$/m)
})

test('release.cjs <package> auto infers the package bump, and --json carries it', () => {
  const { dir, commit } = repo()
  commit('packages/pkg/a.js', 'fix(pkg): a')
  const r = release(dir, ['pkg', 'auto', '--json'])
  assert.strictEqual(r.status, 0, r.out)
  const out = JSON.parse(r.stdout)
  assert.strictEqual(out.version, '1.0.1')
  assert.strictEqual(out.bump, 'patch')
  assert.deepStrictEqual(out.bumpReason, { source: 'inferred', commits: [], unparsed: [] })
})

test('release.cjs auto refuses when nothing changed: there is nothing to infer', () => {
  const { dir, commit } = repo()
  commit('packages/pkg/a.js', 'feat(pkg): a')
  const r = release(dir, ['auto'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /✖ release: nothing changed since v1\.0\.0 — nothing to infer/)
})

test('release.cjs auto: an inferred major refuses under --yes until --allow-major', () => {
  const { dir, git, commit } = repo()
  commit('src/a.js', 'fix!: x')
  const plan = release(dir, ['auto'])
  assert.match(plan.out, /note: +inferred major — --yes refuses without --allow-major/)
  const refused = release(dir, ['auto', '--yes'])
  assert.strictEqual(refused.status, 1, refused.out)
  assert.match(refused.out, /inferred major: root ← fix!: x/)
  assert.deepStrictEqual(tags(git), ['pkg@1.0.0', 'v1.0.0'])
  const cut = release(dir, ['auto', '--yes', '--allow-major'])
  assert.strictEqual(cut.status, 0, cut.out)
  assert.ok(tags(git).includes('v2.0.0'), cut.out)
})

test('--allow-major without auto refuses', () => {
  const { dir } = repo()
  const r = release(dir, ['minor', '--allow-major'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /--allow-major needs auto/)
})
