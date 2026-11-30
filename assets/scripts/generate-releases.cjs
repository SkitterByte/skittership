#!/usr/bin/env node
'use strict'

/**
 * Generate user-facing release notes from `Release-Note:` commit footers.
 * Sibling to generate-changelog.cjs (which builds the dev-facing CHANGELOG from
 * commit subjects). Both walk the same tag ranges via lib/git-commits.cjs.
 *
 * Opt-in: ONLY commits carrying a `Release-Note:` footer appear here. The dev
 * subject stays terse; the footer carries the user-facing sentence. A release
 * with no notes still gets its heading and a one-line placeholder
 * (`releases.emptyRelease`), so the newest section is always the version that
 * shipped rather than the last one that happened to have user-facing changes.
 *
 *   feat(tasks): explicit state/created dates + sort-by
 *
 *   - Add stateEnteredAt column, sortBy param
 *
 *   Release-Note: You can now sort your task inbox by when an item entered its
 *     current state or when it was created, with both dates shown on every row.
 *
 * Footer grammar:
 *   Release-Note: <text>        user-facing note (multi-line via continuation)
 *   Release-Note!: <text>       same, but also promoted into the Highlights line
 *   Release-Area: <name>        override the scope->area mapping
 *   Release-Note: none          explicit "not user-facing" (skipped)
 *
 * Project-specific values — the scope→area map, the product name in the header,
 * and the output filename — are injected (skittership's config loader supplies
 * them in production). Unmapped scopes fall back to Title-Case of the scope.
 */

const { execFileSync } = require('node:child_process')
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { basename, dirname, join } = require('node:path')

const {
  DEFAULT_SCHEME,
  escapeRegex,
  getAllVersionTags,
  getCommitsBetween,
  getCommitsSinceLastTag,
  getTagDate,
  exclusionFor,
  selectCommits,
  reportExcluded,
  compareVersions,
  indexOfOlderSection,
  nearestAncestorTag,
  parseCommit,
  parseRange,
  countCommitsSince,
  tagExists,
  VERSION_PATTERN,
} = require('./lib/git-commits.cjs')
const {
  loadConfig,
  packageWalk,
  takePackageArg,
  refuseUnknownFlags,
  DEFAULT_EMPTY_RELEASE,
} = require('./lib/config.cjs')
const { HOTFIX_TAG, carriedFrom, hotfixTagsBefore, isAncestor, tagTimes } = require('./lib/hotfix-carry.cjs')

// Buckets render in this order within each area.
const BUCKET_ORDER = ['Action required', 'New', 'Improved', 'Fixed']

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const DEFAULT_FILE = 'RELEASES.md'

/**
 * Write the generated file, making its directory first: a package's file
 * defaults to `<dir>/…`, and a configured path may name a folder not yet made.
 */
function writeOutput(path, content) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content, 'utf-8')
}

/** A line that looks like a footer key: `Key: ` (stops note continuation). */
const FOOTER_KEY = /^[A-Za-z][\w-]*:\s/

function defaultProductName() {
  return basename(process.cwd())
}

function defaultReleasesHeader(productName, changelogFile = 'CHANGELOG.md') {
  return `# Release Notes

What's new for users of ${productName}. For the full technical log see
[${changelogFile}](./${changelogFile}).

Generated from \`Release-Note:\` commit footers.
`
}

/** Map a conventional type (+breaking flag) to a user bucket, or null to omit. */
function bucketFor(type, breaking) {
  if (breaking) return 'Action required'
  switch (type) {
    case 'feat':
      return 'New'
    case 'fix':
      return 'Fixed'
    case 'perf':
    case 'refactor':
      return 'Improved'
    default:
      // docs / style / test / chore / build / ci / unknown → never user-facing
      return null
  }
}

function titleCase(value) {
  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ')
}

/**
 * Resolve the user-facing area: explicit override wins, else the injected
 * scope→area map, else Title-Case of the scope. Missing scope → 'General'.
 */
