#!/usr/bin/env node
'use strict'

/**
 * Install the latest tagged skittership as this machine's `skittership`.
 *
 *   node scripts/install-global.cjs [--tag <tag>] [--skip-install]
 *
 * This repo's OWN tooling. `init` never ships it to consumers.
 *
 *   1. tag:     --tag, else the highest v* tag merged into `main`
 *   2. clone:   ~/.local/share/skittership, a plain clone of this repo (not a
 *               worktree, so the spec tooling never sees it), fetched on re-runs
 *   3. checkout --detach <tag>, then `pnpm install --prod --frozen-lockfile`
 *   4. link:    ~/.local/bin/skittership → <clone>/bin/skittership.js
 *
 * Only tagged code reaches the global command, so a project's manifest
 * version is always a real version, and neither unreleased work on main nor
 * a spec branch that is live in the primary checkout runs globally.
 *
 * SKITTERSHIP_GLOBAL_DIR and SKITTERSHIP_BIN_DIR override the two paths.
 * Every refusal is one line on stderr and exit 1, having changed nothing.
 */

const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

class Refusal extends Error {}

const BASE_BRANCH = 'main'

function parseArgs(argv) {
  const opts = { tag: null, skipInstall: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--skip-install') opts.skipInstall = true
    else if (arg === '--tag') {
      opts.tag = argv[i + 1]
      if (!opts.tag || opts.tag.startsWith('-')) throw new Refusal('--tag needs a tag name')
      i += 1
    } else throw new Refusal(`unknown option ${arg} — usage: install-global.cjs [--tag <tag>] [--skip-install]`)
  }
  return opts
}

function paths(env = process.env, home = os.homedir()) {
  return {
    installDir: path.resolve(env.SKITTERSHIP_GLOBAL_DIR || path.join(home, '.local', 'share', 'skittership')),
    binDir: path.resolve(env.SKITTERSHIP_BIN_DIR || path.join(home, '.local', 'bin')),
  }
}

/**
 * What to do with the bin path, from what is there now. Pure.
 *
 * BLIND SPOT: a symlink is "ours" when it resolves into the install dir. A
 * different install that happens to live under that dir would be replaced;
 * anything else at the path — a file, a foreign symlink, a directory — is
 * cannot-tell and is kept (refused), never overwritten.
 */
function decideLink(existing, target, installDir) {
  if (existing === null) return { action: 'create' }
  if (existing.kind !== 'symlink') {
    return { action: 'refuse', why: 'is not a symlink — move it aside, then re-run' }
  }
  if (existing.to === target) return { action: 'keep' }
  const inside = existing.to === installDir || existing.to.startsWith(installDir + path.sep)
  if (inside) return { action: 'replace' }
  return { action: 'refuse', why: `is a symlink to ${existing.to}, not this install — remove it, then re-run` }
}

function readLink(file) {
  let stat
  try {
    stat = fs.lstatSync(file)
  } catch {
    return null
  }
  if (!stat.isSymbolicLink()) return { kind: 'other' }
  return { kind: 'symlink', to: path.resolve(path.dirname(file), fs.readlinkSync(file)) }
}

function onPath(dir, envPath = process.env.PATH || '') {
  return envPath.split(path.delimiter).some((p) => p && path.resolve(p) === dir)
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim()

function tryGit(cwd, ...args) {
  try {
    return git(cwd, ...args)
  } catch {
    return null
  }
}

/** The primary checkout: the work tree owning the shared .git dir. */
function sourceRepo(cwd) {
  const common = tryGit(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')
  if (!common) throw new Refusal('not inside a git repository — run this from a skittership checkout')
  return path.dirname(common)
}

function latestTag(repo) {
  const tags = (tryGit(repo, 'tag', '--merged', BASE_BRANCH, '--list', 'v*', '--sort=-v:refname') || '')
    .split('\n')
    .filter(Boolean)
  if (tags.length === 0) throw new Refusal(`no v* tag is merged into ${BASE_BRANCH} — cut one with pnpm version`)
  return tags[0]
}

function prepareClone(source, installDir, out) {
  if (!fs.existsSync(installDir)) {
    fs.mkdirSync(path.dirname(installDir), { recursive: true })
    git(path.dirname(installDir), 'clone', '--quiet', '--no-checkout', source, installDir)
    // The entry point is committed without +x (npm sets it on install), so
    // the chmod below must not read as a local change.
    git(installDir, 'config', 'core.fileMode', 'false')
    out(`  cloned ${source} → ${installDir}`)
    return
  }
  const origin = tryGit(installDir, 'remote', 'get-url', 'origin')
  if (origin === null || path.resolve(origin) !== source) {
    throw new Refusal(`${installDir} is not a clone of ${source} — move it aside, then re-run`)
  }
  if (git(installDir, 'status', '--porcelain') !== '') {
    throw new Refusal(`${installDir} has local changes — they would be lost; discard them, then re-run`)
  }
  git(installDir, 'fetch', '--quiet', '--tags', 'origin')
}

function install(argv, { env = process.env, cwd = process.cwd(), out = console.log } = {}) {
  const opts = parseArgs(argv)
  const { installDir, binDir } = paths(env)
  const source = sourceRepo(cwd)
  const tag = opts.tag || latestTag(source)
  if (!tryGit(source, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}`)) throw new Refusal(`no tag ${tag}`)

  const bin = path.join(binDir, 'skittership')
  const target = path.join(installDir, 'bin', 'skittership.js')
  // Decided before anything is written, so a refusal changes nothing.
  const link = decideLink(readLink(bin), target, installDir)
  if (link.action === 'refuse') throw new Refusal(`${bin} ${link.why}`)

  prepareClone(source, installDir, out)
  const before = tryGit(installDir, 'rev-parse', '--verify', '--quiet', 'HEAD')
  git(installDir, 'checkout', '--quiet', '--detach', tag)
  const moved = before !== git(installDir, 'rev-parse', 'HEAD')

  if (!opts.skipInstall && (moved || !fs.existsSync(path.join(installDir, 'node_modules')))) {
    const r = spawnSync('pnpm', ['install', '--prod', '--frozen-lockfile'], { cwd: installDir, stdio: 'inherit' })
    if (r.error || r.status !== 0) {
      throw new Refusal(`pnpm install failed in ${installDir} (${r.error ? r.error.message : `exit ${r.status}`})`)
    }
  }

  fs.chmodSync(target, 0o755)
  if (link.action !== 'keep') {
    fs.mkdirSync(binDir, { recursive: true })
    if (link.action === 'replace') fs.unlinkSync(bin)
    fs.symlinkSync(target, bin)
  }

  const version = JSON.parse(fs.readFileSync(path.join(installDir, 'package.json'), 'utf8')).version
  out(`skittership ${version} (${tag}) → ${installDir}`)
  if (!onPath(binDir, env.PATH)) {
    out(`  warning: ${binDir} is not on PATH — add it, or run ${bin} directly`)
  }
  return { tag, version, installDir, bin, moved, link: link.action }
}

if (require.main === module) {
  try {
    install(process.argv.slice(2))
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    console.error(`✖ install-global: ${error.message}`)
    process.exitCode = 1
  }
}

module.exports = { parseArgs, paths, decideLink, onPath, install, Refusal }
