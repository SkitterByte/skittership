'use strict'

/**
 * Config loader for the release-artifact generators.
 *
 * Reads `skittership.config.json` from the repo root and normalises it over
 * documented defaults. Shipped alongside the generators (copied into the
 * consumer's `scripts/lib/`) so the consumer's scripts never depend back into
 * the skittership package. Zero-dependency.
 *
 * Shape:
 *   {
 *     "version": 1,
 *     "changelog": { "enabled": true, "file": "CHANGELOG.md" },
 *     "releases":  { "enabled": true, "file": "RELEASES.md",
 *                    "productName": "<repo name>", "scopeAreas": {},
 *                    "emptyRelease": true },
 *     "versionHook": true,
 *     "hotfix":    { "branchPrefix": "hotfix/" },
 *     "packages":  { "<name>": { "tagPrefix": "<name>@", "paths": ["packages/x/**"],
 *                                "releasesFile": "<dir>/RELEASES.md",
 *                                "changelogFile": "<dir>/CHANGELOG.md",
 *                                "productName": "<name>", "dir": "packages/x",
 *                                "npm": "@scope/x" } },
 *     "excludePaths": ["services/**"],
 *     "release":   { "staged": true, "test": "pnpm test", "preTag": ["<command>"],
 *                    "rootName": "root",
 *                    "checks": { "<group>": { "command": "<cmd>", "series": "*" } },
 *                    "changeIgnore": ["specs/**"],
 *                    "recordedHashes": [{ "files": ["docs/*.html"],
 *                                         "pattern": "^verified: ([0-9a-f]{7,40})" }] }
 *   }
 *
 * `releases.emptyRelease` is what a release with no user-facing notes says in
 * RELEASES.md: `true` (or absent) for the built-in text, a string for your own,
 * `false` to write no section at all. Normalised here to the text, or `null`
 * when disabled.
 *
 * `releases.carriedHotfixNotes` is what a note a `-hotfix.N` tag already
 * shipped becomes in a later section: `"drop"` (default) or `"note"`.
 *
 * `hotfix.branchPrefix` is the branch prefix `release-hotfix.cjs` requires
 * before it will cut a `-hotfix.N` version.
 *
 * `packages` is opt-in: one entry per separately-tagged package in a monorepo,
 * read only when a generator is run with `--package <name>`. Its files default
 * to `<dir>/RELEASES.md` and `<dir>/CHANGELOG.md`, or `RELEASES-<name>.md` and
 * `CHANGELOG-<name>.md` at the root when it has no `dir`. Every field is
 * optional. It is validated here but kept exactly as written (`null` when
 * absent), so `init`/`update` write it back unchanged; `resolvePackage` fills
 * in the defaults at the point of use.
 *
 * `excludePaths` is opt-in: path globs the DEFAULT walk (no `--package`)
 * leaves out of both CHANGELOG and RELEASES, for a root product sharing a repo
 * with separately released ones. A commit is left out only when every file it
 * changed matches; one touching any other path stays in. Kept as written
 * (`null` when absent), so a config without it walks exactly as before.
 *
 * `release` is opt-in too, and kept as written: its presence installs the
 * release scripts, and `release.staged` the npm staged-publish approver.
 *
 * `release.rootName` names the root release series (default `root`); it may
 * not also be a package name. The series are the root plus every `packages`
 * entry.
 *
 * `release.checks` is opt-in: named check groups,
 * `{ "<group>": { "command": "<cmd>", "series": "*" | ["<series>", …] } }`.
 * When set, `release.cjs` runs every group whose `series` covers a series
 * being cut, once each, in config order, with RELEASE_SERIES set — in place
 * of `release.test`. A group naming an unknown series refuses.
 *
 * `release.changeIgnore` is opt-in: path globs `release.cjs --changed` ignores
 * when deciding whether a series changed. The notes generators never read it.
 *
 * `release.autoMajor` (default false) lets `release.cjs --auto --yes` cut a
 * major bump it INFERRED without `--allow-major`. An explicit `major` is
 * never guarded.
 *
 * `release.zeroMajor` (`"semver"`, the default, or `"strict"`) is how `--auto`
 * treats a 0.x series: under semver a breaking change is minor and a feat is
 * patch; strict applies the >=1.0 rule.
 */