function resolveArea(scope, override, scopeAreas = {}) {
  if (override && override.trim()) return override.trim()
  if (!scope) return 'General'
  return scopeAreas[scope.toLowerCase()] ?? titleCase(scope)
}

/**
 * Extract the user-facing note from a parsed commit, or null if the commit has
 * no `Release-Note:` footer, is marked `none`, or is a non-user-facing type.
 */
function parseReleaseNote(commit, scopeAreas = {}) {
  const bucket = bucketFor(commit.type, commit.breaking)
  if (!bucket) return null // omitted type — never user-facing, even with a footer

  const body = commit.body
  if (!body) return null

  const lines = body.split('\n')
  let noteText = null
  let highlight = false
  let areaOverride

  for (let i = 0; i < lines.length; i += 1) {
    const noteMatch = lines[i].match(/^Release-Note(!)?:\s*(.*)$/i)
    if (noteMatch) {
      highlight = Boolean(noteMatch[1])
      const parts = [noteMatch[2]]
      // Gather continuation lines (indented or unindented prose) until a blank
      // line, another footer key, or end of body.
      for (let j = i + 1; j < lines.length; j += 1) {
        const next = lines[j]
        if (next.trim() === '') break
        if (FOOTER_KEY.test(next)) break
        parts.push(next.trim())
      }
      noteText = parts.join(' ').replace(/\s+/g, ' ').trim()
      continue
    }
    const areaMatch = lines[i].match(/^Release-Area:\s*(.+)$/i)
    if (areaMatch) areaOverride = areaMatch[1].trim()
  }

  if (!noteText) return null
  if (/^none$/i.test(noteText)) return null // explicit not-user-facing marker

  return {
    area: resolveArea(commit.scope, areaOverride, scopeAreas),
    bucket,
    text: noteText,
    highlight,
    hash: commit.hash,
  }
}

/** ISO `2026-06-19` → friendly `19 Jun 2026` (parsed without Date to avoid TZ shift). */
function formatReleaseDate(isoDate) {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return isoDate
  const [, year, month, day] = match
  return `${Number.parseInt(day, 10)} ${MONTHS[Number.parseInt(month, 10) - 1]} ${year}`
}

/**
 * Render one release section: heading, optional Highlights, then areas × buckets.
 * With no notes, the heading and `emptyText` instead.
 */
function renderReleasesSection(version, isoDate, notes, emptyText = DEFAULT_EMPTY_RELEASE) {
  const lines = []
  lines.push(`## ${version} — ${formatReleaseDate(isoDate)}`)
  lines.push('')

  if (notes.length === 0) {
    lines.push(emptyText)
    return lines.join('\n') + '\n'
  }

  const highlights = notes.filter((n) => n.highlight && !n.carried)
  if (highlights.length === 1) {
    lines.push(`**Highlights:** ${highlights[0].text}`)
    lines.push('')
  } else if (highlights.length > 1) {
    lines.push('**Highlights:**')
    highlights.forEach((h) => lines.push(`- ${h.text}`))
    lines.push('')
  }

  const areas = [...new Set(notes.map((n) => n.area))].sort((a, b) => a.localeCompare(b))
  for (const area of areas) {
    lines.push(`### ${area}`)
    const areaNotes = notes.filter((n) => n.area === area)
    for (const bucket of BUCKET_ORDER) {
      areaNotes
        .filter((n) => n.bucket === bucket && !n.carried)
        .forEach((n) => lines.push(`- **${bucket}** — ${n.text}`))
    }
    // `releases.carriedHotfixNotes: "note"` — shipped already, said once.
    areaNotes
      .filter((n) => n.carried)
      .forEach((n) => lines.push(`- Already on prod since ${n.carried}: ${n.text}`))
    lines.push('')
  }

  return lines.join('\n').trimEnd() + '\n'
}

function sectionRegex(version) {
  return new RegExp(
    `(^|\\n)## ${escapeRegex(version)} [^\\n]*\\n[\\s\\S]*?(?=\\n## \\d|\\n---|$)`,
  )
}

