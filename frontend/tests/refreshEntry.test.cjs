const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')

const key = 'kp-root-revalidated-v1'
const bundle = '/assets/index-abcdef12.js'

function context(pathname, search = '') {
  const values = new Map([[key, '1'], ['mode', 'expert']])
  const calls = []
  const response = {
    ok: true,
    headers: { get: () => 'no-cache, max-age=0, must-revalidate' },
    text: async () => '<script src="' + bundle + '"></script>',
  }
  const { refreshLegacyEntry } = loadSource('refreshEntry.ts', {}, {
    location: { pathname, search },
    localStorage: { getItem: k => values.get(k), setItem: (k, value) => values.set(k, value) },
    fetch: async (url, options) => {
      calls.push([url, options.cache, options.credentials, options.redirect])
      return response
    },
  })
  return { refreshLegacyEntry, calls, values, response }
}

test('a versioned root link and a bookmark replace a legacy flag once per matching release', async () => {
  for (const [path, query] of [['/', '?v=175'], ['/dashboard', ''], ['/login', '']]) {
    const { refreshLegacyEntry, calls, values } = context(path, query)
    await refreshLegacyEntry(bundle)
    await refreshLegacyEntry(bundle)
    assert.deepEqual(calls, [['/', 'reload', 'same-origin', 'error']])
    assert.equal(values.get(key), bundle)
    assert.equal(values.get('mode'), 'expert')
  }
})

test('an ordinary fresh root request does not download the same document twice', async () => {
  const { refreshLegacyEntry, calls, values } = context('/')
  await refreshLegacyEntry(bundle)
  assert.deepEqual(calls, [])
  assert.equal(values.get(key), bundle)
})

test('a stale response from a retiring Pod or failed refresh leaves the next visit eligible to retry', async () => {
  const { refreshLegacyEntry, calls, values, response } = context('/apps')
  response.text = async () => '<script src="/assets/index-old.js"></script>'
  await refreshLegacyEntry(bundle)
  assert.equal(values.get(key), '1')
  response.text = async () => { throw new Error('disconnected') }
  await refreshLegacyEntry(bundle)
  assert.equal(values.get(key), '1')
  response.text = async () => bundle
  response.headers.get = () => null
  await refreshLegacyEntry(bundle)
  assert.equal(values.get(key), '1')
  assert.equal(calls.length, 3)
})
