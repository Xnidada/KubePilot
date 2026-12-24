const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

const full = { id: 7, name: 'lab', cluster_wide: true }
const project = { id: 8, name: 'project', cluster_wide: false }
const pages = [
  ['monitor/Dashboard', 'metrics'], ['monitor/ResourceCost', 'cost'], ['workload/GPUScheduling', 'gpu'],
  ['ops/NodePressure', 'pressure'], ['ops/ResourceGraph', 'graph'], ['ops/IdleResources', 'scan'],
  ['ops/EventTimeline', 'timeline'],
]

// Capture only elements actually returned by each page. Mock all external
// operations, including cluster selection, cost settings and cleanup.
async function mount(file, { targets = [full], permissions, reply = {} } = {}) {
  const runner = hookRunner()
  const calls = []
  const read = (name, data) => async (...args) => {
    calls.push([name, ...args])
    return reply[name] ? reply[name](...args) : data
  }
  const auth = { useAuthStore: select => select({
    user: { id: 3 },
    hasPermission: (resource, action = 'view') => permissions
      ? permissions.includes(resource + ':' + action) : action === 'view',
  }) }
  const jsx = (type, props) => ({ type, props })
  const common = {
    react: { ...runner.react, memo: fn => fn },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: {
      Typography: {}, Form: { useForm: () => [{ setFieldsValue() {} }] }, Select: 'Select', Button: 'Button',
      Alert: 'Alert', Modal: 'Modal', Statistic: 'Statistic', Empty: 'Empty', Table: 'Table', Tag: 'Tag',
    },
  }
  const workload = {
    getNamespaceNames: read('spaces', { data: ['team'] }),
    getEvents: read('events', { data: [{ type: 'Warning', namespace: 'team', object: 'web' }] }),
    getNodes: read('nodes', { data: [{ name: 'node', status: 'Ready' }] }),
    getGPUInfo: read('gpu', []),
  }
  const hooks = loadSource('hooks/useMonitoring.tsx', {
    ...common, '../stores/auth': auth, '../api/workload': workload,
    '../pages/apps/scope': { allClusters: read('clusters', targets) },
  })
  const { default: Page } = loadSource('pages/' + file + '.tsx', {
    ...common, '../../hooks/useMonitoring': hooks, '../../stores/auth': auth, '../../api/workload': workload,
    '../../api/cluster': { getClusterInfo: read('info', { data: { node_count: 1, cpu_capacity: '4' } }) },
    '../../api/metrics': { getDashboardMetrics: read('metrics', { node_count: 1, deployment_count: 2 }) },
    '../../api/request': { get: read('cost', { data: { total_cost: 0, currency: 'USD', namespaces: [], config: {} } }) },
    '../../api/ops': {
      getNodePressure: read('pressure', { data: [{ name: 'worker' }] }),
      getResourceGraph: read('graph', { data: { nodes: [], edges: [] } }),
      getEventTimeline: read('timeline', { data: { events: [], warning_count: 0 } }),
      findIdleResources: read('scan', { data: { resources: [] } }),
      cleanIdleResources: read('clean', { data: { results: [] } }),
    },
    '@ant-design/icons': {},
    'echarts/core': { use() {} }, 'echarts/charts': {}, 'echarts/components': {},
    'echarts/features': {}, 'echarts/renderers': {},
  }, { window: { addEventListener() {}, removeEventListener() {} }, requestAnimationFrame() {}, cancelAnimationFrame() {} })

  let elements
  const visit = element => {
    if (Array.isArray(element)) return element.forEach(visit)
    if (!element?.props) return
    if (typeof element.type === 'function') return visit(element.type(element.props))
    elements.push(element)
    visit(element.props.children)
    visit(element.props.action)
  }
  const render = () => {
    elements = []
    visit(runner.render(Page))
  }
  const flush = async () => {
    for (let i = 0; i < 4; i++) {
      render()
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  await flush()
  const all = type => elements.filter(el => el.type === type).map(el => el.props)
  const button = text => all('Button').find(p => [p.children].flat().join('').includes(text))
  const choose = (name, value) => {
    all('Select').find(p => p['aria-label'] === name).onChange(value)
    render()
  }
  return { all, button, choose, render, flush, calls, unmount: runner.unmount }
}

test('cluster-only views never query a project or show false zeros, empty results or actions', async () => {
  for (const [file] of pages) {
    const h = await mount(file, { targets: [project] })
    assert.deepEqual(h.calls.map(call => call[0]), ['clusters'], file)
    assert.match(h.all('Alert')[0].message, /集群级/, file)
    for (const type of ['Statistic', 'Empty', 'Table', 'Button']) assert.equal(h.all(type).length, 0, file)
    h.unmount()
  }
})

test('the event overview requests only the allowed namespace and preserves its warnings', async () => {
  const h = await mount('monitor/Overview', { targets: [project] })
  assert.deepEqual(h.calls.slice(1), [['spaces', 8], ['events', 8, 'team']])
  assert.deepEqual(h.all('Statistic').map(p => [p.title, p.value]), [['警告事件', 1]])
  assert.equal(h.all('Table')[0].dataSource[0].namespace, 'team')
  const allowed = await mount('monitor/Overview', { permissions: ['events:view', 'nodes:view'] })
  assert.deepEqual(allowed.calls.map(call => call[0]), ['clusters', 'nodes', 'events'])
  assert.ok(allowed.all('Statistic').some(p => p.title === '健康节点' && p.value === 1))
})

test('whole-cluster read access loads each page without enabling cleanup or cost changes', async () => {
  for (const [file, endpoint] of pages) {
    const h = await mount(file)
    assert.equal(h.calls.filter(call => call[0] === endpoint).length, 1, file)
    if (file === 'ops/IdleResources') {
      assert.deepEqual(h.all('Alert').map(p => p.type), ['info'])
      assert.match(h.all('Alert')[0].message, /扫描结果仅供排查/)
      assert.match(h.all('Empty')[0].description, /本次扫描未发现候选资源/)
    } else assert.equal(h.all('Alert').length, 0, file)
    assert.equal(h.button('清理选中'), undefined)
    assert.equal(h.button('成本配置'), undefined)
    h.unmount()
  }
  const cost = await mount('monitor/ResourceCost', { permissions: ['cost:view', 'cost:edit'] })
  assert.ok(cost.button('成本配置'))
  assert.equal(cost.all('Statistic')[0].value, 0)
})

test('failed reads show a retry instead of an empty or healthy state', async () => {
  for (const [file, endpoint] of pages) {
    const h = await mount(file, { reply: { [endpoint]: async () => { throw new Error('offline') } } })
    assert.equal(h.all('Alert')[0].type, 'warning', file)
    assert.ok(h.button('重试'), file)
    assert.equal(h.all('Empty').length, 0, file)
    assert.equal(h.all('Statistic').length, 0, file)
    assert.equal(h.all('Table').length, 0, file)
  }
})

test('a target change immediately hides old results and discards a late refresh', async () => {
  let complete
  let reads = 0
  const h = await mount('ops/NodePressure', {
    targets: [full, project, { ...full, id: 9 }],
    reply: { pressure: id => ++reads === 2
      ? new Promise(resolve => { complete = resolve }) : { data: [{ name: 'node-' + id }] } },
  })
  assert.equal(h.all('Table')[0].dataSource[0].name, 'node-7')
  h.button('刷新').onClick()
  h.render()
  assert.equal(h.all('Table').length, 0)
  h.choose('选择集群', 8)
  assert.match(h.all('Alert')[0].message, /集群级/)
  h.choose('选择集群', 9)
  await h.flush()
  complete({ data: [{ name: 'old-node' }] })
  await h.flush()
  assert.equal(h.all('Table')[0].dataSource[0].name, 'node-9')
  assert.deepEqual(h.calls.slice(1), [['pressure', 7], ['pressure', 7], ['pressure', 9]])
})

test('timeline filters reset on cluster change without refetching spaces for every time range', async () => {
  const h = await mount('ops/EventTimeline', { targets: [full, { ...full, id: 9 }] })
  h.choose('筛选命名空间', 'team')
  await h.flush()
  h.choose('事件时间范围', 6)
  await h.flush()
  h.choose('选择集群', 9)
  await h.flush()
  assert.deepEqual(h.calls.filter(c => c[0] === 'spaces'), [['spaces', 7], ['spaces', 9]])
  assert.deepEqual(h.calls.filter(c => c[0] === 'timeline').slice(-2), [
    ['timeline', 7, 'team', 6], ['timeline', 9, undefined, 6],
  ])
})

test('a ten-replica deployment with ten ready Pods is healthy in the resource graph', async () => {
  const h = await mount('ops/ResourceGraph', {
    reply: { graph: () => ({ data: { nodes: [{ id: 'api', name: 'api', kind: 'Deployment', status: '10/10' }], edges: [] } }) },
  })
  assert.equal(h.all('Tag').find(p => p.children === '10/10').color, 'success')
})

test('GPU capacity reports the node allocation ceiling without implying live Pod usage', async () => {
  const h = await mount('workload/GPUScheduling', {
    reply: { gpu: () => [{ node: 'worker', total: 8, free: 6, allocated: 2 }] },
  })
  assert.deepEqual(h.all('Statistic').map(p => [p.title, p.value]), [
    ['GPU 总数', 8], ['可分配上限', 6], ['不可分配', 2],
  ])
  const table = h.all('Table')[0]
  assert.equal(table.columns.find(c => c.key === 'ratio').render(null, table.dataSource[0]).props.percent, 75)
})

test('cleanup requires a current selection and reports only explicitly confirmed items', async () => {
  const resources = ['A', 'B'].map(name => ({ kind: 'Job', namespace: 'team', name }))
  const scan = () => ({ data: { resources } })
  const viewer = await mount('ops/IdleResources', { reply: { scan } })
  assert.equal(viewer.all('Table')[0].rowSelection, undefined)
  const h = await mount('ops/IdleResources', {
    permissions: ['operations:view', 'operations:execute'],
    reply: { scan, clean: () => ({ data: { results: [
      { kind: 'Job', ns: 'team', name: 'A', status: 'deleted' },
      { kind: 'Job', ns: 'team', name: 'B', status: 'failed' },
    ] } }) },
  })
  const open = () => {
    const table = h.all('Table')[0]
    table.rowSelection.onChange(table.dataSource.map(table.rowKey))
    h.render()
    h.button('清理选中').onClick()
    h.render()
    return h.all('Modal')[0]
  }
  const stale = open()
  h.button('扫描').onClick()
  await h.flush()
  await stale.onOk()
  assert.ok(!h.calls.some(c => c[0] === 'clean'))
  const current = open()
  await current.onOk()
  await h.flush()
  assert.equal(h.calls.filter(c => c[0] === 'clean').length, 1)
  const warning = h.all('Alert').find(p => p.type === 'warning')
  assert.match(warning.message, /1 项.*未确认 1 项/)
  assert.match(warning.description, /Job\/team\/B/)
})