/** A version's section as it stands in `content`, or null. */
function extractReleasesSection(content, version) {
  const match = content.match(sectionRegex(version))
  return match ? `${match[0].slice(match[1].length).trimEnd()}\n` : null
}

const isHotfixVersion = (version) => HOTFIX_TAG.test(version)

/**
 * Idempotently insert/replace a release's section by version (newest on top).
 *
 * `timeOf(version)`, when given, is the version's tag time (unix seconds) or
 * undefined. A hotfix section is placed by that time against its neighbours —
 * on the base branch a hotfix of an old release ships between two newer ones —
 * while two mainline sections keep descending version order, as they always
 * have. Ties, and anything untimed, fall back to version order.
 */
function upsertReleasesSection(content, newSection, version, timeOf = null) {
  const existingRegex = sectionRegex(version)
  const existingMatch = content.match(existingRegex)
  if (existingMatch) {
    const leading = existingMatch[1] ?? ''
    return content.replace(existingRegex, `${leading}${newSection.trimEnd()}\n`)
  }

  // Insert above the first section OLDER than this one, so sections stay in
  // descending version order regardless of the order they are written in.
  // Retro-fill walks oldest-first, so "insert above whatever is currently
  // first" would leave the oldest release on top. The heading must capture a
  // suffixed version whole: `36.4.0-hotfix.1` read as no-match let hotfix.2
  // land below it, above `36.4.0`.
  const headingRe = new RegExp(`\\n## (${VERSION_PATTERN})\\s`)
  const olderIdx = timeOf
    ? indexOfOlderByTime(content, version, headingRe, timeOf)
    : indexOfOlderSection(content, version, headingRe)
  if (olderIdx >= 0) {
    const before = content.slice(0, olderIdx).replace(/\s+$/, '')
    const after = content.slice(olderIdx + 1)
    return `${before}\n\n${newSection}\n${after}`
  }

  return `${content.replace(/\s+$/, '')}\n\n${newSection}`
}

function indexOfOlderByTime(content, version, headingRegex, timeOf) {
  const re = new RegExp(headingRegex.source, 'g')
  const mine = timeOf(version)
  let match
  while ((match = re.exec(content)) !== null) {
    const theirs = timeOf(match[1])
    const timed =
      (isHotfixVersion(version) || isHotfixVersion(match[1])) &&
      mine !== undefined &&
      theirs !== undefined &&
      mine !== theirs
    const older = timed ? theirs < mine : compareVersions(match[1], version) < 0
    if (older) return match.index
  }
  return -1
}

/** Remove a version's section entirely, if present. */
function removeReleasesSection(content, version) {
  const regex = sectionRegex(version)
  if (!regex.test(content)) return { content, removed: false }
  return { content: content.replace(regex, '').replace(/\n{3,}/g, '\n\n'), removed: true }
}

function readReleases(path, header) {
  try {
    return readFileSync(path, 'utf-8')
  } catch {
    return header
  }
}

function getCurrentVersion(dir = '.') {
  const file = join(process.cwd(), dir, 'package.json')
  try {
    const packageJson = JSON.parse(readFileSync(file, 'utf-8'))
    return packageJson.version
  } catch {
    console.error(dir === '.' ? 'Error reading package.json' : `Error reading ${join(dir, 'package.json')}`)
    process.exit(1)
  }
}

/**
 * Pull `--range <from>..<to>` out of the arguments, so what remains reads as
 * before. Exits non-zero, having written nothing, on a malformed range or one
 * combined with --retro (which pairs tags itself).
 */
function takeRangeArg(args, usage) {
  const idx = args.indexOf('--range')
  if (idx < 0) return { range: null, rest: args }
  const rest = [...args.slice(0, idx), ...args.slice(idx + 2)]
  try {
    if (rest.includes('--retro')) {
      throw new Error('--range and --retro do not combine: --retro pairs each tag with its own base.')
    }
    return { range: parseRange(args[idx + 1]), rest }
  } catch (error) {
    console.error(`\n✖ ${error.message}\n  ${usage}\n`)
    process.exit(1)
  }
}

