const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

const roles = {
  viewer: { deployments: ['view'], pods: ['view'], services: ['view'] },
  user: { deployments: ['view', 'create'], pods: ['view', 'exec'], services: ['view'] },
  operator: {
    deployments: ['view', 'create', 'edit', 'delete'],
    pods: ['view', 'create', 'delete', 'exec'],
    services: ['view', 'create', 'edit', 'delete'],
  },
}

// Inspect rendered controls only. Effects, requests and all action callbacks
// stay inactive, including those of the file viewer and YAML editor.
function controls(name, role) {
  const runner = hookRunner()
  const auth = { useAuthStore: select => select({
    hasPermission: (resource, action = 'view') => role === 'admin' || !!roles[role][resource]?.includes(action),
  }) }
  const buttons = [], tips = [], modals = []
  let table, textarea, upload
  const jsx = (type, props) => {
    if (type === 'Button' && typeof props.children === 'string') buttons.push(props.children)
    if (type === 'Table') table = props
    if (type === 'Tooltip') tips.push(props.title)
    if (type === 'Modal') modals.push(props)
    if (type === 'textarea') textarea = props
    if (type === 'Upload') upload = true
    return { type, props }
  }
  const folder = ['YAMLEditor', 'PodFileManager'].includes(name) ? 'components' : 'pages/workload'
  const { default: Component } = loadSource(`${folder}/${name}.tsx`, {
    react: { ...runner.react, useEffect() {} },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': { useNavigate: () => () => {} },
    antd: {
      Button: 'Button', Table: 'Table', Tooltip: 'Tooltip', Modal: 'Modal', Upload: 'Upload',
      Typography: {}, Form: { useForm: () => [{}] },
    },
    '@ant-design/icons': {},
    '../stores/auth': auth,
    '../../stores/auth': auth,
    '../../api/workload': {},
    '../../components/deploymentLabels': loadSource('components/deploymentLabels.ts'),
    '../api/request': {},
    '../../hooks/useWorkloadScope': { useWorkloadScope: () => ({
      selectedCluster: 7, selectedNamespace: 'qa', namespaces: ['qa'], clusters: [],
    }) },
    '../../hooks/usePolling': { usePolling() {}, hasTerminatingResource() { return false } },
    './useBatchSelection': loadSource('pages/workload/useBatchSelection.ts', { react: runner.react }),
    '../apps/logic': {},
    '../apps/scope': {},
    ...Object.fromEntries(['EditDeploymentModal', 'DeploymentHistoryModal', 'YAMLEditor', 'StatusTag',
      'EditServiceModal', 'LogViewer', 'PodFileManager', 'Terminal'].map(item => ['../../components/' + item, {}])),
  })
  runner.render(() => Component({ visible: true }))
  const action = table?.columns.find(column => column.key === 'action')
  action?.render(null, { name: 'sample', namespace: 'qa', isDir: false })
  return { buttons, tips, modals, textarea, upload: !!upload, batch: !!table?.rowSelection, action: !!action }
}

test('Deployment actions distinguish viewing, creating, editing, scaling and batch operations', () => {
  for (const role of ['viewer', 'user', 'operator', 'admin']) {
    const page = controls('Deployments', role)
    assert.equal(page.buttons.includes('创建'), role !== 'viewer', role)
    assert.equal(page.batch, role === 'admin', role)
    assert.deepEqual(page.tips, {
      viewer: ['历史', 'YAML'], user: ['历史', 'YAML'], operator: ['历史', '编辑', 'YAML', '删除'],
      admin: ['伸缩', '历史', '编辑', 'YAML', '删除'],
    }[role])
  }
})

test('Pod logs and file viewing stay available independently of terminal and deletion controls', () => {
  for (const role of ['viewer', 'user', 'operator', 'admin']) {
    const page = controls('Pods', role)
    const manages = role === 'operator' || role === 'admin'
    assert.equal(page.buttons.includes('创建'), manages)
    assert.equal(page.batch, role === 'admin')
    assert.deepEqual(page.tips, ['日志', '文件管理', ...(role === 'viewer' ? [] : ['终端']), ...(manages ? ['删除'] : [])])
  }
})

test('Service lists hide the actions column for read-only users', () => {
  for (const role of ['viewer', 'user', 'operator', 'admin']) {
    const page = controls('Services', role)
    const manages = role === 'operator' || role === 'admin'
    assert.equal(page.buttons.includes('创建'), manages)
    assert.equal(page.action, manages)
    assert.deepEqual(page.tips, manages ? ['编辑', '删除'] : [])
  }
})

test('read-only YAML and Pod file viewers hide writes without removing read controls', () => {
  for (const role of ['viewer', 'user', 'operator', 'admin']) {
    const yaml = controls('YAMLEditor', role)
    const editYAML = role === 'operator' || role === 'admin'
    assert.equal(yaml.textarea.readOnly, !editYAML)
    assert.equal(yaml.buttons.includes('保存'), editYAML)
    assert.ok(yaml.buttons.includes('复制') && yaml.buttons.includes('刷新'))
    const files = controls('PodFileManager', role)
    assert.equal(files.upload, role === 'admin')
    assert.equal(files.textarea.readOnly, role !== 'admin')
    assert.equal(!!files.modals.at(-1).onOk, role === 'admin')
    assert.deepEqual(files.tips, [role === 'admin' ? '编辑' : '查看', '下载', ...(editYAML ? ['删除'] : [])])
  }
})
