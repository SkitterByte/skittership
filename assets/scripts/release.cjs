#!/usr/bin/env node
'use strict'

/**
 * Cut a release: plan by default, cut with --yes, push only with --push.
 *
 *   node scripts/release.cjs [<package>] <patch|minor|major|auto|x.y.z> [--yes] [--push]
 *                            [--allow-major] [--skip-tests] [--skip-hooks] [--allow-postversion] [--json]
 *   node scripts/release.cjs check-hashes [<ref>]
 *
 * Escalating levels — a bare run changes nothing:
 *   (no flag)  plan   print the ordered steps; touch nothing.
 *   --yes      cut    bump, write notes, test, run the preTag hooks, commit,
 *                     and tag. Never pushes.
 *   --push     push   after --yes: the branch, then each tag in its OWN
 *                     `git push`. GitHub creates no push events when one push
 *                     carries more than three tags, so a CI triggered on tags
 *                     would silently never run.
 *
 * Two modes, chosen by the first argument:
 *   - a package from `skittership.config.json` → `packages` (it needs `dir`):
 *     this script does the release itself, because a workspace package has no
 *     `npm version` of its own. It writes the package's CHANGELOG (when
 *     `changelog.enabled`) and RELEASES, commits them with the manifest, and
 *     tags `<tagPrefix><version>`.
 *   - anything else: the root package, through the project's own
 *     `<pm> version`, so its version hook (CHANGELOG, RELEASES, the index
 *     guard) runs exactly as it always has.
 *
 * Project-specific checks are config, not code: `release.preTag` commands run
 * after the tests with RELEASE_PACKAGE, RELEASE_VERSION, RELEASE_TAG and
 * RELEASE_BASE_TAG in their environment, and a non-zero exit stops the
 * release. `release.test` replaces `<pm> test`.
 *
 * `release.checks` groups replace `release.test` when set: the groups whose
 * `series` covers the series being cut run once each, in config order, with
 * RELEASE_SERIES in their environment. When they ran, the root's
 * `<pm> version` gets RELEASE_CHECKS_DONE=1, the switch a project's
 * `preversion` hook honours to skip the same work. --skip-tests skips them.
 *
 * `release.recordedHashes` names files that record commit hashes (a docs page's
 * `verified: <sha>`). Right before tagging, a recorded hash that is not in the
 * history being tagged is WARNED about — a rebase rewrites hashes and leaves
 * those records pointing at nothing. It never stops a release.
 *
 * `auto` infers the bump from the series' commits since its last tag (the same
 * commits `--changed` counts): a breaking change → major, any `feat` → minor,
 * else patch. A `Release-Note:` footer never promotes. A commit that is not
 * Conventional counts as patch and is listed as `unparsed`. On a 0.x series
 * `release.zeroMajor: "semver"` (the default) moves each down a level
 * (breaking → minor, feat → patch); `"strict"` does not. Under --yes an
 * INFERRED major refuses unless --allow-major or `release.autoMajor: true`;
 * an explicit `major` is never guarded. `auto` with nothing changed refuses.
 * --json adds {bump, bumpReason: {source, commits, unparsed}}.
 *
 * `--changed` cuts every series that changed, in one run:
 *
 *   node scripts/release.cjs --changed [--auto [--allow-major]] --<series> <patch|minor|major|x.y.z> [--<series> …]
 *                            [--skip <series>]… [--force] [--yes] [--push] [--json]
 *
 * The series are the root (`release.rootName`, default `root`) and every
 * `packages` entry. One has changed when a commit since its own last tag
 * touches its paths (a package's `paths`; for the root, everything outside
 * `excludePaths`), after dropping `release.changeIgnore` files and this
 * script's own `chore(release): <tag>` commits. Every changed series needs a
 * bump flag or `--skip` — or `--auto`, which gives each the bump `auto` would,
 * with explicit flags still winning; a flag on an unchanged one needs
 * `--force`. The
 * checks run once, before the first bump; then each package is cut, then the
 * root through `<pm> version` with RELEASE_CHECKS_DONE=1. A failed cut keeps
 * the earlier ones. --json prints {series: [...], checks, pushed}; each series
 * carries `bump` and `bumpReason` (null without --auto).
 *
 * --json prints {package, version, tag, baseTag, commit, pushed} on stdout and
 * everything else — child output included — on stderr. Every refusal is one
 * line on stderr and a non-zero exit. Zero dependencies.
 */

const { execFileSync, spawnSync } = require('node:child_process')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const { loadConfig, resolvePackage, rootSeriesName } = require('./lib/config.cjs')
const {
  DEFAULT_SCHEME,
  attributionFor,
  exclusionFor,
  getCommitsBetween,
  globMatcher,
  nearestAncestorTag,
} = require('./lib/git-commits.cjs')
const { detectPackageManager } = require('./release-hotfix.cjs')
const { inferBump } = require('./lib/infer-bump.cjs')

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/

class Refusal extends Error {}

// --- pure ---------------------------------------------------------------------

function parseArgs(argv, packageNames = []) {
  const opts = {
    package: null,
    bump: null,
    yes: false,
    push: false,
    skipTests: false,
    skipHooks: false,
    allowPostversion: false,
    allowMajor: false,
    json: false,
  }
  const positional = []
  for (const arg of argv) {
    if (arg === '--yes') opts.yes = true
    else if (arg === '--allow-major') opts.allowMajor = true
    else if (arg === '--push') opts.push = true
    else if (arg === '--skip-tests') opts.skipTests = true
    else if (arg === '--skip-hooks') opts.skipHooks = true
    else if (arg === '--allow-postversion') opts.allowPostversion = true
    else if (arg === '--json') opts.json = true
    else if (arg.startsWith('-')) throw new Refusal(`unknown option ${arg}`)
    else positional.push(arg)
  }
  if (positional.length > 0 && packageNames.includes(positional[0])) opts.package = positional.shift()
  if (positional.length !== 1) {
    throw new Refusal('usage: release.cjs [<package>] <patch|minor|major|auto|x.y.z> [--yes] [--push]')
  }
  opts.bump = positional[0]
  if (opts.allowMajor && opts.bump !== 'auto') {
    throw new Refusal('--allow-major needs auto: it allows an inferred major, and nothing is inferred without it')
  }
  // --push without --yes would push a release that was never cut.
  if (opts.push && !opts.yes) throw new Refusal('--push needs --yes: there is nothing to push until the release is cut')
  return opts
}