/**
 * The release notes in `commitLines`. With `carry` (`{ end, cutoff, mode,
 * times, dropped }`), a note whose commit a hotfix already shipped is left out
 * and pushed onto `carry.dropped` — or, in `"note"` mode, kept and marked with
 * the hotfix tag it shipped in.
 */
function notesFor(commitLines, scopeAreas, carry = null) {
  const pairs = commitLines
    .map(parseCommit)
    .filter((c) => c !== null)
    .map((commit) => ({ commit, note: parseReleaseNote(commit, scopeAreas) }))
    .filter((p) => p.note !== null)
  if (!carry || pairs.length === 0) return pairs.map((p) => p.note)

  const carried = carriedFrom(
    pairs.map((p) => p.commit),
    carry,
  )
  const notes = []
  for (const { commit, note } of pairs) {
    const tag = carried.get(commit.hash)
    if (!tag) notes.push(note)
    else if (carry.mode === 'note') notes.push({ ...note, carried: tag })
    else carry.dropped.push({ tag, text: note.text })
  }
  return notes
}

function reportCarried(dropped, label = '') {
  if (dropped.length === 0) return
  console.log(`  ${label}${dropped.length} note(s) already shipped by a hotfix were left out:`)
  for (const { tag, text } of dropped) console.log(`    ${tag}: ${text}`)
}

/** `version`'s section as the hotfix tag itself recorded it, or null. */
function sectionFromTag(tag, file, version) {
  try {
    const text = execFileSync('git', ['show', `${tag}:${file}`], { encoding: 'utf-8', stdio: 'pipe' })
    return extractReleasesSection(text, version)
  } catch {
    return null // the tag carries no such file — nothing to copy
  }
}

/**
 * Copy into `content` each hotfix section the base branch is missing: every
 * hotfix tag dated at or before `cutoff` that is not an ancestor of `end`,
 * read from that tag's own release-notes file. A section already present is
 * left exactly as it is, so regenerating never duplicates or rewrites one.
 *
 * A tag whose file has no section for it (notes off, an empty release with
 * placeholders off) is skipped: there is nothing it shipped to copy.
 */
function syncHotfixSections(content, { end, cutoff, file, scheme, times, timeOf }) {
  let added = 0
  for (const { tag } of hotfixTagsBefore(end, cutoff, times)) {
    const version = scheme.versionOf(tag)
    if (!version || extractReleasesSection(content, version)) continue
    const section = sectionFromTag(tag, file, version)
    if (!section) continue
    content = upsertReleasesSection(content, section, version, timeOf)
    added += 1
  }
  return { content, added }
}

/**
 * Split walked commits into this walk's lines and the orphans: commits
 * carrying a real note that no configured package claims.
 *
 * BLIND SPOT: attribution reads CHANGED PATHS. A user-facing commit that only
 * touches files outside every package (docs/, scripts/) is an orphan. That is
 * usually right — such a commit should not carry a footer — and it is why
 * orphans are listed on every run rather than dropped in silence.
 */
function select(walked, attribution) {
  return selectCommits(walked, attribution, (line) => {
    const commit = parseCommit(line)
    return Boolean(commit && parseReleaseNote(commit))
  })
}

function reportOrphans(orphans, label = '') {
  if (orphans.length === 0) return
  console.log(
    `  ${label}${orphans.length} Release-Note footer(s) match no configured package and were not included:`,
  )
  for (const subject of orphans) console.log(`    ${subject}`)
}

function resolveOptions(options = {}) {
  return {
    file: options.file || DEFAULT_FILE,
    productName: options.productName || defaultProductName(),
    scopeAreas: options.scopeAreas || {},
    changelogFile: options.changelogFile || 'CHANGELOG.md',
    // `null` is the explicit off; only an absent option takes the default.
    emptyRelease: options.emptyRelease === undefined ? DEFAULT_EMPTY_RELEASE : options.emptyRelease,
    scheme: options.scheme || DEFAULT_SCHEME,
    attribution: options.attribution || null,
    carriedHotfixNotes: options.carriedHotfixNotes === 'note' ? 'note' : 'drop',
  }
}

