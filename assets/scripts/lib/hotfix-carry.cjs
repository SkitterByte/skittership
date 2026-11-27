'use strict'

/**
 * Tell a fix carried over from a hotfix apart from new work.
 *
 * A suffix hotfix (`vX.Y.Z-hotfix.N`) ships from its own tag line, and its
 * fixes are then cherry-picked onto the base branch. Those copies have new
 * SHAs, so a walk of main's range lists them as new — but they are already on
 * prod, and their notes already shipped in the hotfix's own section.
 *
 * A commit is CARRIED from hotfix tag H when H is dated at or before the
 * release being written (B), H is not an ancestor of B, and either
 *   - its body names `(cherry picked from commit S)` for a commit S of H, or
 *   - failing that, its patch-id equals the patch-id of a commit of H.
 *
 * "A commit of H" is one reachable from H and not from B: everything the
 * hotfix line holds that main does not. Each is attributed to the EARLIEST
 * hotfix tag containing it, which is when it first reached prod.
 *
 * BLIND SPOT: a pick reworked so far that its patch-id changed, and made
 * WITHOUT -x, matches nothing and is still listed. That fails toward saying
 * too much, never toward hiding new work. A subject is never compared: two
 * commits can share one and change different things.
 */

const { execSync, execFileSync } = require('node:child_process')

const HOTFIX_TAG = /-hotfix\.\d+$/
const PICKED_FROM = /\(cherry picked from commit ([0-9a-f]{7,40})\)/g

const git = (args, input) =>
  execFileSync('git', args, { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'], input })

/** Every tag's commit time (unix seconds), peeled through annotated tags. */
function tagTimes() {
  const times = new Map()
  try {
    const out = git([
      'for-each-ref',
      '--format=%(refname:short)%00%(*committerdate:unix)%00%(committerdate:unix)',
      'refs/tags',
    ])
    for (const line of out.split('\n')) {
      if (!line) continue
      const [name, peeled, own] = line.split('\0')
      const t = Number.parseInt(peeled || own, 10)
      if (Number.isFinite(t)) times.set(name, t)
    }
  } catch {
    // No tags readable — nothing will be treated as carried.
  }
  return times
}

function isAncestor(a, b) {
  try {
    git(['merge-base', '--is-ancestor', a, b])
    return true
  } catch {
    return false
  }
}

function resolve(ref) {
  try {
    return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim()
  } catch {
    return null
  }
}

/** `patch-id commit` pairs for a `git log -p` over `revArgs`. */
function patchIds(revArgs) {
  const patch = execSync(`git log -p --no-merges --no-color --format=commit%x20%H ${revArgs}`, {
    encoding: 'utf-8',
    stdio: 'pipe',
    maxBuffer: 256 * 1024 * 1024,
  })
  if (!patch.trim()) return []
  return git(['patch-id', '--stable'], patch)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, sha] = line.split(' ')
      return { id, sha }
    })
}

/**
 * The hotfix tags that could have shipped work before `end`, oldest first,
 * each with its time. `end` is a ref; `cutoff` is unix seconds.
 */
function hotfixTagsBefore(end, cutoff, times = tagTimes()) {
  return [...times]
    .filter(([name, t]) => HOTFIX_TAG.test(name) && t <= cutoff && !isAncestor(name, end))
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .map(([tag, time]) => ({ tag, time }))
}

/**
 * Index what the qualifying hotfix tags shipped. Returns null when there is
 * nothing to compare against, so the caller can skip the work entirely.
 */
function buildIndex(end, cutoff, times) {
  const tags = hotfixTagsBefore(end, cutoff, times)
  if (tags.length === 0) return null
  const bySha = new Map()
  const byPatch = new Map()
  for (const { tag } of tags) {
    for (const { id, sha } of patchIds(`${tag} ^${end}`)) {
      if (bySha.has(sha)) continue // an earlier hotfix already shipped it
      bySha.set(sha, tag)
      if (!byPatch.has(id)) byPatch.set(id, tag)
    }
  }
  return bySha.size === 0 ? null : { bySha, byPatch }
}

function shaTag(index, named) {
  if (index.bySha.has(named)) return index.bySha.get(named)
  if (named.length < 40) {
    for (const [sha, tag] of index.bySha) if (sha.startsWith(named)) return tag
  }
  return null
}

/**
 * Which of `commits` (parsed, `{ hash, body }`) were carried from a hotfix
 * shipped before `end`. Returns a Map of commit hash → hotfix tag; a commit
 * absent from it is new work.
 */
function carriedFrom(commits, { end, cutoff, times } = {}) {
  const carried = new Map()
  if (commits.length === 0) return carried
  const endSha = resolve(end)
  if (!endSha) return carried
  const index = buildIndex(endSha, cutoff, times)
  if (!index) return carried

  const unmatched = []
  for (const c of commits) {
    let tag = null
    for (const m of (c.body || '').matchAll(PICKED_FROM)) {
      tag = shaTag(index, m[1])
      if (tag) break
    }
    if (tag) carried.set(c.hash, tag)
    else unmatched.push(c)
  }
  if (unmatched.length > 0) {
    const ids = patchIds(`--no-walk ${unmatched.map((c) => c.hash).join(' ')}`)
    for (const { id, sha } of ids) {
      const tag = index.byPatch.get(id)
      if (!tag) continue
      const c = unmatched.find((u) => sha.startsWith(u.hash))
      if (c) carried.set(c.hash, tag)
    }
  }
  return carried
}

module.exports = { HOTFIX_TAG, carriedFrom, hotfixTagsBefore, isAncestor, tagTimes }
