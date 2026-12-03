'use strict'

// publish.yml runs on request only: a tag push must not publish, because the
// release is the machine-wide install (scripts/install-global.cjs), and npm
// is the occasional extra (`pnpm run publish:npm`).

const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..')
const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'publish.yml'), 'utf8')
const triggers = workflow.slice(workflow.indexOf('\non:'), workflow.indexOf('\npermissions:'))

test('publish.yml is dispatched by hand and has no push trigger', () => {
  assert.match(triggers, /^ {2}workflow_dispatch:/m)
  assert.doesNotMatch(triggers, /^ {2}push:/m)
})

test('publish.yml refuses a dispatch that is not on a tag, and checks the tag on every run', () => {
  assert.match(workflow, /GITHUB_REF_TYPE" != "tag"/)
  assert.doesNotMatch(workflow, /if: github\.event_name == 'push'/)
})

test('package.json: publish:npm dispatches on the version tag; postversion installs, then pushes', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.strictEqual(scripts['publish:npm'], 'gh workflow run publish.yml --ref v$npm_package_version')
  assert.strictEqual(scripts.postversion, 'node scripts/install-global.cjs && git push --follow-tags')
  assert.strictEqual(scripts['install:global'], 'node scripts/install-global.cjs')
})