/** The next x.y.z. Equal to `current` is allowed (tag a version already set). */
function nextVersion(current, bump) {
  const cur = SEMVER.exec(current)
  if (!cur) throw new Refusal(`current version "${current}" is not x.y.z`)
  const [major, minor, patch] = cur.slice(1).map(Number)
  if (bump === 'patch') return `${major}.${minor}.${patch + 1}`
  if (bump === 'minor') return `${major}.${minor + 1}.0`
  if (bump === 'major') return `${major + 1}.0.0`
  const next = SEMVER.exec(bump)
  if (!next) throw new Refusal(`"${bump}" is not patch, minor, major or x.y.z`)
  const a = next.slice(1).map(Number)
  const b = [major, minor, patch]
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) {
      if (a[i] < b[i]) throw new Refusal(`${bump} is older than the current ${current} — refusing a downgrade`)
      break
    }
  }
  return bump
}

/**
 * The `release.checks` groups a run of `seriesNames` uses, in config order,
 * each once: a group is used when its `series` is `"*"` or names any of them.
 */
function resolveChecks(checks, seriesNames) {
  return Object.entries(checks || {})
    .filter(([, group]) => group.series === '*' || group.series.some((s) => seriesNames.includes(s)))
    .map(([name, group]) => ({ name, command: group.command }))
}

/** One verify step per check group, each told which series are being cut. */
function checkSteps(checks, seriesNames, env = {}) {
  const series = seriesNames.join(',')
  return checks.map((group) => ({
    kind: 'verify',
    cmd: `${group.command}   # check group: ${group.name}`,
    shell: group.command,
    env: { ...env, RELEASE_SERIES: series },
    group: group.name,
  }))
}

/**
 * The ordered release, as data: what `formatPlan` prints and `execute` runs.
 * Each step has a display `cmd`; runnable steps carry `argv` (no shell) or
 * `shell` (a command string from the project's own config).
 */
function buildPlan(ctx) {
  const { mode, name, version, tag, baseTag, pm, test, hooks, release, skipTests, skipHooks } = ctx
  const steps = []
  const env = {
    RELEASE_PACKAGE: name,
    RELEASE_VERSION: version,
    RELEASE_TAG: tag,
    RELEASE_BASE_TAG: baseTag || '',
  }

  // With `release.checks` set, this series' groups replace `release.test`.
  // `checksRun` is what tells `<pm> version` they already ran.
  const checksRun = ctx.checksDone || (!skipTests && Array.isArray(ctx.checks) && ctx.checks.length > 0)
  if (!skipTests) {
    if (ctx.checks) steps.push(...checkSteps(ctx.checks, [ctx.series], env))
    else steps.push({ kind: 'verify', cmd: test, shell: test, env })
  }
  if (!skipHooks) {
    for (const hook of hooks) steps.push({ kind: 'verify', cmd: hook, shell: hook, env, hook: true })
  }

  if (mode === 'package') {
    const paths = [ctx.manifest, ctx.releasesFile, ...(ctx.changelogFile ? [ctx.changelogFile] : [])]
    // The bump and the notes come first, so the tests and hooks run against
    // exactly the tree that is about to be committed.
    const write = []
    if (ctx.needsBump) write.push({ kind: 'bump', cmd: `set ${ctx.manifest} version → ${version}` })
    if (ctx.changelogFile) {
      write.push({
        kind: 'run',
        cmd: `node scripts/generate-changelog.cjs --package ${name} ${version}`,
        argv: ['node', 'scripts/generate-changelog.cjs', '--package', name, version],
      })
    }
    write.push({
      kind: 'run',
      cmd: `node scripts/generate-releases.cjs --package ${name} ${version}`,
      argv: ['node', 'scripts/generate-releases.cjs', '--package', name, version],
    })
    steps.unshift(...write)
    steps.push(
      { kind: 'run', cmd: `git add -- ${paths.join(' ')}`, argv: ['git', 'add', '--', ...paths] },
      {
        kind: 'run',
        cmd: `git commit -m "chore(release): ${tag}" -- ${paths.join(' ')}`,
        argv: ['git', 'commit', '-m', `chore(release): ${tag}`, '--', ...paths],
      },
      ...hashCheckStep(ctx),
      {
        // Annotated: `git push --follow-tags` sends annotated tags only, and a
        // release tag should say who cut it and when.
        kind: 'run',
        cmd: `git tag -a ${tag} -m "${name} ${version}"`,
        argv: ['git', 'tag', '-a', tag, '-m', `${name} ${version}`],
      },
    )
  } else {
    steps.push(...hashCheckStep(ctx))
    steps.push({
      kind: 'run',
      cmd: `${checksRun ? 'RELEASE_CHECKS_DONE=1 ' : ''}${pm} version ${version}`,
      argv: [pm, 'version', version],
      // The project's version hook writes the notes; RELEASE_BASE_TAG is not
      // passed, so it chooses the base exactly as a plain `npm version` would.
      // RELEASE_CHECKS_DONE is the switch a `preversion` hook honours to skip
      // checks the groups just ran. Not --ignore-scripts: that would also skip
      // the version hook that writes the notes.
      ...(checksRun ? { env: { RELEASE_CHECKS_DONE: '1' } } : {}),
      versionCommand: true,
    })
  }

  const pushes = [`git push origin ${ctx.branch || '<branch>'}`, `git push origin ${tag}`]
  const followUp = [...pushes]
  if (release && release.staged) {
    followUp.push(
      `${pm} run approve ${mode === 'package' ? `${name} ` : ''}${version}   # once CI has staged it`,
    )
  }
  return { mode, name, version, tag, baseTag, steps, pushes, followUp }
}

// Only when configured: an unset `recordedHashes` adds no step and no output.
function hashCheckStep(ctx) {
  const sources = (ctx.release && ctx.release.recordedHashes) || []
  return sources.length ? [{ kind: 'check-hashes', cmd: 'check recorded commit hashes are in the history being tagged' }] : []
}

