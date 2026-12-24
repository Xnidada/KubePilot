const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

const settle = () => new Promise(resolve => setImmediate(resolve))
const target = { clusterId: 4, namespace: 'team', name: 'web' }
const historyData = revision => ({ data: {
  uid: 'web-uid', generation: revision, current_revision: String(revision),
  revisions: [{ revision, images: 'web:v' + revision }, { revision: 1, images: 'web:v1' }],
} })

function history(inspect = async () => {}) {
  const runner = hookRunner()
  const requests = [], timers = []
  let confirm, table, alerts
  const jsx = (type, props) => {
    if (type === 'Table') table = props
    if (type === 'Alert') alerts.push(props.message)
    return { type, props }
  }
  const { History } = loadSource('components/DeploymentHistoryModal.tsx', {
    react: runner.react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: { Table: 'Table', Alert: 'Alert', Modal: { confirm: options => { confirm = options } } },
    '@ant-design/icons': {},
    '../stores/auth': { useAuthStore: select => select({ hasPermission: () => true }) },
    '../pages/apps/scope': { errorText: e => e.message },
    '../api/apps': { inspect },
    '../api/workload': {
      getDeploymentHistory: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
      rollbackDeployment: async () => ({ data: { generation: 3 } }),
    },
  }, { window: { setTimeout: fn => timers.push(fn), clearTimeout() {} } })
  return {
    requests, timers,
    render(props) {
      runner.render(() => { alerts = []; return History({ ...target, ...props }) })
      return { ...table, alerts }
    },
    rollback() {
      const button = table.columns.at(-1).render(null, table.dataSource.at(-1))
      assert.equal(button.props.disabled, false)
      button.props.onClick()
      return confirm.onOk()
    },
  }
}

test('detail refresh and a new revision reload the visible history, unchanged polls and hidden tabs do not', async () => {
  const runner = hookRunner(), view = history()
  const app = { ...target, uid: 'web-uid', generation: 1, revision: '1', containers: [], volumes: [] }
  let tab = 'history', refresh, poll, props
  const jsx = (type, values) => {
    if (type === 'Button' && values.children === '刷新') refresh = values.onClick
    if (type === 'History') props = values
    return { type, props: values }
  }
  const { default: Detail } = loadSource('pages/apps/Detail.tsx', {
    react: runner.react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: { Button: 'Button' }, '@ant-design/icons': {},
    'react-router-dom': {
      useLocation: () => ({}), useNavigate: () => () => {},
      useSearchParams: () => [new URLSearchParams({ tab })],
    },
    '../../stores/auth': { useAuthStore: select => select({ hasPermission: () => false }) },
    '../../api/apps': { inspect: async () => ({ data: { ...app } }) },
    '../../components/DeploymentHistoryModal': { History: 'History' },
    '../../components/LogViewer': {}, './Actions': {}, './Network': {},
    './Shared': { useFeature: () => false }, './logic': { findings: () => [], reachHint: () => '' },
    './scope': { errorText: e => e.message }, './inventory': { inventoryLabel: () => '' },
  }, { AbortController, document: { hidden: false }, window: { setTimeout: fn => { poll = fn; return 1 }, clearTimeout() {} } })
  function render() {
    runner.render(() => {
      const tree = Detail({ t: { cluster: 4, ns: 'team' }, cluster: {}, name: 'web' })
      const panels = tree.props.children.at(-1)
      if (typeof panels.type === 'function') panels.type(panels.props)
    })
    if (props) view.render(props)
    return view.requests.length
  }
  render()
  await settle()
  assert.equal(render(), 1)
  await poll()
  assert.equal(render(), 1)
  refresh()
  assert.equal(render(), 1)
  await settle()
  assert.equal(render(), 2)
  app.revision = '2'
  await poll()
  assert.equal(render(), 3)
  tab = 'overview'
  app.generation++
  await poll()
  assert.equal(render(), 3)
  tab = 'history'
  assert.equal(render(), 4)
  runner.unmount()
})

test('stale replies cannot overwrite a newer current revision or clear an in-flight refresh', async () => {
  const { requests, render } = history()
  const show = refreshKey => render({ refreshKey })
  show('a')
  show('b')
  show('c')
  requests[1].reject(new Error('old error'))
  await settle()
  assert.equal(show('c').loading, true)
  requests[2].resolve(historyData(3))
  await settle()
  requests[0].resolve(historyData(2))
  await settle()
  assert.equal(show('c').dataSource[0].revision, 3)
  assert.ok(!show('c').alerts.includes('old error'))
  show('d')
  requests[3].reject(new Error('retry'))
  await settle()
  assert.equal(show('d').dataSource.length, 0)
  assert.ok(show('d').alerts.includes('retry'))
  show('e')
  requests[4].resolve(historyData(4))
  await settle()
  assert.ok(!show('e').alerts.includes('retry'))
})

test('rollback verification survives tab changes and reloads history once on return', async () => {
  let checks = 0, completed = 0
  const view = history(async () => ({ data: {
    uid: 'web-uid', generation: 3, observed: 3, containers: [{ image: 'web:v1' }],
    status: ++checks === 1 ? 'Updating' : 'Active',
  } }))
  const onSuccess = () => { completed++ }
  view.render({ onSuccess })
  view.requests[0].resolve(historyData(2))
  await settle()
  view.render({ onSuccess })
  await view.rollback()
  view.render({ onSuccess })
  await settle()
  view.render({ onSuccess, active: false, refreshKey: '3' })
  assert.equal(checks, 1)
  await view.timers.shift()()
  view.render({ onSuccess, active: false, refreshKey: '3' })
  assert.equal(completed, 1)
  assert.equal(view.requests.length, 1)
  const page = view.render({ onSuccess, active: true, refreshKey: '3' })
  assert.equal(view.requests.length, 2)
  assert.ok(page.alerts.some(text => text.includes('已核实目标版本')))
})