const { readFileSync } = require('node:fs')
const { basename, join } = require('node:path')

const { attributionFor, tagScheme } = require('./git-commits.cjs')

const SCHEMA_VERSION = 1
const CONFIG_FILE = 'skittership.config.json'
const DEFAULT_EMPTY_RELEASE = 'No user-facing changes in this release.'

// Static template (productName is derived from the repo dir when blank).
const DEFAULT_CONFIG = Object.freeze({
  version: SCHEMA_VERSION,
  changelog: Object.freeze({ enabled: true, file: 'CHANGELOG.md' }),
  releases: Object.freeze({
    enabled: true,
    file: 'RELEASES.md',
    productName: '',
    scopeAreas: Object.freeze({}),
    emptyRelease: DEFAULT_EMPTY_RELEASE,
  }),
  versionHook: true,
  hotfix: Object.freeze({ branchPrefix: 'hotfix/' }),
})

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function defaultsFor(dir) {
  return {
    version: SCHEMA_VERSION,
    changelog: { enabled: true, file: 'CHANGELOG.md' },
    releases: {
      enabled: true,
      file: 'RELEASES.md',
      productName: basename(dir),
      scopeAreas: {},
      emptyRelease: DEFAULT_EMPTY_RELEASE,
      carriedHotfixNotes: 'drop',
    },
    versionHook: true,
    hotfix: { branchPrefix: 'hotfix/' },
    packages: null,
    excludePaths: null,
    release: null,
  }
}

// A package name ends up in a default tag prefix and a default filename, so it
// is held to the same character set as a prefix.
const PACKAGE_NAME = /^[A-Za-z0-9._-]+$/
const PACKAGE_STRING_FIELDS = ['tagPrefix', 'releasesFile', 'changelogFile', 'productName', 'dir', 'npm']

function packagesError(message) {
  return new Error(`Invalid ${CONFIG_FILE}: packages${message}`)
}

/**
 * Check `packages` and return it as written. Throws on anything malformed:
 * unlike the other keys, a package typo silently ignored would release the
 * wrong commits under the right name.
 */
function validatePackages(packages) {
  if (!isObject(packages)) throw packagesError(' must be an object of package entries')
  for (const [name, entry] of Object.entries(packages)) {
    if (!PACKAGE_NAME.test(name)) {
      throw packagesError(`: "${name}" is not a usable package name (letters, digits, . _ -)`)
    }
    if (!isObject(entry)) throw packagesError(`.${name} must be an object`)
    for (const field of PACKAGE_STRING_FIELDS) {
      const value = entry[field]
      if (value !== undefined && (typeof value !== 'string' || !value.trim())) {
        throw packagesError(`.${name}.${field} must be a non-empty string`)
      }
    }
    if (entry.tagPrefix !== undefined) {
      try {
        tagScheme(entry.tagPrefix)
      } catch (error) {
        throw packagesError(`.${name}.tagPrefix: ${error.message}`)
      }
    }
    if (
      entry.paths !== undefined &&
      (!Array.isArray(entry.paths) ||
        entry.paths.length === 0 ||
        entry.paths.some((p) => typeof p !== 'string' || !p.trim()))
    ) {
      throw packagesError(`.${name}.paths must be a non-empty array of path globs`)
    }
  }
  return packages
}

/**
 * One package's settings with the defaults filled in, or null when `name` is
 * not configured.
 */