/**
 * Every hash the configured files record, and whether it is in `ref`'s
 * history: `ok`, `missing` (it resolves, and is not an ancestor — warn) or
 * `unknown` (cannot tell).
 *
 * WHAT WOULD FOOL THIS: a shallow clone. A hash older than the clone's depth
 * does not resolve, which is not evidence it was rewritten — so a hash that
 * does not resolve is `unknown`, never `missing`. Only a hash git can see, and
 * can see is not an ancestor, is reported as one.
 */
function checkHashes(dir, sources, ref = 'HEAD') {
  const tracked = (tryGit(dir, 'ls-files') || '').split('\n').filter(Boolean)
  const results = []
  for (const source of sources) {
    const globs = source.files.map(globMatcher)
    const re = new RegExp(source.pattern)
    for (const file of tracked.filter((f) => globs.some((g) => g(f)))) {
      let text
      try {
        text = readFileSync(join(dir, file), 'utf8')
      } catch {
        continue
      }
      text.split('\n').forEach((line, i) => {
        const match = re.exec(line)
        if (!match || !match[1]) return
        const hash = match[1]
        const where = `${file}:${i + 1}`
        if (!/^[0-9a-f]{4,40}$/i.test(hash) || !tryGit(dir, 'rev-parse', '--verify', '--quiet', `${hash}^{commit}`)) {
          results.push({ hash, where, state: 'unknown' })
          return
        }
        const r = spawnSync('git', ['merge-base', '--is-ancestor', hash, ref], { cwd: dir })
        results.push({ hash, where, state: r.status === 0 ? 'ok' : r.status === 1 ? 'missing' : 'unknown' })
      })
    }
  }
  return results
}

function formatHashResults(results, ref) {
  return results
    .filter((r) => r.state !== 'ok')
    .map((r) =>
      r.state === 'missing'
        ? `⚠ ${r.where}: ${r.hash} is not in the history of ${ref} — rewritten by a rebase?`
        : `cannot tell — ${r.where}: ${r.hash} is not in this clone`,
    )
}

function formatPlan(plan, ctx) {
  const lines = [`release: ${plan.name}  ${ctx.current} → ${plan.version}`, `  tag:   ${plan.tag}`]
  lines.push(`  base:  ${plan.baseTag || '(first release — no earlier tag)'}`)
  if (ctx.bumpReason) {
    lines.push(`  bump:  ${describeBump({ bump: ctx.bump, bumpReason: ctx.bumpReason })}`)
    for (const u of ctx.bumpReason.unparsed) {
      lines.push(`         unparsed: ${u.hash.slice(0, 7)} ${u.subject}   # counted as patch`)
    }
    if (ctx.bump === 'major' && !ctx.allowMajor && !ctx.release.autoMajor) {
      lines.push('  note:  inferred major — --yes refuses without --allow-major (or release.autoMajor)')
    }
  }
  if (plan.mode === 'package' && !ctx.needsBump) {
    lines.push(`  note:  version already ${plan.version} — tagging it, no bump`)
  }
  if (plan.mode === 'root' && ctx.scripts.postversion && !ctx.allowPostversion) {
    lines.push('  note:  package.json has a postversion script — --yes refuses without --allow-postversion')
  }
  if (ctx.skipTests) {
    lines.push(
      ctx.checks
        ? '  note:  --skip-tests — the check groups will NOT run before this release is cut'
        : '  note:  --skip-tests — the suite will NOT run before this release is cut',
    )
  } else if (ctx.checks && ctx.checks.length === 0) {
    lines.push(`  note:  no release.checks group covers ${ctx.series} — no checks will run`)
  }
  if (ctx.skipHooks && ctx.hooks.length) {
    lines.push(`  note:  --skip-hooks — ${ctx.hooks.length} preTag hook(s) will NOT run`)
  }
  lines.push('', '  steps:')
  for (const step of plan.steps) lines.push(`    ${step.cmd}`)
  lines.push('', '  then, yourself (one tag per push — never --tags or --follow-tags):')
  for (const cmd of plan.followUp) lines.push(`    ${cmd}`)
  return lines.join('\n')
}

// --- git and the filesystem ---------------------------------------------------

const git = (dir, ...args) =>
  execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: 'pipe' }).trim()

