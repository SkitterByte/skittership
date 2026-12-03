'use strict'

// inferBump: the rule `release.cjs --auto` applies to a series' commits.

const { test } = require('node:test')
const assert = require('node:assert')
const path = require('node:path')

const { inferBump } = require(path.join(__dirname, '..', 'assets', 'scripts', 'lib', 'infer-bump.cjs'))

let n = 0
const c = (subject, body = '') => {
  n += 1
  return `h${n}\0${subject}\0${body}`
}

test('only chore/ci/test commits infer patch, with nothing deciding it', () => {
  const r = inferBump([c('chore: tidy'), c('ci: cache'), c('test: more')], { current: '1.2.3' })
  assert.strictEqual(r.bump, 'patch')
  assert.deepStrictEqual(r.decidedBy, [])
  assert.deepStrictEqual(r.unparsed, [])
})

test('Release-Note: none does not promote', () => {
  const r = inferBump([c('chore: x', 'Release-Note: none')], { current: '1.0.0' })
  assert.strictEqual(r.bump, 'patch')
})

test('a fix with a Release-Note stays patch (a note never promotes)', () => {
  const r = inferBump([c('fix(sync): y', '- Fix it\n\nRelease-Note: Sync no longer drops rows.')], {
    current: '1.0.0',
  })
  assert.strictEqual(r.bump, 'patch')
  assert.deepStrictEqual(r.decidedBy, [])
})

test('one feat infers minor and names that commit', () => {
  const feat = c('feat(tasks): sort-by')
  const r = inferBump([c('chore: a'), feat, c('fix: b')], { current: '1.0.0' })
  assert.strictEqual(r.bump, 'minor')
  assert.deepStrictEqual(r.decidedBy, [{ hash: feat.split('\0')[0], subject: 'feat(tasks): sort-by' }])
})

test('fix!: and a BREAKING CHANGE footer each infer major', () => {
  assert.strictEqual(inferBump([c('feat: a'), c('fix!: drop flag')], { current: '2.0.0' }).bump, 'major')
  const footer = inferBump([c('refactor: x', 'BREAKING CHANGE: config renamed')], { current: '2.0.0' })
  assert.strictEqual(footer.bump, 'major')
  assert.deepStrictEqual(footer.decidedBy.map((d) => d.subject), ['refactor: x'])
})

test('0.x under semver (the default) shifts down: breaking → minor, feat → patch', () => {
  assert.strictEqual(inferBump([c('fix!: x')], { current: '0.4.1' }).bump, 'minor')
  assert.strictEqual(inferBump([c('fix!: x')], { current: '0.4.1' }).shifted, true)
  assert.strictEqual(inferBump([c('chore: x')], { current: '0.4.1' }).shifted, false)
  assert.strictEqual(inferBump([c('feat: x')], { current: '0.4.1' }).bump, 'patch')
  assert.strictEqual(inferBump([c('chore: x')], { current: '0.4.1' }).bump, 'patch')
  assert.strictEqual(inferBump([c('feat: x')], { current: '0.4.1', zeroMajor: 'semver' }).bump, 'patch')
})

test('0.x under strict applies the >=1.0 rule', () => {
  assert.strictEqual(inferBump([c('fix!: x')], { current: '0.4.1', zeroMajor: 'strict' }).bump, 'major')
  assert.strictEqual(inferBump([c('feat: x')], { current: '0.4.1', zeroMajor: 'strict' }).bump, 'minor')
})

test('an unparsed commit counts as patch and is listed, never dropped', () => {
  const merge = c("Merge branch 'x'")
  const r = inferBump([merge, c('chore: a')], { current: '1.0.0' })
  assert.strictEqual(r.bump, 'patch')
  assert.deepStrictEqual(r.unparsed, [{ hash: merge.split('\0')[0], subject: "Merge branch 'x'" }])
})

test('an unparsed commit beside a feat: minor, and the unparsed one is still listed', () => {
  const r = inferBump([c('feat: a'), c('Update stuff')], { current: '1.0.0' })
  assert.strictEqual(r.bump, 'minor')
  assert.deepStrictEqual(r.unparsed.map((u) => u.subject), ['Update stuff'])
})

test('no commits infer patch with nothing listed (stays silent)', () => {
  assert.deepStrictEqual(inferBump([], { current: '1.0.0' }), { bump: 'patch', decidedBy: [], unparsed: [], shifted: false })
})
