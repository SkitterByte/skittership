'use strict'

// scripts/install-global.cjs: the latest tag as this machine's `skittership`.
// Every test runs over temporary directories, with --skip-install.

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const { install, decideLink, parseArgs, onPath, Refusal } = require(
  path.join(__dirname, '..', 'scripts', 'install-global.cjs'),
)

const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `skittership-${prefix}-`)))

// --- pure ---------------------------------------------------------------------

test('parseArgs: --tag, --skip-install, and refusals', () => {
  assert.deepStrictEqual(parseArgs(['--tag', 'v1.0.0', '--skip-install']), { tag: 'v1.0.0', skipInstall: true })
  assert.throws(() => parseArgs(['--tag']), /--tag needs a tag name/)
  assert.throws(() => parseArgs(['--nope']), /unknown option --nope/)
})

test('decideLink: create, keep, replace ours, refuse anything else', () => {
  const dir = '/i'
  const target = '/i/bin/skittership.js'
  assert.deepStrictEqual(decideLink(null, target, dir), { action: 'create' })
  assert.deepStrictEqual(decideLink({ kind: 'symlink', to: target }, target, dir), { action: 'keep' })
  assert.deepStrictEqual(decideLink({ kind: 'symlink', to: '/i/old.js' }, target, dir), { action: 'replace' })
  assert.strictEqual(decideLink({ kind: 'symlink', to: '/iother/x.js' }, target, dir).action, 'refuse')
  assert.strictEqual(decideLink({ kind: 'other' }, target, dir).action, 'refuse')
})

test('onPath matches the directory exactly', () => {
  assert.strictEqual(onPath('/a/bin', ['/x', '/a/bin'].join(path.delimiter)), true)
  assert.strictEqual(onPath('/a/bin', '/a/bin2'), false)
})

// --- fixture ------------------------------------------------------------------

function fixture() {
  const repo = tmp('gsrc')
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim()
  git('init', '-q', '-b', 'main', '.')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 'T')
  git('config', 'tag.gpgSign', 'false')
  const release = (version) => {
    fs.mkdirSync(path.join(repo, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(repo, 'bin', 'skittership.js'), `console.log(${JSON.stringify(version)})\n`)
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'x', version }) + '\n')
    git('add', '-A')
    git('commit', '-q', '-m', version)
    git('tag', `v${version}`)
  }
  const home = tmp('ghome')
  const env = {
    SKITTERSHIP_GLOBAL_DIR: path.join(home, 'share', 'skittership'),
    SKITTERSHIP_BIN_DIR: path.join(home, 'bin'),
    PATH: path.join(home, 'bin'),
  }
  const lines = []
  const run = (args = []) => install(['--skip-install', ...args], { env, cwd: repo, out: (l) => lines.push(l) })
  const bin = path.join(env.SKITTERSHIP_BIN_DIR, 'skittership')
  const target = path.join(env.SKITTERSHIP_GLOBAL_DIR, 'bin', 'skittership.js')
  return { repo, git, release, env, run, lines, bin, target }
}

// --- installing ---------------------------------------------------------------

test('a first install clones at the latest tag and links the command', () => {
  const f = fixture()
  f.release('1.0.0')
  f.release('1.1.0')
  f.git('commit', '-q', '--allow-empty', '-m', 'unreleased work')
  const r = f.run()
  assert.strictEqual(r.tag, 'v1.1.0')
  assert.strictEqual(fs.readlinkSync(f.bin), f.target)
  assert.match(fs.readFileSync(f.target, 'utf8'), /1\.1\.0/)
  assert.match(f.lines.join('\n'), /skittership 1\.1\.0 \(v1\.1\.0\) → /)
  assert.ok(fs.statSync(f.target).mode & 0o111, 'the entry point is executable')
  assert.strictEqual(execFileSync('git', ['status', '--porcelain'], { cwd: f.env.SKITTERSHIP_GLOBAL_DIR, encoding: 'utf8' }), '')
})