function updateReleases(newVersion, options = {}) {
  const orphans = []
  writeRelease(newVersion, options, orphans)
  reportOrphans(orphans)
}

function writeRelease(newVersion, options, orphans) {
  const {
    file,
    productName,
    scopeAreas,
    changelogFile,
    emptyRelease,
    scheme,
    attribution,
    carriedHotfixNotes,
  } = resolveOptions(options)
  const releasesPath = join(process.cwd(), file)
  const header = defaultReleasesHeader(productName, changelogFile)
  let content = readReleases(releasesPath, header)

  // Where this release ends, and when: its tag once it exists, else HEAD now
  // (the `npm version` path, where the tag is still to be made).
  const times = tagTimes()
  const ownTag = scheme.tagFor(newVersion)
  const end = options.range ? options.range.to : tagExists(ownTag) ? ownTag : 'HEAD'
  const cutoff = times.get(end) ?? Math.floor(Date.now() / 1000)
  const timeOf = (version) => times.get(scheme.tagFor(version))
  const carry = { end, cutoff, times, mode: carriedHotfixNotes, dropped: [] }

  // On the base branch, the hotfixes cut from older releases belong in this
  // file too: they shipped, and their notes are no longer listed as new.
  let synced = 0
  if (!isHotfixVersion(newVersion)) {
    const result = syncHotfixSections(content, { end, cutoff, file, scheme, times, timeOf })
    content = result.content
    synced = result.added
  }
  if (synced > 0) console.log(`  added ${synced} hotfix section(s) from their own tags`)

  let range = 'unknown range'
  const walked = getCommitsSinceLastTag(newVersion, {
    onRange: (r) => (range = r),
    scheme,
    withFiles: Boolean(attribution),
    range: options.range || null,
  })
  const selected = select(walked, attribution)
  reportExcluded(selected, attribution)
  orphans.push(...selected.orphans)
  const notes = notesFor(selected.lines, scopeAreas, carry)
  reportCarried(carry.dropped)
  if (notes.length === 0 && !emptyRelease) {
    console.log(`No Release-Note footers found since last tag — skipping ${file} update`)
    // Ensure the artifact exists so a version hook's downstream steps have a
    // file to act on even on a release with no user-facing notes.
    if (!existsSync(releasesPath) || synced > 0) writeOutput(releasesPath, content)
    return
  }

  // Date the section by its TAG when the version is already tagged, not by
  // today. Re-running a generator over a released version was silently
  // re-stamping a shipped release with the current date. getTagDate falls back
  // to today when the tag does not exist, which is the `npm version` path —
  // the version being released has no tag yet, so that stays unchanged.
  const date = getTagDate(scheme.tagFor(newVersion))
  const section = renderReleasesSection(newVersion, date, notes, emptyRelease)
  const before = content
  content = upsertReleasesSection(content, section, newVersion, timeOf)

  if (content === before && synced === 0) {
    // Do not claim an update that did not happen — and when the version is
    // already tagged, say how much work is deliberately excluded, so "no diff"
    // cannot read as "nothing pending".
    const tag = scheme.tagFor(newVersion)
    if (tagExists(tag)) {
      const pending = countCommitsSince(tag)
      console.log(`${tag} is already tagged — ${file} unchanged.`)
      if (pending > 0) {
        console.log(
          `${pending} commit(s) since that tag are not included; ` +
            `bump the version to release them.`,
        )
      }
    } else {
      console.log(`${file} already up to date with version ${newVersion} (${range})`)
    }
    return
  }

  writeOutput(releasesPath, content)
  if (notes.length === 0) {
    console.log(`✅ Updated ${file} with version ${newVersion} (no user-facing notes, ${range})`)
  } else {
    console.log(`✅ Updated ${file} with version ${newVersion} (${notes.length} note(s), ${range})`)
  }
}

