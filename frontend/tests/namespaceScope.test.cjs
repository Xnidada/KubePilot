const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

async function renderPage(file, wide, admin = false) {
  const runner = hookRunner()
  const cluster = { id: 17, name: 'lab', cluster_wide: wide }
  const buttons = [], tips = [], calls = [], navigation = []
  let table
  const jsx = (type, props) => {
    if (type === 'Table') table = props
    if (type === 'Tooltip') tips.push(props.title)
    if (type === 'Button' && typeof props.children === 'string') buttons.push(props.children)
    return { type, props }
  }
  const { default: Page } = loadSource('pages/' + file + '.tsx', {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': { useNavigate: () => path => navigation.push(path), useParams: () => ({ id: '17' }) },
    antd: {
      Table: 'Table', Tooltip: 'Tooltip', Button: 'Button', Typography: {}, Descriptions: {}, Input: {},
      Form: { useForm: () => [{}] },
    },
    '@ant-design/icons': {},
    '../../stores/auth': { useAuthStore: select => select({ hasPermission: (_, action = 'view') => admin || action === 'view' }) },
    '../../api/cluster': {
      getClusterList: async () => ({ data: [cluster], total: 1 }),
      getClusterDetail: async () => ({ data: cluster }),
      getClusterInfo: async () => ({ data: { nodes: [] } }),
    },
    '../../api/workload': {
      getNamespaceNames: async id => { calls.push(['names', id]); return { data: ['team'] } },
      getNamespaces: async id => { calls.push(['all', id]); return { data: [{ name: 'team', status: 'Active' }] } },
    },
    '../../api/resources': {},
    '../../components/StatusTag': {},
    '../../components/NodeShell': {},
    '../../hooks/usePolling': { usePolling() {}, hasTerminatingResource: () => false },
  })
  for (let i = 0; i < 3; i++) {
    buttons.length = 0
    runner.render(Page)
    await new Promise(resolve => setImmediate(resolve))
  }
  const column = key => table.columns.find(item => item.key === key && !item.hidden)
  const row = table.dataSource[0]
  const action = column('action')?.render(null, row || { name: 'node' })
  return { calls, buttons, tips, column, row, action, navigation }
}

test('namespace-scoped users request names only and do not get cluster actions', async () => {
  const scoped = await renderPage('workload/Namespaces', false)
  assert.deepEqual(scoped.calls, [['names', 17]])
  assert.equal(scoped.row.name, 'team')
  for (const key of ['action', 'age', 'status']) assert.equal(scoped.column(key), undefined)
  assert.ok(!scoped.buttons.includes('创建命名空间'))
  for (const admin of [false, true]) {
    const full = await renderPage('workload/Namespaces', true, admin)
    assert.deepEqual(full.calls, [['all', 17]])
    assert.equal(full.row.status, 'Active')
    assert.deepEqual(full.tips, admin ? ['查看详情', '删除'] : ['查看详情'])
    assert.equal(full.buttons.includes('创建命名空间'), admin)
  }
})

test('a project-only cluster links to its apps while a full read-only cluster links to details', async () => {
  const scoped = await renderPage('cluster/List', false)
  assert.equal(scoped.column('name').render(null, scoped.row).props.onClick, undefined)
  assert.deepEqual(scoped.tips, [])
  assert.equal(scoped.action.props.children, '查看应用')
  scoped.action.props.onClick()
  assert.deepEqual(scoped.navigation, ['/apps?cluster=17&ns='])
  const full = await renderPage('cluster/List', true)
  assert.deepEqual(full.tips, ['查看详情', '健康检查'])
  assert.ok(!full.buttons.includes('添加集群'))
  full.column('name').render(null, full.row).props.onClick()
  assert.deepEqual(full.navigation, ['/clusters/17'])
  const admin = await renderPage('cluster/List', true, true)
  assert.ok(admin.buttons.includes('添加集群') && admin.tips.includes('编辑') && admin.tips.includes('删除'))
})

test('the node terminal column is absent for cluster viewers', async () => {
  assert.equal((await renderPage('cluster/Detail', true)).column('action'), undefined)
  assert.ok((await renderPage('cluster/Detail', true, true)).column('action'))
})
