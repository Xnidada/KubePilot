const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

function table(rows) {
  const runner = hookRunner()
  const { useBatchSelection } = loadSource('pages/workload/useBatchSelection.ts', { react: runner.react })
  const props = { rows, cluster: 7, namespace: '', loading: false }
  const render = (change = {}) => {
    Object.assign(props, change)
    return runner.render(() => useBatchSelection(props.rows, props.cluster, props.namespace, props.loading))
  }
  return { render, unmount: runner.unmount }
}

const pods = Array.from({ length: 12 }, (_, i) => ({ namespace: 'team', name: 'api-' + (i + 1) }))
const deployments = pods.map(row => ({ ...row, uid: 'old-' + row.name }))

test('filtering out a selected Pod removes it permanently, even after clearing search', () => {
  const { render } = table(pods)
  render().setSelectedRowKeys(['team/api-1', 'team/api-2'])
  const confirmation = render()
  assert.equal(confirmation.isSelectionCurrent(), true)
  confirmation.setSearchText('api-2')
  const filtered = render()
  assert.deepEqual(Array.from(filtered.dataSource, row => row.name), ['api-2'])
  assert.deepEqual([...filtered.selectedRowKeys], ['team/api-2'])
  assert.equal(confirmation.isSelectionCurrent(), false)
  filtered.setSearchText('')
  assert.deepEqual([...render().selectedRowKeys], ['team/api-2'])
})

test('page changes prevent accidental cross-page actions on Deployments', () => {
  const { render } = table(deployments)
  const first = render()
  assert.equal(first.pagination.pageSize, 10)
  assert.equal(first.dataSource.length, 12)
  first.setSelectedRowKeys(['team/api-1'])
  const confirmation = render()
  confirmation.pagination.onChange(2, 10)
  assert.equal(render().pagination.current, 2)
  assert.equal(confirmation.isSelectionCurrent(), false)
  assert.deepEqual([...render().selectedRowKeys], [])
  render().setSelectedRowKeys(['team/api-11'])
  assert.deepEqual([...render().selectedRowKeys], ['team/api-11'])
  render().pagination.onChange(1, 10)
  assert.deepEqual([...render().selectedRowKeys], [])
})

test('changing cluster or namespace clears a selection even when row names coincide', () => {
  const { render } = table([{ name: 'web', namespace: 'qa' }, { name: 'web', namespace: 'prod' }])
  for (const change of [{ namespace: 'qa' }, { cluster: 8 }]) {
    render().setSelectedRowKeys(['qa/web'])
    const confirmation = render()
    assert.deepEqual([...confirmation.selectedRowKeys], ['qa/web'])
    assert.deepEqual([...render(change).selectedRowKeys], [])
    assert.equal(confirmation.isSelectionCurrent(), false)
  }
})

test('refresh drops deleted and recreated Deployments without reselecting their replacements', () => {
  const { render } = table(deployments)
  render().setSelectedRowKeys(['team/api-1', 'team/api-2', 'team/api-3'])
  const confirmation = render()
  const rows = [{ ...deployments[1], uid: 'new-api-2' }, ...deployments.slice(2)]
  assert.deepEqual([...render({ rows }).selectedRowKeys], ['team/api-3'])
  assert.equal(confirmation.isSelectionCurrent(), false)
  assert.deepEqual([...render({ rows: deployments }).selectedRowKeys], ['team/api-3'])
})

test('a selected Pod carries its UID and a same-name replacement requires a new selection', () => {
  const selected = { name: 'postgres-0', namespace: 'team', uid: 'pod-1' }
  const { render } = table([selected])
  render().setSelectedRowKeys(['team/postgres-0'])
  const confirmation = render()
  assert.deepEqual([...confirmation.selectedRows], [selected])
  const next = render({ rows: [{ ...selected, uid: 'pod-2' }] })
  assert.equal(confirmation.isSelectionCurrent(), false)
  assert.deepEqual([...next.selectedRows], [])
  next.setSelectedRowKeys(['team/postgres-0'])
  assert.equal(render().selectedRows[0].uid, 'pod-2')
})

test('an old confirmation stays invalid after reselection, a refresh or unmount', () => {
  const { render, unmount } = table(pods)
  render().setSelectedRowKeys(['team/api-1'])
  const initial = render()
  initial.setSelectedRowKeys(['team/api-2'])
  render().setSelectedRowKeys(['team/api-1'])
  const refreshed = render()
  assert.equal(initial.isSelectionCurrent(), false)
  assert.equal(refreshed.isSelectionCurrent(), true)
  render({ loading: true })
  assert.equal(refreshed.isSelectionCurrent(), false)
  render({ loading: false, rows: [...pods] }).setSelectedRowKeys(['team/api-1'])
  const latest = render()
  assert.equal(refreshed.isSelectionCurrent(), false)
  assert.equal(latest.isSelectionCurrent(), true)
  unmount()
  assert.equal(latest.isSelectionCurrent(), false)
})