function resolvePackage(config, name) {
  const entry = config.packages && Object.hasOwn(config.packages, name) ? config.packages[name] : null
  if (!entry) return null
  const tagPrefix = entry.tagPrefix || `${name}@`
  // A package with a `dir` keeps its files beside its package.json; without
  // one there is nowhere of its own, so they sit at the root under its name.
  const dir = entry.dir ? entry.dir.replace(/\/+$/, '') : null
  return {
    name,
    tagPrefix,
    scheme: tagScheme(tagPrefix),
    paths: entry.paths || null,
    releasesFile: entry.releasesFile || (dir ? `${dir}/RELEASES.md` : `RELEASES-${name}.md`),
    changelogFile: entry.changelogFile || (dir ? `${dir}/CHANGELOG.md` : `CHANGELOG-${name}.md`),
    // Where the notes went before 3.0.0, when `dir` did not move them: only
    // set when this package's notes would now land somewhere else.
    legacyReleasesFile: !entry.releasesFile && dir ? `RELEASES-${name}.md` : null,
    productName: entry.productName || name,
    dir: entry.dir || null,
    npm: entry.npm || null,
  }
}

/**
 * Check `excludePaths` and return it as written. Throws on anything malformed:
 * a typo read as absent would put another product's notes in this one's file.
 */
function validateExcludePaths(globs) {
  if (!Array.isArray(globs) || globs.length === 0 || globs.some((g) => typeof g !== 'string' || !g.trim())) {
    throw new Error(`Invalid ${CONFIG_FILE}: excludePaths must be a non-empty array of path globs`)
  }
  return globs
}

/**
 * What `--package <name>` walks: the package with its defaults filled in, and
 * how its commits are attributed among every configured package. Throws,
 * naming the configured packages, when `name` is not one of them.
 */
function packageWalk(config, name) {
  const pkg = resolvePackage(config, name)
  if (!pkg) {
    const known = Object.keys(config.packages || {})
    throw usageError(
      known.length
        ? `No package "${name}" in ${CONFIG_FILE} — configured: ${known.join(', ')}`
        : `--package ${name}: ${CONFIG_FILE} configures no packages`,
    )
  }
  const packages = Object.keys(config.packages).map((n) => resolvePackage(config, n))
  return { pkg, attribution: attributionFor(pkg, packages) }
}

// --- the generators' shared command line -----------------------------------
// Both generators take the same flags. Kept here rather than in a lib file of
// their own because every consumer already installs this one.

function usageError(message) {
  const error = new Error(message)
  error.code = 'USAGE'
  return error
}

/** Pull `--package <name>` out of the arguments, so what remains reads as before. */
function takePackageArg(args) {
  const idx = args.indexOf('--package')
  if (idx < 0) return { name: null, rest: args }
  const name = args[idx + 1]
  if (!name || name.startsWith('-')) throw usageError('--package needs a package name')
  return { name, rest: [...args.slice(0, idx), ...args.slice(idx + 2)] }
}

/**
 * Refuse any argument that looks like a flag and is not one of `known`.
 * Before this, an unknown flag fell through to the version slot and was
 * written as a section heading (`## --package`).
 */
function refuseUnknownFlags(args, known) {
  const unknown = args.find((a) => a.startsWith('-') && !known.includes(a))
  if (unknown !== undefined) throw usageError(`unknown option ${unknown}`)
}

function releaseError(message) {
  return new Error(`Invalid ${CONFIG_FILE}: release${message}`)
}

/**
 * Check `release` and return it as written, like `packages`. Its presence is
 * the opt-in to the release scripts, so a malformed value refuses rather than
 * being read as absent.
 */
