const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const { inventoryState, inventoryLabel } = loadSource('pages/apps/inventory.ts')

test('returning to card view restores the filter, search and page with twelve apps per page', () => {
  for (const status of ['all', 'managed', 'other', 'Active', 'Stopped']) {
    const saved = Object.freeze({ search: 'team/api:v2', status, page: 3, pageSize: 50 })
    assert.deepEqual(structuredClone(inventoryState(saved, 25, 'apps')), { ...saved, pageSize: 12 })
    assert.equal(inventoryState(saved, 24, 'apps').page, 2)
    assert.equal(inventoryState(saved, 0, 'apps').page, 1)
  }
})

test('domain and release tables retain supported page sizes and clamp to the last populated page', () => {
  for (const mode of ['domains', 'releases']) {
    for (const pageSize of [10, 20, 50, 100]) {
      const saved = { page: 4, pageSize, search: 'web', status: 'managed' }
      assert.deepEqual(structuredClone(inventoryState(saved, pageSize + 1, mode)), { ...saved, page: 2 })
      assert.equal(inventoryState(saved, pageSize, mode).page, 1)
      assert.equal(inventoryState(saved, 0, mode).page, 1)
    }
  }
})

test('missing or malformed return state cannot leave an empty page or invalid filters', () => {
  const defaults = { search: '', status: 'all', page: 1, pageSize: 10 }
  for (const saved of [null, undefined, false, 'stale', { search: 9, status: 'active', pageSize: 12 }]) {
    assert.deepEqual(structuredClone(inventoryState(saved, 120, 'releases')), defaults)
  }
  for (const page of [0, -1, 2.5, NaN, Infinity, '2']) {
    assert.equal(inventoryState({ page }, 120, 'apps').page, 1)
  }
  assert.deepEqual(structuredClone(inventoryState(undefined, 0, 'apps')), { ...defaults, pageSize: 12 })
})

test('detail back links name only the three supported inventory sources', () => {
  assert.equal(inventoryLabel('apps'), '我的应用')
  assert.equal(inventoryLabel('domains'), '域名管理')
  assert.equal(inventoryLabel('releases'), '发布记录')
  for (const source of [undefined, null, 'new', 'registry', 'unknown', {}, 'constructor']) {
    assert.equal(inventoryLabel(source), undefined)
  }
})