test('a later tag moves the install; an older --tag is honoured', () => {
  const f = fixture()
  f.release('1.0.0')
  f.run()
  f.release('2.0.0')
  assert.strictEqual(f.run().tag, 'v2.0.0')
  assert.match(fs.readFileSync(f.target, 'utf8'), /2\.0\.0/)
  assert.strictEqual(f.run(['--tag', 'v1.0.0']).tag, 'v1.0.0')
  assert.match(fs.readFileSync(f.target, 'utf8'), /1\.0\.0/)
})

test('a tag on a branch other than main is not picked', () => {
  const f = fixture()
  f.release('1.0.0')
  f.git('switch', '-q', '-c', 'side')
  f.release('9.0.0')
  f.git('switch', '-q', 'main')
  assert.strictEqual(f.run().tag, 'v1.0.0')
})

test('an existing symlink into the install is replaced', () => {
  const f = fixture()
  f.release('1.0.0')
  fs.mkdirSync(f.env.SKITTERSHIP_BIN_DIR, { recursive: true })
  fs.symlinkSync(path.join(f.env.SKITTERSHIP_GLOBAL_DIR, 'old.js'), f.bin)
  assert.strictEqual(f.run().link, 'replace')
  assert.strictEqual(fs.readlinkSync(f.bin), f.target)
})

test('a foreign file or symlink at the bin path refuses, changing nothing', () => {
  const f = fixture()
  f.release('1.0.0')
  fs.mkdirSync(f.env.SKITTERSHIP_BIN_DIR, { recursive: true })
  fs.writeFileSync(f.bin, 'mine\n')
  assert.throws(() => f.run(), (e) => e instanceof Refusal && /is not a symlink/.test(e.message))
  assert.strictEqual(fs.readFileSync(f.bin, 'utf8'), 'mine\n')
  assert.ok(!fs.existsSync(f.env.SKITTERSHIP_GLOBAL_DIR), 'no clone was made')

  fs.unlinkSync(f.bin)
  fs.symlinkSync('/usr/bin/true', f.bin)
  assert.throws(() => f.run(), /is a symlink to \/usr\/bin\/true, not this install/)
  assert.strictEqual(fs.readlinkSync(f.bin), '/usr/bin/true')
})

test('an install with local changes refuses', () => {
  const f = fixture()
  f.release('1.0.0')
  f.run()
  fs.writeFileSync(f.target, 'edited\n')
  assert.throws(() => f.run(), /has local changes/)
  assert.strictEqual(fs.readFileSync(f.target, 'utf8'), 'edited\n')
})

test('a directory that is not a clone of this repo refuses', () => {
  const f = fixture()
  f.release('1.0.0')
  fs.mkdirSync(f.env.SKITTERSHIP_GLOBAL_DIR, { recursive: true })
  fs.writeFileSync(path.join(f.env.SKITTERSHIP_GLOBAL_DIR, 'x'), 'x')
  assert.throws(() => f.run(), /is not a clone of/)
})

test('no v* tag refuses, and an unknown --tag refuses', () => {
  const f = fixture()
  f.git('commit', '-q', '--allow-empty', '-m', 'init')
  assert.throws(() => f.run(), /no v\* tag is merged into main/)
  f.release('1.0.0')
  assert.throws(() => f.run(['--tag', 'v7.0.0']), /no tag v7\.0\.0/)
})

test('a bin dir not on PATH is warned about, and the install still happens', () => {
  const f = fixture()
  f.release('1.0.0')
  f.env.PATH = '/usr/bin'
  f.run()
  assert.match(f.lines.join('\n'), /warning: .* is not on PATH/)
  assert.strictEqual(fs.readlinkSync(f.bin), f.target)
})

test('a re-run at the same tag changes nothing and warns about nothing — stays silent', () => {
  const f = fixture()
  f.release('1.0.0')
  f.run()
  f.lines.length = 0
  const r = f.run()
  assert.strictEqual(r.moved, false)
  assert.strictEqual(r.link, 'keep')
  assert.deepStrictEqual(f.lines, [`skittership 1.0.0 (v1.0.0) → ${f.env.SKITTERSHIP_GLOBAL_DIR}`])
})
