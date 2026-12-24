const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

function fixtures(permissions, { wide = false, fail, empty = false } = {}) {
  const calls = []
  const auth = { hasPermission: resource => permissions.includes(resource) }
  const useAuthStore = select => select(auth)
  useAuthStore.getState = () => auth
  const list = async (path, { params }) => {
    calls.push([path, params.page, params.size])
    if (fail === 'list') throw new Error('list unavailable')
    const data = empty ? [] : [{ id: 17, name: 'team', cluster_wide: wide }]
    return { data, total: data.length, ...params }
  }
  const resource = (type, data) => async id => {
    calls.push([type, id])
    if (fail === type) throw new Error('resource unavailable')
    return { data }
  }
  const cluster = loadSource('api/cluster.ts', {
    './request': { get: list },
    '../stores/auth': { useAuthStore },
  })
  const resources = loadSource('pages/dashboard/resources.ts', {
    '../../api/metrics': { getClusterOverview: resource('metrics', { deployment_count: 5, pod_count: 8, cpu_allocated_percent: 34, memory_allocated_percent: 12 }) },
    '../../api/workload': {
      getDeployments: resource('deployments', []),
      getPods: resource('pods', [{ status: 'Running' }, { status: 'NotReady' }]),
    },
  })
  return { calls, cluster, resources, useAuthStore }
}

async function dashboard(permissions, options) {
  const { calls, cluster, resources, useAuthStore } = fixtures(permissions, options)
  const runner = hookRunner()
  const values = {}
  let warning, columns, progress, tableScroll
  const jsx = (type, props) => {
    if (type === 'Statistic') values[props.title] = props.value
    if (type === 'Alert') warning = props.message
    if (type === 'Table') {
      columns = props.columns
      tableScroll = props.scroll
    }
    if (type === 'Progress') progress = true
    return { type, props }
  }
  const { default: Dashboard } = loadSource('pages/dashboard/Index.tsx', {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': { useNavigate: () => () => {} },
    antd: { Typography: {}, Statistic: 'Statistic', Alert: 'Alert', Table: 'Table', Progress: 'Progress' },
    '@ant-design/icons': {},
    '../../api/cluster': cluster,
    '../../stores/auth': { useAuthStore },
    './resources': resources,
    '../../api/modules': { listModules: async () => ({ data: [] }) },
    '../../hooks/useInterval': { useInterval() {} },
    '../../constants/modules': {},
  })
  runner.render(Dashboard)
  await new Promise(resolve => setImmediate(resolve))
  runner.render(Dashboard)
  runner.unmount()
  return { calls, values, warning, columns, progress, tableScroll }
}

test('wide cluster details scroll inside the table without dropping columns at narrow widths', async () => {
  const detailed = await dashboard(['clusters', 'metrics'], { wide: true })
  assert.equal(detailed.tableScroll.x, 'max-content')
  assert.ok(detailed.columns.some(c => c.dataIndex === 'memory_capacity'))
  const limited = await dashboard(['namespaces'], { wide: false })
  assert.equal(limited.tableScroll.x, 'max-content')
  assert.equal(limited.columns.length, 2)
})

test('cluster picker selects the right paginated endpoint and does not retry using different permissions', async () => {
  for (const [permissions, path] of [
    [['clusters', 'namespaces'], '/clusters'],
    [['namespaces'], '/profile/workload-targets'],
  ]) {
    const { cluster, calls } = fixtures(permissions, { fail: 'list' })
    await assert.rejects(cluster.getClusterList(3, 50), /unavailable/)
    assert.deepEqual(calls, [[path, 3, 50]])
  }
  const { calls, cluster } = fixtures([])
  assert.deepEqual(structuredClone(await cluster.getClusterList(2, 20)), { code: 0, data: [], total: 0, page: 2, size: 20 })
  assert.deepEqual(calls, [])
})

test('only cluster-wide metrics access uses the original overview and resource charts', async () => {
  const permissions = ['clusters', 'metrics', 'deployments', 'pods']
  const all = await dashboard(permissions, { wide: true })
  assert.deepEqual(all.calls, [['/clusters', 1, 5], ['metrics', 17]])
  assert.equal(all.values['CPU 分配率'], 34)
  assert.ok(all.progress)
  const scoped = await dashboard(permissions, { wide: false })
  assert.deepEqual(scoped.calls, [['/clusters', 1, 5], ['deployments', 17], ['pods', 17]])
  assert.equal(scoped.values['CPU 分配率'], '—')
  assert.equal(scoped.values.Deployment, 0)
  assert.equal(scoped.values['Pod 总数'], 2)
  assert.ok(!scoped.progress)
})

test('workload-only users see actual counts, while missing permissions leave unavailable values blank', async () => {
  const scoped = await dashboard(['namespaces', 'pods'], { wide: true })
  assert.deepEqual(scoped.calls, [['/profile/workload-targets', 1, 5], ['pods', 17]])
  assert.deepEqual(scoped.values, { 集群总数: 1, Deployment: '—', 'Pod 总数': 2, 'CPU 分配率': '—' })
  assert.equal(scoped.columns.length, 2)
  const { calls, resources } = fixtures(['namespaces'])
  assert.deepEqual(structuredClone(await resources.dashboardResources(17, { pods: true })), { pod_count: 2, pod_running: 1 })
  assert.deepEqual(structuredClone(await resources.dashboardResources(17, {})), {})
  assert.deepEqual(calls, [['pods', 17]])
})

test('failed requests and an empty environment picker do not show invented resource counts', async () => {
  const permissions = ['clusters', 'metrics', 'deployments', 'pods']
  for (const fail of ['list', 'metrics']) {
    const result = await dashboard(permissions, { wide: true, fail })
    assert.deepEqual(result.calls, fail === 'list' ? [['/clusters', 1, 5]] : [['/clusters', 1, 5], ['metrics', 17]])
    assert.ok(result.warning)
    assert.equal(result.values['集群总数'], fail === 'list' ? '—' : 1)
    assert.equal(result.values.Deployment, '—')
    assert.equal(result.values['Pod 总数'], '—')
    assert.equal(result.values['CPU 分配率'], '—')
    assert.ok(!result.progress)
  }
  const result = await dashboard(permissions, { empty: true })
  assert.deepEqual(result.calls, [['/clusters', 1, 5]])
  assert.equal(result.values['集群总数'], 0)
  assert.equal(result.values['Pod 总数'], '—')
})
