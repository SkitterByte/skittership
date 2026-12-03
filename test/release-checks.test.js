'use strict'

// release.checks: named check groups that replace `release.test`, each run
// once with RELEASE_SERIES, and RELEASE_CHECKS_DONE=1 handed to the root's
// `<pm> version` so its `preversion` can skip work the groups already did.

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync, spawnSync } = require('node:child_process')

const ASSET_SCRIPTS = path.join(__dirname, '..', 'assets', 'scripts')
const { resolveChecks } = require(path.join(ASSET_SCRIPTS, 'release.cjs'))
const { loadConfig, seriesNames, CONFIG_FILE } = require(path.join(ASSET_SCRIPTS, 'lib', 'config.cjs'))

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), `skittership-${prefix}-`))

// --- config -------------------------------------------------------------------

function configIn(obj) {
  const dir = tmp('chkcfg')
  fs.writeFileSync(path.join(dir, CONFIG_FILE), JSON.stringify(obj))
  return dir
}

test('release.checks, changeIgnore, rootName, autoMajor and zeroMajor are kept as written', () => {
  const release = {
    rootName: 'ereqs',
    checks: { shared: { command: 'sh a.sh', series: '*' }, api: { command: 'sh b.sh', series: ['api'] } },
    changeIgnore: ['specs/**'],
    autoMajor: true,
    zeroMajor: 'strict',
  }
  const cfg = loadConfig(configIn({ packages: { api: {} }, release }))
  assert.deepStrictEqual(cfg.release, release)
  assert.deepStrictEqual(seriesNames(cfg), ['ereqs', 'api'])
})

test('malformed release.checks, changeIgnore, rootName, autoMajor or zeroMajor refuse', () => {
  const bad = [
    [{ checks: [] }, /release\.checks must be an object/],
    [{ checks: { a: 'sh a.sh' } }, /release\.checks\.a must be \{ command, series \}/],
    [{ checks: { a: { command: ' ', series: '*' } } }, /checks\.a\.command must be a non-empty/],
    [{ checks: { a: { command: 'x', series: [] } } }, /checks\.a\.series must be "\*" or a non-empty array/],
    [{ checks: { a: { command: 'x', series: 'all' } } }, /checks\.a\.series must be "\*"/],
    [{ changeIgnore: [] }, /changeIgnore must be a non-empty array/],
    [{ changeIgnore: ['ok', 3] }, /changeIgnore must be a non-empty array/],
    [{ rootName: 'has space' }, /rootName must be a name/],
    [{ autoMajor: 'yes' }, /autoMajor must be true or false/],
    [{ zeroMajor: 'loose' }, /zeroMajor must be "semver" or "strict"/],
    [{ zeroMajor: true }, /zeroMajor must be "semver" or "strict"/],
  ]
  for (const [release, re] of bad) {
    assert.throws(() => loadConfig(configIn({ release })), re, JSON.stringify(release))
  }
})

test('a check group naming an unknown series refuses, listing the known ones', () => {
  const dir = configIn({ packages: { api: {} }, release: { checks: { a: { command: 'x', series: ['apl'] } } } })
  assert.throws(() => loadConfig(dir), /checks\.a\.series names "apl", which is not a series — known: root, api/)
})

test('rootName equal to a package name refuses', () => {
  assert.throws(
    () => loadConfig(configIn({ packages: { api: {} }, release: { rootName: 'api' } })),
    /rootName "api" is also a package name/,
  )
})

test('a package called root with no series keys set stays legal — stays silent', () => {
  const cfg = loadConfig(configIn({ packages: { root: {} }, release: { staged: true } }))
  assert.deepStrictEqual(Object.keys(cfg.packages), ['root'])
})

// --- resolveChecks ------------------------------------------------------------

test('resolveChecks: "*" matches every series, each group once, in config order', () => {
  const checks = {
    shared: { command: 's', series: '*' },
    root: { command: 'r', series: ['root'] },
    api: { command: 'a', series: ['api'] },
    both: { command: 'b', series: ['api', 'root'] },
  }
  const names = (list) => list.map((g) => g.name)
  assert.deepStrictEqual(names(resolveChecks(checks, ['root', 'api'])), ['shared', 'root', 'api', 'both'])
  assert.deepStrictEqual(names(resolveChecks(checks, ['api'])), ['shared', 'api', 'both'])
  assert.deepStrictEqual(names(resolveChecks({ api: checks.api }, ['root'])), [])
  assert.deepStrictEqual(resolveChecks(undefined, ['root']), [])
})

// --- single-series mode -------------------------------------------------------