function tryGit(dir, ...args) {
  try {
    return git(dir, ...args)
  } catch {
    return null
  }
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** Replace only the version string, so the file keeps its formatting. */
function writeVersion(file, version) {
  const raw = readFileSync(file, 'utf8')
  const next = raw.replace(/("version"\s*:\s*")[^"]*(")/, `$1${version}$2`)
  if (next === raw) throw new Refusal(`could not set the version in ${file}`)
  writeFileSync(file, next)
}

/** Everything the plan needs, read from the repo. Throws a Refusal. */
function gather(dir, opts) {
  const config = loadConfig(dir)
  const release = config.release || {}
  const pm = detectPackageManager(dir)
  const base = {
    pm,
    release,
    test: release.test || `${pm} test`,
    hooks: release.preTag || [],
    skipTests: opts.skipTests,
    skipHooks: opts.skipHooks,
    allowPostversion: opts.allowPostversion,
    branch: tryGit(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD'),
  }

  if (opts.package) {
    const pkg = resolvePackage(config, opts.package)
    if (!pkg.dir) {
      throw new Refusal(`packages.${opts.package}.dir is not set — it names the package.json to bump`)
    }
    const manifest = `${pkg.dir.replace(/\/+$/, '')}/package.json`
    const json = readJson(join(dir, manifest))
    if (!json || !json.version) throw new Refusal(`${manifest} has no version`)
    const version = nextVersion(json.version, opts.bump)
    return {
      ...base,
      mode: 'package',
      name: opts.package,
      series: opts.package,
      checks: release.checks ? resolveChecks(release.checks, [opts.package]) : null,
      current: json.version,
      version,
      needsBump: version !== json.version,
      tag: pkg.scheme.tagFor(version),
      baseTag: nearestAncestorTag('HEAD', pkg.scheme),
      manifest,
      releasesFile: pkg.releasesFile,
      // null when the project switched the changelog off: no step, no path.
      changelogFile: config.changelog.enabled ? pkg.changelogFile : null,
    }
  }

  const json = readJson(join(dir, 'package.json'))
  if (!json || !json.version) {
    const known = Object.keys(config.packages || {})
    throw new Refusal(
      known.length
        ? `the root package.json has no version — name a package: ${known.join(', ')}`
        : 'package.json has no version',
    )
  }
  const version = nextVersion(json.version, opts.bump)
  if (version === json.version) {
    throw new Refusal(`version is already ${version} — ${pm} version cannot re-release it`)
  }
  const series = rootSeriesName(config)
  return {
    ...base,
    mode: 'root',
    name: json.name || 'root',
    series,
    checks: release.checks ? resolveChecks(release.checks, [series]) : null,
    current: json.version,
    version,
    needsBump: true,
    tag: DEFAULT_SCHEME.tagFor(version),
    baseTag: nearestAncestorTag('HEAD'),
    scripts: json.scripts || {},
  }
}

// --- running it ---------------------------------------------------------------

function preflight(dir, ctx, opts) {
  if (git(dir, 'status', '--porcelain') !== '') {
    throw new Refusal('the working tree is not clean — commit or stash first')
  }
  if (tryGit(dir, 'rev-parse', '--verify', '--quiet', `refs/tags/${ctx.tag}`)) {
    throw new Refusal(`tag ${ctx.tag} already exists — that release was already cut`)
  }
  if (opts.push && !ctx.branch) throw new Refusal('HEAD is detached — check out the branch to push')
  // A postversion hook runs inside `<pm> version`, and it may push — which
  // would break "never pushes without --push". Whether a given script pushes
  // cannot be told from here, so the unknown case refuses and names the opt-out.
  if (ctx.mode === 'root' && ctx.scripts.postversion && !opts.allowPostversion) {
    throw new Refusal(
      `package.json has a postversion script ("${ctx.scripts.postversion}") that may push — ` +
        'pass --allow-postversion to run it anyway',
    )
  }
}

/** Files written before the commit, and how to put each back. */
function restoreHint(dir, ctx) {
  if (ctx.mode !== 'package') return null
  const tracked = (file) => tryGit(dir, 'ls-files', '--error-unmatch', '--', file) !== null
  const cmds = []
  const written = [ctx.releasesFile, ...(ctx.changelogFile ? [ctx.changelogFile] : [])]
  const checkout = [ctx.manifest, ...written].filter(tracked)
  if (checkout.length) cmds.push(`git checkout -- ${checkout.join(' ')}`)
  for (const file of written) if (!tracked(file)) cmds.push(`rm ${file}`)
  return cmds
}

function execute(dir, plan, ctx, opts, out) {
  const restore = restoreHint(dir, ctx)
  const fail = (what) => {
    const lines = [`${what} — nothing was committed or tagged.`]
    if (restore && restore.length) {
      lines.push('  The bump and notes are written but uncommitted, and the next run refuses on a')
      lines.push('  dirty tree. Put them back, fix the cause, then re-run:')
      for (const cmd of restore) lines.push(`    ${cmd}`)
    }
    return new Refusal(lines.join('\n'))
  }
  // stdout → our stderr under --json, so stdout carries only the result.
  const stdio = ['inherit', opts.json ? 2 : 'inherit', 'inherit']

  for (const step of plan.steps) {
    out(`→ ${step.cmd}`)
    if (step.kind === 'bump') {
      writeVersion(join(dir, ctx.manifest), ctx.version)
      continue
    }
    if (step.kind === 'check-hashes') {
      // Warns, never stops: a stale record is worth fixing, not worth a
      // release that cannot be cut.
      for (const line of formatHashResults(checkHashes(dir, ctx.release.recordedHashes), 'HEAD')) out(`  ${line}`)
      continue
    }
    const result = step.shell
      ? spawnSync(step.shell, { cwd: dir, shell: true, stdio, env: { ...process.env, ...step.env } })
      : spawnSync(step.argv[0], step.argv.slice(1), {
          cwd: dir,
          stdio,
          ...(step.env ? { env: { ...process.env, ...step.env } } : {}),
        })
    if (result.error) throw fail(`could not run ${step.cmd}: ${result.error.message}`)
    if (result.status !== 0) {
      const label = step.hook
        ? `preTag hook failed: ${step.cmd}`
        : step.group
          ? `check group "${step.group}" failed (exit ${result.status})`
          : `${step.cmd} failed (exit ${result.status})`
      if (step.versionCommand) {
        throw new Refusal(`${label} — check its output above; your version hook may have left changes`)
      }
      throw fail(label)
    }
  }

  const commit = git(dir, 'rev-parse', 'HEAD')
  const tagged = tryGit(dir, 'rev-parse', `${ctx.tag}^{commit}`)
  if (tagged !== commit) {
    throw new Refusal(
      `the release finished, but ${ctx.tag} does not point at HEAD — ` +
        'check the tag-version-prefix and git-tag-version settings',
    )
  }

  let pushed = false
  if (opts.push) {
    // Branch first: the tag push is what starts the publish, and it should find
    // the branch already there. One ref per push, always.
    for (const cmd of plan.pushes) {
      const ref = cmd.split(' ').pop()
      out(`→ ${cmd}`)
      const result = spawnSync('git', ['push', 'origin', ref], { cwd: dir, stdio })
      if (result.status !== 0) {
        throw new Refusal(`${cmd} failed — ${ctx.tag} is cut locally; push by hand`)
      }
    }
    pushed = true
  }
  return { commit, pushed }
}

/** `check-hashes [<ref>]`: the same check on its own. Always exits 0. */
function checkHashesCommand(dir, config, ref = 'HEAD') {
  const sources = (config.release && config.release.recordedHashes) || []
  if (sources.length === 0) {
    console.log('check-hashes: release.recordedHashes is not configured — nothing to check')
    return 0
  }
  if (!tryGit(dir, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) {
    console.log(`cannot tell — ${ref} is not a commit here, so nothing was checked`)
    return 0
  }
  const results = checkHashes(dir, sources, ref)
  const lines = formatHashResults(results, ref)
  for (const line of lines) console.log(line)
  if (lines.length === 0) {
    console.log(`check-hashes: ${results.length} recorded hash(es), all in the history of ${ref}`)
  }
  return 0
}

// --- --changed: every series that changed, in one run ----------------------

// Flags --changed mode owns. A series sharing one of these names could not be
// told apart from the flag, so --changed refuses it (single-series mode, which
// takes a package as a positional, is unaffected).
const RESERVED = [
  'changed',
  'auto',
  'allow-major',
  'yes',
  'push',
  'json',
  'force',
  'skip',
  'skip-tests',
  'skip-hooks',
  'allow-postversion',
]

const CHANGED_USAGE =
  'usage: release.cjs --changed [--auto [--allow-major]] --<series> <patch|minor|major|x.y.z> [--<series> …] ' +
  '[--skip <series>]… [--force] [--yes] [--push] [--json]'

/**
 * `--changed` arguments. `--<series> <bump>` and `--skip <series>` are kept by
 * name and checked against the real series later, in `resolveChanged`, so an
 * unknown one is refused with the list of known ones.
 */
function parseChangedArgs(argv, seriesNames = []) {
  const clash = seriesNames.find((n) => RESERVED.includes(n))
  if (clash) throw new Refusal(`series "${clash}" has the same name as a flag of --changed — rename it`)
  const opts = {
    changed: true,
    auto: false,
    allowMajor: false,
    flags: {},
    skips: [],
    force: false,
    yes: false,
    push: false,
    json: false,
    skipTests: false,
    skipHooks: false,
    allowPostversion: false,
  }
  const simple = {
    '--changed': null,
    '--auto': 'auto',
    '--allow-major': 'allowMajor',
    '--force': 'force',
    '--yes': 'yes',
    '--push': 'push',
    '--json': 'json',
    '--skip-tests': 'skipTests',
    '--skip-hooks': 'skipHooks',
    '--allow-postversion': 'allowPostversion',
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (Object.hasOwn(simple, arg)) {
      if (simple[arg]) opts[simple[arg]] = true
      continue
    }
    if (!arg.startsWith('--') || arg === '--') throw new Refusal(CHANGED_USAGE)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('-')) {
      throw new Refusal(arg === '--skip' ? '--skip needs a series name' : `${arg} needs a bump: patch, minor, major or x.y.z`)
    }
    i += 1
    if (arg === '--skip') {
      if (!opts.skips.includes(value)) opts.skips.push(value)
      continue
    }
    const name = arg.slice(2)
    if (Object.hasOwn(opts.flags, name)) throw new Refusal(`--${name} is given twice`)
    opts.flags[name] = value
  }
  if (opts.push && !opts.yes) throw new Refusal('--push needs --yes: there is nothing to push until the release is cut')
  if (opts.allowMajor && !opts.auto) {
    throw new Refusal('--allow-major needs --auto: it allows an inferred major, and nothing is inferred without it')
  }
  return opts
}

/**
 * Give every changed series that has no flag and no --skip its inferred bump.
 * Returns the flags to cut with (a copy) and each series' `bumpReason`.
 * An unchanged series is left alone — not inferred, not reported. Pure.
 */
function applyInferred(series, flags, skips, { zeroMajor = 'semver' } = {}) {
  const merged = { ...flags }
  const reasons = {}
  for (const s of series) {
    if (Object.hasOwn(flags, s.name)) {
      reasons[s.name] = { source: 'explicit', commits: [], unparsed: [] }
      continue
    }
    if (!s.changed || skips.includes(s.name)) continue
    const inferred = inferBump(s.changes || [], { current: s.current, zeroMajor })
    merged[s.name] = inferred.bump
    reasons[s.name] = {
      source: 'inferred',
      commits: inferred.decidedBy,
      unparsed: inferred.unparsed,
      shifted: inferred.shifted,
    }
  }
  return { flags: merged, reasons }
}

/**
 * Under --yes, refuse a major bump that was INFERRED unless --allow-major or
 * `release.autoMajor` says so: a breaking change ships deliberately, not by
 * inference alone. An explicit major is never guarded. Pure.
 */
function guardMajors(series, { allowMajor = false, autoMajor = false } = {}) {
  if (allowMajor || autoMajor) return
  const majors = series.filter((s) => s.cut && s.bumpReason && s.bumpReason.source === 'inferred' && s.bump === 'major')
  if (majors.length === 0) return
  const named = majors.map((s) => `${s.name} ← ${describeCommits(s.bumpReason.commits)}`).join('; ')
  throw new Refusal(
    `inferred major: ${named} — a breaking change ships deliberately: ` +
      're-run with --allow-major, give --<series> major, or set release.autoMajor',
  )
}

/** `subject (abc1234)`, at most three, then `+N more`. */
function describeCommits(commits, limit = 3) {
  const shown = commits.slice(0, limit).map((c) => `${c.subject} (${c.hash.slice(0, 7)})`)
  if (commits.length > limit) shown.push(`+${commits.length - limit} more`)
  return shown.join(', ')
}

/** The plan's explanation of one series' bump, or '' when there is none. */
function describeBump(s) {
  const reason = s.bumpReason
  if (!reason) return ''
  if (reason.source === 'explicit') return `${s.bump} (given)`
  const why = reason.commits.length ? describeCommits(reason.commits) : 'no feat or breaking change'
  return `${s.bump} ← ${why}${reason.shifted ? ' (0.x: one level down)' : ''}`
}

/**
 * Which series to cut, or a Refusal. `series` is `[{ name, changed, baseTag }]`
 * in cut order; `flags` maps a name to its bump. Pure.
 */
function resolveChanged(series, flags, skips, force) {
  const known = series.map((s) => s.name)
  const unknown = [...Object.keys(flags), ...skips].filter((n) => !known.includes(n))
  if (unknown.length) {
    throw new Refusal(`unknown series: ${[...new Set(unknown)].join(', ')} — known: ${known.join(', ')}`)
  }
  const both = skips.filter((n) => Object.hasOwn(flags, n))
  if (both.length) throw new Refusal(`${both.join(', ')}: given both a bump and --skip — pick one`)

  const unflagged = series.filter((s) => s.changed && !Object.hasOwn(flags, s.name) && !skips.includes(s.name))
  if (unflagged.length) {
    throw new Refusal(
      `changed with no bump: ${unflagged.map((s) => s.name).join(', ')} — ` +
        'give each a --<series> <bump>, or --skip <series> to leave it for later',
    )
  }
  const unchanged = series.filter((s) => !s.changed && Object.hasOwn(flags, s.name))
  if (unchanged.length && !force) {
    throw new Refusal(
      `nothing changed since the last tag: ${unchanged.map((s) => `${s.name} (${s.baseTag})`).join(', ')} — ` +
        'drop its flag, or --force to cut it anyway',
    )
  }
  const cut = series.filter((s) => Object.hasOwn(flags, s.name)).map((s) => s.name)
  if (cut.length === 0) throw new Refusal('nothing to cut — no series is changed and flagged')
  const state = (s) => (skips.includes(s.name) ? 'skipped' : s.changed ? 'changed' : 'unchanged')
  return { cut, states: Object.fromEntries(series.map((s) => [s.name, state(s)])) }
}

/**
 * A subject `chore(release): <tag>` naming a tag that exists in one of the
 * series' schemes: this tool's own release commit, which is not a change.
 *
 * WHAT WOULD FOOL THIS: a hand-written commit with exactly that subject. It
 * would be skipped as a release commit; requiring the tag to exist and to
 * parse in a configured scheme keeps that to commits naming a real release.
 */
function releaseCommitMatcher(schemes, existingTags) {
  return (subject) => {
    const match = /^chore\(release\): (\S+)$/.exec(subject)
    if (!match || !existingTags.has(match[1])) return false
    return schemes.some((scheme) => scheme.versionOf(match[1]) !== null)
  }
}

/**
 * The walked `{ line, files }` commits that change this series: drop
 * `changeIgnore` files and this tool's release commits, then judge what is
 * left with the series' attribution. Returns their `hash\0subject\0body`
 * lines, which are both the change count and what `--auto` infers a bump
 * from, so the two can never disagree. Pure.
 *
 * BLIND SPOT: a commit with NO changed paths (an empty commit) has nothing to
 * ignore and is judged by the attribution alone — kept by the root, as the
 * notes walk keeps it, because "cannot tell" goes to "changed", never to a
 * release silently skipped.
 */
function selectChanges(walked, { own, ignore = () => false, isReleaseCommit = () => false }) {
  const kept = []
  for (const { line, files } of walked) {
    if (isReleaseCommit(line.split('\0')[1] || '')) continue
    const left = files.filter((f) => !ignore(f))
    if (files.length > 0 && left.length === 0) continue
    if (own(left)) kept.push(line)
  }
  return kept
}

/**
 * How a series' changes are told apart, shared by `--changed` and
 * single-series `auto` so both see the same commit set: the packages, the
 * `changeIgnore` matcher and this tool's release-commit matcher.
 */
function changeContext(dir, config) {
  const release = config.release || {}
  const packages = Object.keys(config.packages || {}).map((n) => resolvePackage(config, n))
  const ignoreGlobs = (release.changeIgnore || []).map(globMatcher)
  const ignore = (f) => ignoreGlobs.some((g) => g(f))
  const existingTags = new Set((tryGit(dir, 'tag', '--list') || '').split('\n').filter(Boolean))
  const isReleaseCommit = releaseCommitMatcher([DEFAULT_SCHEME, ...packages.map((p) => p.scheme)], existingTags)
  return { packages, ignore, isReleaseCommit }
}

/** One series' base tag and the commits that change it since. */
function describeSeries(cc, { name, mode, current, scheme, own }) {
  const baseTag = nearestAncestorTag('HEAD', scheme)
  const walked = getCommitsBetween(baseTag, 'HEAD', { withFiles: true })
  const changes = selectChanges(walked, { own, ignore: cc.ignore, isReleaseCommit: cc.isReleaseCommit })
  const commits = changes.length
  // No earlier tag: everything is unreleased, so it counts as changed.
  return { name, mode, current, baseTag, commits, changes, changed: baseTag === null || commits > 0 }
}

/** The attribution `own` for a package series, or for the root. */
function ownFor(config, cc, packageName) {
  if (packageName) return attributionFor(cc.packages.find((p) => p.name === packageName), cc.packages).own
  return config.excludePaths ? exclusionFor(config.excludePaths).own : () => true
}

/**
 * Single-series `auto`: infer the bump for one series (a package, or the root
 * when `packageName` is null) over the same commits `--changed` would use.
 * Refuses when nothing changed: there is no bump to give it.
 */
function inferSingle(dir, config, packageName) {
  const cc = changeContext(dir, config)
  const release = config.release || {}
  let current
  let scheme = DEFAULT_SCHEME
  if (packageName) {
    const pkg = resolvePackage(config, packageName)
    scheme = pkg.scheme
    const json = pkg.dir ? readJson(join(dir, `${pkg.dir.replace(/\/+$/, '')}/package.json`)) : null
    current = json && json.version
  } else {
    const json = readJson(join(dir, 'package.json'))
    current = json && json.version
  }
  const s = describeSeries(cc, {
    name: packageName || rootSeriesName(config),
    mode: packageName ? 'package' : 'root',
    current,
    scheme,
    own: ownFor(config, cc, packageName),
  })
  if (!s.changed) throw new Refusal(`nothing changed since ${s.baseTag} — nothing to infer`)
  const { flags, reasons } = applyInferred([s], {}, [], { zeroMajor: release.zeroMajor })
  return { bump: flags[s.name], bumpReason: reasons[s.name] }
}

/** Every series: root (when its package.json has a version) then each package. */
function gatherSeries(dir, config, opts) {
  const release = config.release || {}
  const cc = changeContext(dir, config)

  const series = []
  for (const pkg of cc.packages) {
    const json = pkg.dir ? readJson(join(dir, `${pkg.dir.replace(/\/+$/, '')}/package.json`)) : null
    series.push(
      describeSeries(cc, {
        name: pkg.name,
        mode: 'package',
        current: json && json.version,
        scheme: pkg.scheme,
        own: ownFor(config, cc, pkg.name),
      }),
    )
  }
  // A versionless root (a private monorepo shell) has nothing to release, so
  // it is no series here.
  const rootJson = readJson(join(dir, 'package.json'))
  if (rootJson && rootJson.version) {
    series.push(
      describeSeries(cc, {
        name: rootSeriesName(config),
        mode: 'root',
        current: rootJson.version,
        scheme: DEFAULT_SCHEME,
        own: ownFor(config, cc, null),
      }),
    )
  }

  // --auto fills in the bump for each changed, unflagged, unskipped series.
  // Explicit flags still win, and resolveChanged runs unchanged on the result.
  const { flags, reasons } = opts.auto
    ? applyInferred(series, opts.flags, opts.skips, { zeroMajor: release.zeroMajor })
    : { flags: opts.flags, reasons: {} }
  const { cut, states } = resolveChanged(series, flags, opts.skips, opts.force)
  for (const s of series) {
    s.state = states[s.name]
    s.cut = cut.includes(s.name)
    if (!s.cut) continue
    s.bump = flags[s.name]
    s.bumpReason = reasons[s.name] || null
    const ctx = gather(dir, {
      package: s.mode === 'package' ? s.name : null,
      bump: flags[s.name],
      skipTests: true,
      skipHooks: opts.skipHooks,
      allowPostversion: opts.allowPostversion,
    })
    Object.assign(s, { ctx, version: ctx.version, tag: ctx.tag })
  }
  const cutNames = series.filter((s) => s.cut).map((s) => s.name)
  // With no `release.checks`, release.test is the one group: it still runs
  // once for the whole run, not once per series.
  const test = release.test || `${detectPackageManager(dir)} test`
  const checks = opts.skipTests
    ? []
    : release.checks
      ? resolveChecks(release.checks, cutNames)
      : [{ name: 'release.test', command: test }]
  const branch = tryGit(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD')
  return { series, cutNames, checks, test, release, branch, pm: detectPackageManager(dir) }
}

function formatChangedPlan(run, opts) {
  const width = Math.max(...run.series.map((s) => s.name.length))
  const lines = ['release --changed:']
  for (const s of run.series) {
    const base = s.baseTag ? `${s.baseTag}, ${s.commits} commit(s) since` : 'no earlier tag'
    const to = s.cut ? `${s.current} → ${s.version}  tag ${s.tag}` : `${s.current}`
    const bump = s.cut && s.bumpReason ? `  ${describeBump(s)}` : ''
    lines.push(`  ${s.name.padEnd(width)}  ${s.state.padEnd(9)}  ${to}  (base: ${base})${bump}`)
    if (s.cut && s.bumpReason) {
      for (const u of s.bumpReason.unparsed) {
        lines.push(`  ${' '.repeat(width)}  unparsed: ${u.hash.slice(0, 7)} ${u.subject}   # counted as patch`)
      }
    }
  }
  const cut = run.series.filter((s) => s.cut)
  const forced = cut.filter((s) => s.state === 'unchanged')
  if (forced.length) lines.push(`  note:  --force — cutting ${forced.map((s) => s.name).join(', ')} with no change`)
  const majors = cut.filter((s) => s.bumpReason && s.bumpReason.source === 'inferred' && s.bump === 'major')
  if (majors.length && !opts.allowMajor && !run.release.autoMajor) {
    lines.push(
      `  note:  inferred major for ${majors.map((s) => s.name).join(', ')} — --yes refuses without --allow-major ` +
        '(or release.autoMajor)',
    )
  }

  lines.push('', '  checks, once, before the first bump:')
  if (opts.skipTests) lines.push('    none — --skip-tests')
  else if (!run.release.checks) lines.push(`    ${run.test}   # release.test`)
  else if (run.checks.length === 0) lines.push('    none — no release.checks group covers these series')
  else {
    for (const group of run.checks) lines.push(`    ${group.command}   # check group: ${group.name}`)
    lines.push(`    (RELEASE_SERIES=${run.cutNames.join(',')})`)
  }

  lines.push('', '  cuts, in order:')
  for (const s of cut) {
    const how = s.mode === 'package' ? `release.cjs ${s.name} ${s.version}` : `${run.pm} version ${s.version}`
    const done = !opts.skipTests && s.mode === 'root' ? '; RELEASE_CHECKS_DONE=1' : ''
    lines.push(`    ${s.tag}   (${how}, checks already run${done})`)
  }

  lines.push('', '  then, yourself (one tag per push — never --tags or --follow-tags):')
  for (const cmd of changedPushes(run, run.branch)) {
    lines.push(`    ${cmd}`)
  }
  return lines.join('\n')
}

/** The branch once, then each tag in cut order. */
function changedPushes(run, branch) {
  return [
    `git push origin ${branch || '<branch>'}`,
    ...run.series.filter((s) => s.cut).map((s) => `git push origin ${s.tag}`),
  ]
}

function changedSummary(run, commits = {}) {
  return run.series
    .filter((s) => s.cut)
    .map((s) => ({
      name: s.name,
      version: s.version,
      tag: s.tag,
      baseTag: s.baseTag,
      commits: s.commits,
      bump: s.bump,
      bumpReason: s.bumpReason
        ? { source: s.bumpReason.source, commits: s.bumpReason.commits, unparsed: s.bumpReason.unparsed }
        : null,
      commit: commits[s.name] || null,
    }))
}

function changedMain(argv, dir, config, out) {
  const opts = parseChangedArgs(argv, Object.keys(config.packages || {}).concat(rootSeriesName(config)))
  const run = gatherSeries(dir, config, opts)
  const checks = run.checks.map((g) => g.name)
  if (!opts.yes) {
    out(formatChangedPlan(run, opts))
    out('\n  plan only — nothing changed. Re-run with --yes to cut it.')
    if (opts.json) console.log(JSON.stringify({ series: changedSummary(run), checks, pushed: false }))
    return 0
  }
  guardMajors(run.series, { allowMajor: opts.allowMajor, autoMajor: run.release.autoMajor === true })
  const result = cutChanged(dir, run, opts, out)
  if (opts.json) {
    console.log(JSON.stringify({ series: changedSummary(run, result.commits), checks, pushed: result.pushed }))
  } else {
    const cut = run.series.filter((s) => s.cut)
    console.log(`\n✅ Cut ${cut.map((s) => `${s.tag} (${result.commits[s.name].slice(0, 7)})`).join(', ')}`)
    const approvals = run.release.staged
      ? cut.map(
          (s) => `${run.pm} run approve ${s.mode === 'package' ? `${s.name} ` : ''}${s.version}   # once CI has staged it`,
        )
      : []
    if (!result.pushed) {
      console.log('Next, one tag per push — never --tags or --follow-tags:')
      for (const cmd of [...changedPushes(run, run.branch), ...approvals]) console.log(`  ${cmd}`)
    } else if (approvals.length) {
      console.log('Pushed. Then:')
      for (const cmd of approvals) console.log(`  ${cmd}`)
    }
  }
  return 0
}

/**
 * Cut every flagged series: preflight them all, run the checks once, then
 * cut each in turn exactly as single-series mode does, minus its tests.
 *
 * Each cut stands alone: when cut N fails, cuts 1…N-1 keep their commits and
 * tags, and the refusal names both halves. A re-run sees only the uncut
 * series as changed, because the cut ones now have their tags.
 */
function cutChanged(dir, run, opts, out) {
  const cut = run.series.filter((s) => s.cut)
  // Everything that can refuse up front does, before anything is written.
  for (const s of cut) preflight(dir, s.ctx, opts)

  const stdio = ['inherit', opts.json ? 2 : 'inherit', 'inherit']
  const series = run.cutNames.join(',')
  for (const group of run.checks) {
    const label = group.name === 'release.test' ? 'release.test' : `check group "${group.name}"`
    out(`→ ${group.command}   # ${group.name === 'release.test' ? 'release.test' : `check group: ${group.name}`}`)
    const result = spawnSync(group.command, {
      cwd: dir,
      shell: true,
      stdio,
      env: { ...process.env, RELEASE_SERIES: series },
    })
    if (result.error || result.status !== 0) {
      const why = result.error ? result.error.message : `exit ${result.status}`
      throw new Refusal(`${label} failed (${why}) — nothing was cut: no bump, no notes, no commit, no tag`)
    }
  }

  const commits = {}
  const done = []
  for (const s of cut) {
    const ctx = { ...s.ctx, skipTests: true, checksDone: run.checks.length > 0 }
    try {
      commits[s.name] = execute(dir, buildPlan(ctx), ctx, { ...opts, push: false }, out).commit
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      const rest = cut.slice(done.length).map((x) => x.name)
      throw new Refusal(
        [
          `cutting ${s.name} failed: ${error.message}`,
          `  cut:     ${done.length ? done.map((x) => x.tag).join(', ') : 'none'}` +
            (done.length ? ' — these keep their commits and tags' : ''),
          `  not cut: ${rest.join(', ')}`,
          '  A re-run of the same command plans only what was not cut.',
        ].join('\n'),
      )
    }
    done.push(s)
  }

  let pushed = false
  if (opts.push) {
    // The branch once, then each tag in its own push, in cut order.
    for (const cmd of changedPushes(run, run.branch)) {
      const ref = cmd.split(' ').pop()
      out(`→ ${cmd}`)
      const result = spawnSync('git', ['push', 'origin', ref], { cwd: dir, stdio })
      if (result.status !== 0) {
        throw new Refusal(`${cmd} failed — every series is cut locally; push the rest by hand, one ref per push`)
      }
    }
    pushed = true
  }
  return { commits, pushed }
}

function main(argv, dir = process.cwd()) {
  let json = argv.includes('--json')
  const out = (line) => (json ? console.error(line) : console.log(line))
  try {
    const config = loadConfig(dir)
    if (argv[0] === 'check-hashes') return checkHashesCommand(dir, config, argv[1])
    if (argv.includes('--changed')) return changedMain(argv, dir, config, out)
    const opts = parseArgs(argv, Object.keys(config.packages || {}))
    json = opts.json
    // `auto` infers the bump over the same commits --changed would use.
    const inferred = opts.bump === 'auto' ? inferSingle(dir, config, opts.package) : null
    const ctx = gather(dir, inferred ? { ...opts, bump: inferred.bump } : opts)
    if (inferred) Object.assign(ctx, { bump: inferred.bump, bumpReason: inferred.bumpReason, allowMajor: opts.allowMajor })
    const plan = buildPlan(ctx)
    const summary = {
      package: ctx.mode === 'package' ? ctx.name : null,
      version: ctx.version,
      tag: ctx.tag,
      baseTag: ctx.baseTag,
      ...(inferred
        ? {
            bump: inferred.bump,
            bumpReason: {
              source: 'inferred',
              commits: inferred.bumpReason.commits,
              unparsed: inferred.bumpReason.unparsed,
            },
          }
        : {}),
    }

    if (!opts.yes) {
      out(formatPlan(plan, ctx))
      out('\n  plan only — nothing changed. Re-run with --yes to cut it.')
      if (json) console.log(JSON.stringify({ ...summary, commit: null, pushed: false }))
      return 0
    }

    if (inferred) {
      guardMajors([{ name: ctx.series, cut: true, bump: inferred.bump, bumpReason: inferred.bumpReason }], {
        allowMajor: opts.allowMajor,
        autoMajor: ctx.release.autoMajor === true,
      })
    }
    preflight(dir, ctx, opts)
    const { commit, pushed } = execute(dir, plan, ctx, opts, out)
    if (json) {
      console.log(JSON.stringify({ ...summary, commit, pushed }))
    } else {
      console.log(`\n✅ Cut ${ctx.tag} (${commit.slice(0, 7)})`)
      if (!pushed) {
        console.log('Next, one tag per push — never --tags or --follow-tags:')
        for (const cmd of plan.followUp) console.log(`  ${cmd}`)
      } else if (ctx.release.staged) {
        console.log(`Pushed. Then: ${plan.followUp[plan.followUp.length - 1]}`)
      }
    }
    return 0
  } catch (error) {
    if (!(error instanceof Refusal)) {
      if (!/^Invalid skittership\.config\.json/.test(error.message)) throw error
    }
    console.error(`✖ release: ${error.message}`)
    return 1
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))

module.exports = {
  parseArgs,
  parseChangedArgs,
  nextVersion,
  resolveChecks,
  resolveChanged,
  applyInferred,
  guardMajors,
  selectChanges,
  buildPlan,
  formatPlan,
  checkHashes,
  main,
  Refusal,
}