function retroFillReleases(count, options = {}) {
  const {
    file,
    productName,
    scopeAreas,
    changelogFile,
    emptyRelease,
    scheme,
    attribution,
    carriedHotfixNotes,
  } = resolveOptions(options)
  const times = tagTimes()
  const timeOf = (version) => times.get(scheme.tagFor(version))
  const releasesPath = join(process.cwd(), file)
  const header = defaultReleasesHeader(productName, changelogFile)
  let content = readReleases(releasesPath, header)

  const tags = getAllVersionTags(scheme)
  if (tags.length === 0) {
    console.log('No version tags found — nothing to retro-fill')
    return
  }

  // Oldest-first so upsert leaves the newest on top.
  const targets = tags.slice(0, count).reverse()
  let updated = 0

  for (const tag of targets) {
    const version = scheme.versionOf(tag)

    // A hotfix from another line: its section is what that tag shipped, so
    // copy it rather than rebuilding it from a range this branch never held.
    if (isHotfixVersion(version) && !isAncestor(tag, 'HEAD')) {
      const shipped = sectionFromTag(tag, file, version)
      if (shipped) {
        content = upsertReleasesSection(content, shipped, version, timeOf)
        updated += 1
        console.log(`✅ ${tag}: copied its section from the tag`)
        continue
      }
    }

    // The release this one built on — its nearest ancestor tag, not its
    // neighbour by sort, which for a hotfix is a tag on another line.
    const previousTag = nearestAncestorTag(`${tag}^`, scheme)
    const selected = select(
      getCommitsBetween(previousTag, tag, { withFiles: Boolean(attribution) }),
      attribution,
    )
    reportOrphans(selected.orphans, `${tag}: `)
    reportExcluded(selected, attribution, `${tag}: `)
    const carry = { end: tag, cutoff: times.get(tag), times, mode: carriedHotfixNotes, dropped: [] }
    const notes = notesFor(selected.lines, scopeAreas, carry)
    reportCarried(carry.dropped, `${tag}: `)

    if (notes.length === 0 && !emptyRelease) {
      // No notes for this tag, and placeholders are switched off. Skipping
      // would leave behind any section written by an earlier run whose commit
      // range was wrong (e.g. before the tag existed), so drop it and let the
      // file tell the truth. With placeholders on, the upsert below replaces
      // such a section instead, which tells the same truth.
      const pruned = removeReleasesSection(content, version)
      if (pruned.removed) {
        content = pruned.content
        updated += 1
        console.log(`🧹 ${tag}: no Release-Note footers — removed stale section`)
      } else {
        console.log(`⚠️  ${tag}: no Release-Note footers — skipping`)
      }
      continue
    }

    const section = renderReleasesSection(version, getTagDate(tag), notes, emptyRelease)
    content = upsertReleasesSection(content, section, version, timeOf)
    updated += 1
    if (notes.length === 0) {
      console.log(`✅ ${tag}: no user-facing notes — wrote placeholder`)
    } else {
      console.log(`✅ ${tag}: wrote ${notes.length} note(s)`)
    }
  }

  if (updated > 0) {
    writeOutput(releasesPath, content)
    console.log(`✅ Retro-filled ${updated} release(s) into ${file}`)
  }
}

/**
 * Before 3.0.0 a package's notes defaulted to `RELEASES-<name>.md` at the root
 * even when it had a `dir`; now they default to `<dir>/RELEASES.md`. Warn when
 * the old file is there and the new one is not, so the history is moved
 * rather than started again. It never refuses: the old file may be kept on
 * purpose, and the fix is the user's choice of two.
 */