// A script each check group runs: appends `<group>:<RELEASE_SERIES>` to a log,
// then exits with the code given.
function groupScript() {
  const dir = tmp('chklog')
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

function repo({ release = {}, packages, rootPkg } = {}) {
  const dir = tmp('chkrepo')
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main', '.')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 'T')
  git('config', 'tag.gpgSign', 'false')
  fs.cpSync(ASSET_SCRIPTS, path.join(dir, 'scripts'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(rootPkg || { name: 'mono', private: true }, null, 2) + '\n',
  )
  fs.writeFileSync(
    path.join(dir, CONFIG_FILE),
    JSON.stringify({
      version: 1,
      packages: packages || { api: { dir: 'packages/api', paths: ['packages/api/**'] } },
      release: { test: 'node -e "process.exit(7)"', ...release },
    }),
  )
  fs.mkdirSync(path.join(dir, 'packages/api'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'packages/api/package.json'),
    JSON.stringify({ name: '@x/api', version: '1.0.0' }, null, 2) + '\n',
  )
  git('add', '-A')
  git('commit', '-q', '-m', 'chore: init')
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
  return { status: r.status, out: r.stdout + r.stderr }
}

const tags = (git) => git('tag', '--list').split('\n').filter(Boolean)

test('a package release runs its groups in place of release.test, with RELEASE_SERIES', () => {
  const g = groupScript()
  const { dir, git, commit } = repo({
    release: {
      checks: {
        shared: { command: g.cmd('shared'), series: '*' },
        root: { command: g.cmd('root'), series: ['root'] },
        api: { command: g.cmd('api'), series: ['api'] },
      },
    },
  })
  commit('packages/api/a.js', 'feat(api): a')

  const plan = release(dir, ['api', 'minor'])
  assert.strictEqual(plan.status, 0, plan.out)
  assert.match(plan.out, /# check group: shared/)
  assert.match(plan.out, /# check group: api/)
  assert.doesNotMatch(plan.out, /# check group: root/)
  assert.doesNotMatch(plan.out, /process\.exit\(7\)/)

  // release.test exits 7: reaching a tag proves it did not run.
  const r = release(dir, ['api', 'minor', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(g.read(), ['shared:api', 'api:api'])
  assert.ok(tags(git).includes('api@1.1.0'))
})

test('a failing group commits nothing and names the group', () => {
  const g = groupScript()
  const { dir, git, commit } = repo({
    release: { checks: { shared: { command: g.cmd('shared', 4), series: '*' } } },
  })
  commit('packages/api/a.js', 'feat(api): a')
  const head = git('rev-parse', 'HEAD')
  const r = release(dir, ['api', 'minor', '--yes'])
  assert.strictEqual(r.status, 1, r.out)
  assert.match(r.out, /check group "shared" failed \(exit 4\) — nothing was committed or tagged/)
  assert.strictEqual(git('rev-parse', 'HEAD'), head)
  assert.deepStrictEqual(tags(git), [])
})

test('--skip-tests skips the groups and says so', () => {
  const g = groupScript()
  const { dir, git, commit } = repo({
    release: { checks: { shared: { command: g.cmd('shared', 4), series: '*' } } },
  })
  commit('packages/api/a.js', 'feat(api): a')
  assert.match(release(dir, ['api', 'minor', '--skip-tests']).out, /the check groups will NOT run/)
  const r = release(dir, ['api', 'minor', '--yes', '--skip-tests'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(g.read(), [])
  assert.ok(tags(git).includes('api@1.1.0'))
})

test('no group covering the series: the plan says no checks will run', () => {
  const g = groupScript()
  const { dir } = repo({ release: { checks: { root: { command: g.cmd('root'), series: ['root'] } } } })
  assert.match(release(dir, ['api', 'minor']).out, /no release\.checks group covers api — no checks will run/)
})

test('the root’s version command gets RELEASE_CHECKS_DONE=1 and its version hook still writes notes', () => {
  const g = groupScript()
  const envLog = path.join(tmp('chkenv'), 'env')
  const preversion = `node -e "require('fs').writeFileSync(${JSON.stringify(envLog).replace(/"/g, "'")}, String(process.env.RELEASE_CHECKS_DONE))"`
  const { dir, git, commit } = repo({
    packages: {},
    rootPkg: {
      name: 'app',
      version: '1.0.0',
      scripts: {
        preversion,
        version: 'node scripts/generate-releases.cjs && git add RELEASES.md',
      },
    },
    release: { rootName: 'app', checks: { app: { command: g.cmd('app'), series: ['app'] } } },
  })
  commit('a.txt', 'feat(core): a\n\nRelease-Note: You can do A.')

  const plan = release(dir, ['minor'])
  assert.match(plan.out, /RELEASE_CHECKS_DONE=1 npm version 1\.1\.0/)

  const r = release(dir, ['minor', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.deepStrictEqual(g.read(), ['app:app'])
  assert.strictEqual(fs.readFileSync(envLog, 'utf8'), '1')
  assert.match(fs.readFileSync(path.join(dir, 'RELEASES.md'), 'utf8'), /You can do A/)
  assert.strictEqual(git('rev-parse', 'v1.1.0^{commit}'), git('rev-parse', 'HEAD'))
})

test('without release.checks the root’s version command gets no RELEASE_CHECKS_DONE — stays silent', () => {
  const envLog = path.join(tmp('chkenv'), 'env')
  const preversion = `node -e "require('fs').writeFileSync(${JSON.stringify(envLog).replace(/"/g, "'")}, String(process.env.RELEASE_CHECKS_DONE))"`
  const { dir, commit } = repo({
    packages: {},
    rootPkg: { name: 'app', version: '1.0.0', scripts: { preversion } },
    release: { test: 'node -e "process.exit(0)"' },
  })
  commit('a.txt', 'feat(core): a')
  const plan = release(dir, ['minor'])
  assert.doesNotMatch(plan.out, /RELEASE_CHECKS_DONE|check group/)
  const r = release(dir, ['minor', '--yes'])
  assert.strictEqual(r.status, 0, r.out)
  assert.strictEqual(fs.readFileSync(envLog, 'utf8'), 'undefined')
})