function validateRelease(release) {
  if (!isObject(release)) throw releaseError(' must be an object')
  if (release.staged !== undefined && typeof release.staged !== 'boolean') {
    throw releaseError('.staged must be true or false')
  }
  if (release.test !== undefined && (typeof release.test !== 'string' || !release.test.trim())) {
    throw releaseError('.test must be a non-empty command string')
  }
  if (
    release.preTag !== undefined &&
    (!Array.isArray(release.preTag) || release.preTag.some((c) => typeof c !== 'string' || !c.trim()))
  ) {
    throw releaseError('.preTag must be an array of command strings')
  }
  if (release.recordedHashes !== undefined) {
    if (!Array.isArray(release.recordedHashes)) {
      throw releaseError('.recordedHashes must be an array of { files, pattern }')
    }
    release.recordedHashes.forEach((source, i) => {
      const at = `.recordedHashes[${i}]`
      if (!isObject(source)) throw releaseError(`${at} must be { files, pattern }`)
      if (
        !Array.isArray(source.files) ||
        source.files.length === 0 ||
        source.files.some((f) => typeof f !== 'string' || !f.trim())
      ) {
        throw releaseError(`${at}.files must be a non-empty array of path globs`)
      }
      let re
      try {
        re = new RegExp(source.pattern)
      } catch (error) {
        throw releaseError(`${at}.pattern is not a valid regular expression: ${error.message}`)
      }
      if (typeof source.pattern !== 'string' || new RegExp(`${re.source}|`).exec('').length < 2) {
        throw releaseError(`${at}.pattern must capture the hash in group 1`)
      }
    })
  }
  if (release.rootName !== undefined && (typeof release.rootName !== 'string' || !PACKAGE_NAME.test(release.rootName))) {
    throw releaseError('.rootName must be a name of letters, digits, . _ -')
  }
  if (release.checks !== undefined) {
    if (!isObject(release.checks)) throw releaseError('.checks must be an object of { command, series } groups')
    for (const [name, group] of Object.entries(release.checks)) {
      const at = `.checks.${name}`
      if (!isObject(group)) throw releaseError(`${at} must be { command, series }`)
      if (typeof group.command !== 'string' || !group.command.trim()) {
        throw releaseError(`${at}.command must be a non-empty command string`)
      }
      const series = group.series
      const listed =
        Array.isArray(series) && series.length > 0 && series.every((s) => typeof s === 'string' && s.trim())
      if (series !== '*' && !listed) throw releaseError(`${at}.series must be "*" or a non-empty array of series names`)
    }
  }
  if (
    release.changeIgnore !== undefined &&
    (!Array.isArray(release.changeIgnore) ||
      release.changeIgnore.length === 0 ||
      release.changeIgnore.some((g) => typeof g !== 'string' || !g.trim()))
  ) {
    throw releaseError('.changeIgnore must be a non-empty array of path globs')
  }
  if (release.autoMajor !== undefined && typeof release.autoMajor !== 'boolean') {
    throw releaseError('.autoMajor must be true or false')
  }
  if (release.zeroMajor !== undefined && !['semver', 'strict'].includes(release.zeroMajor)) {
    throw releaseError('.zeroMajor must be "semver" or "strict"')
  }
  return release
}

/** The root series' name: `release.rootName`, else `root`. */
function rootSeriesName(config) {
  return (config.release && config.release.rootName) || 'root'
}

/**
 * Every release series, root first then `packages` in config order. Refuses
 * when the root's name is also a package's, since a series flag or a check
 * group naming it could not say which one it meant.
 */
function seriesNames(config) {
  const root = rootSeriesName(config)
  const packages = Object.keys(config.packages || {})
  if (packages.includes(root)) {
    throw releaseError(`.rootName "${root}" is also a package name — give the root series a name of its own`)
  }
  return [root, ...packages]
}

/**
 * Cross-checks that need `packages` and `release` together. A check group
 * naming a series that does not exist would silently never run, so it refuses.
 */
function validateSeries(config) {
  // Only when a key that reads series is set: a package already called `root`
  // in a config that names no series is legal today and stays legal.
  if (!config.release || (config.release.rootName === undefined && config.release.checks === undefined)) return
  const known = seriesNames(config)
  for (const [name, group] of Object.entries(config.release.checks || {})) {
    if (group.series === '*') continue
    const unknown = group.series.find((s) => !known.includes(s))
    if (unknown !== undefined) {
      throw releaseError(`.checks.${name}.series names "${unknown}", which is not a series — known: ${known.join(', ')}`)
    }
  }
}