function warnLegacyFile(pkg) {
  const legacy = pkg.legacyReleasesFile
  if (!legacy || !existsSync(join(process.cwd(), legacy))) return
  if (existsSync(join(process.cwd(), pkg.releasesFile))) return
  console.warn(
    `⚠️  ${legacy} exists, but ${pkg.name}'s notes now default to ${pkg.releasesFile}.\n` +
      `   Move it to keep its history:  git mv ${legacy} ${pkg.releasesFile}\n` +
      `   or keep the old path:          set packages.${pkg.name}.releasesFile to "${legacy}"`,
  )
}

const USAGE = 'Usage: generate-releases.cjs [--package <name>] [--range <from>..<to>] [version | --retro [count]]'

/** A command-line mistake: say what, show the usage, and exit having written nothing. */
function refuseUsage(error) {
  if (error.code !== 'USAGE') throw error
  console.error(`\n✖ ${error.message}\n  ${USAGE}\n`)
  process.exit(1)
}

function main(argv) {
  let packageName
  let afterPackage
  try {
    ;({ name: packageName, rest: afterPackage } = takePackageArg(argv.slice(2)))
  } catch (error) {
    refuseUsage(error)
  }
  const { range, rest: args } = takeRangeArg(afterPackage, USAGE)
  try {
    refuseUnknownFlags(args, ['--retro'])
  } catch (error) {
    refuseUsage(error)
  }

  let config
  try {
    config = loadConfig()
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }

  if (!config.releases.enabled) {
    console.log('Release-notes generation disabled in skittership.config.json — skipping')
    return
  }

  let options = {
    file: config.releases.file,
    productName: config.releases.productName,
    scopeAreas: config.releases.scopeAreas,
    changelogFile: config.changelog.file,
    emptyRelease: config.releases.emptyRelease,
    carriedHotfixNotes: config.releases.carriedHotfixNotes,
  }
  if (range) options.range = range
  let versionDir = '.'
  if (packageName) {
    let walk
    try {
      walk = packageWalk(config, packageName)
    } catch (error) {
      if (error.code !== 'USAGE') throw error
      console.error(`✖ ${error.message}`)
      process.exit(1)
    }
    const { pkg, attribution } = walk
    warnLegacyFile(pkg)
    options = {
      ...options,
      file: pkg.releasesFile,
      productName: pkg.productName,
      scheme: pkg.scheme,
      attribution,
    }
    versionDir = pkg.dir
  } else if (config.excludePaths) {
    options.attribution = exclusionFor(config.excludePaths)
  }
  const retroIdx = args.indexOf('--retro')

  if (retroIdx >= 0) {
    // `--retro` with no count backfills every version tag. The npm helper the
    // installer wires (`releases:retro`) passes no count, so requiring one
    // made that script impossible to run.
    const countArg = args[retroIdx + 1]
    let count = Number.POSITIVE_INFINITY
    if (countArg !== undefined && !countArg.startsWith('-')) {
      count = Number.parseInt(countArg, 10)
      if (!Number.isFinite(count) || count <= 0) {
        console.error('Usage: generate-releases.cjs --retro [count]   (default: all version tags)')
        process.exit(1)
      }
    }
    retroFillReleases(count, options)
  } else {
    try {
      let version = args[0]
      if (!version) {
        if (!versionDir) {
          console.error(
            `✖ --package ${packageName}: pass the version, or set packages.${packageName}.dir ` +
              'so it can be read from that package.json',
          )
          process.exit(1)
        }
        version = getCurrentVersion(versionDir)
      }
      updateReleases(version, options)
    } catch (error) {
      if (error.code !== 'NO_BASE_TAG' && error.code !== 'BAD_RANGE') throw error
      console.error(`\n✖ ${error.message}\n`)
      process.exit(1)
    }
  }
}

module.exports = {
  bucketFor,
  resolveArea,
  parseReleaseNote,
  formatReleaseDate,
  renderReleasesSection,
  upsertReleasesSection,
  defaultReleasesHeader,
  updateReleases,
  retroFillReleases,
  removeReleasesSection,
  extractReleasesSection,
  BUCKET_ORDER,
}

// Run the CLI only when invoked directly (keeps pure functions importable).
if (require.main === module) {
  main(process.argv)
}
