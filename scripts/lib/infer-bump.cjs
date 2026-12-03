'use strict'

/**
 * Infer a release series' semver bump from the commits since its last tag.
 *
 *   breaking change (`type!:` or a BREAKING CHANGE footer)  → major
 *   any `feat`                                               → minor
 *   anything else                                            → patch
 *
 * A `Release-Note:` footer does NOT promote: this project's convention puts a
 * note on every user-visible fix, so a note promoting would make nearly every
 * release minor.
 *
 * Pre-1.0 (`0.y.z`) under `zeroMajor: "semver"` (the default) shifts down one
 * level — breaking → minor, feat → patch — per the semver convention that 0.x
 * minors may break. `"strict"` applies the ≥1.0 rule unchanged.
 *
 * A commit that does not parse as Conventional (a merge, a free-form subject)
 * is CANNOT TELL: it counts as patch-level and is listed under `unparsed`, so
 * the plan shows it. It is never promoted and never dropped.
 *
 * Pure: takes `hash\0subject\0body` lines (the shape the commit walk yields)
 * and touches no git.
 */

const { parseCommit } = require('./git-commits.cjs')

const LEVELS = ['patch', 'minor', 'major']
const ZERO_MAJOR_MODES = ['semver', 'strict']

function subjectOf(line) {
  return (line.split('\0')[1] || '').trim()
}

function hashOf(line) {
  return (line.split('\0')[0] || '').trim()
}

/**
 * @param {string[]} lines  `hash\0subject\0body` commit lines
 * @param {{ current?: string, zeroMajor?: 'semver'|'strict' }} [opts]
 * @returns {{ bump: 'patch'|'minor'|'major', decidedBy: {hash, subject}[], unparsed: {hash, subject}[], shifted: boolean }}
 *   `shifted` is true when the 0.x rule moved the bump down a level.
 */
function inferBump(lines, { current = null, zeroMajor = 'semver' } = {}) {
  const breaking = []
  const feats = []
  const unparsed = []
  for (const line of lines) {
    const entry = { hash: hashOf(line), subject: subjectOf(line) }
    const commit = parseCommit(line)
    if (!commit) {
      unparsed.push(entry)
      continue
    }
    if (commit.breaking) breaking.push(entry)
    else if (commit.type === 'feat') feats.push(entry)
  }

  let level = breaking.length ? 2 : feats.length ? 1 : 0
  const decidedBy = breaking.length ? breaking : feats.length ? feats : []
  const preOne = typeof current === 'string' && /^0\.\d+\.\d+/.test(current)
  const shifted = preOne && zeroMajor === 'semver' && level > 0
  if (shifted) level -= 1

  return { bump: LEVELS[level], decidedBy, unparsed, shifted }
}

module.exports = { inferBump, ZERO_MAJOR_MODES }