/**
 * Merge a parsed config over the defaults. Only known keys are copied (unknown
 * keys are ignored for forward-compat); `scopeAreas` is replaced wholesale, not
 * deep-merged, since it's a complete map.
 */
function mergeConfig(base, parsed) {
  if (!isObject(parsed)) return base

  if (typeof parsed.version === 'number') base.version = parsed.version
  if (typeof parsed.versionHook === 'boolean') base.versionHook = parsed.versionHook

  if (isObject(parsed.changelog)) {
    if (typeof parsed.changelog.enabled === 'boolean') {
      base.changelog.enabled = parsed.changelog.enabled
    }
    if (typeof parsed.changelog.file === 'string' && parsed.changelog.file.trim()) {
      base.changelog.file = parsed.changelog.file.trim()
    }
  }

  if (isObject(parsed.releases)) {
    if (typeof parsed.releases.enabled === 'boolean') {
      base.releases.enabled = parsed.releases.enabled
    }
    if (typeof parsed.releases.file === 'string' && parsed.releases.file.trim()) {
      base.releases.file = parsed.releases.file.trim()
    }
    if (typeof parsed.releases.productName === 'string' && parsed.releases.productName.trim()) {
      base.releases.productName = parsed.releases.productName.trim()
    }
    if (isObject(parsed.releases.scopeAreas)) {
      base.releases.scopeAreas = { ...parsed.releases.scopeAreas }
    }
    // Only an explicit `false` turns the placeholder off. Anything else that is
    // not usable text keeps the default, so a typo cannot silently bring back
    // the gap in RELEASES.md this key exists to close.
    const empty = parsed.releases.emptyRelease
    if (empty === false) {
      base.releases.emptyRelease = null
    } else if (typeof empty === 'string' && empty.trim()) {
      base.releases.emptyRelease = empty.trim()
    }
    // A note a hotfix already shipped: dropped, or kept as "Already on prod
    // since <tag>". Anything but "note" keeps the default, so a typo cannot
    // bring the duplicates back.
    if (parsed.releases.carriedHotfixNotes === 'note') base.releases.carriedHotfixNotes = 'note'
  }

  // `null` reads as absent, like leaving the key out.
  if (parsed.packages != null) base.packages = validatePackages(parsed.packages)
  if (parsed.excludePaths != null) base.excludePaths = validateExcludePaths(parsed.excludePaths)
  if (parsed.release != null) base.release = validateRelease(parsed.release)
  validateSeries(base)

  if (isObject(parsed.hotfix)) {
    if (typeof parsed.hotfix.branchPrefix === 'string' && parsed.hotfix.branchPrefix.trim()) {
      base.hotfix.branchPrefix = parsed.hotfix.branchPrefix.trim()
    }
  }

  return base
}

/**
 * Load and normalise config from `dir` (default cwd). Missing file → all
 * defaults. Malformed JSON → throws a clear Error (callers exit non-zero).
 */
function loadConfig(dir = process.cwd()) {
  const base = defaultsFor(dir)
  const file = join(dir, CONFIG_FILE)

  let raw
  try {
    raw = readFileSync(file, 'utf-8')
  } catch (error) {
    if (error.code === 'ENOENT') return base
    throw error
  }

  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new Error(`Invalid ${CONFIG_FILE}: ${error.message}`)
  }

  return mergeConfig(base, parsed)
}

module.exports = {
  loadConfig,
  resolvePackage,
  packageWalk,
  takePackageArg,
  refuseUnknownFlags,
  rootSeriesName,
  seriesNames,
  DEFAULT_CONFIG,
  DEFAULT_EMPTY_RELEASE,
  SCHEMA_VERSION,
  CONFIG_FILE,
}
