const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const hookRunner = require('./hookRunner.cjs')

const project = { id: 7, name: 'project', cluster_wide: false }
const full = { id: 8, name: 'full', cluster_wide: true }
const clusterPages = ['storage/PersistentVolumes', 'storage/StorageClasses']
const projectPages = ['storage/PersistentVolumeClaims', 'workload/Ingresses', 'workload/NetworkPolicies']

async function mount(file, { write = false, ns = 'team', services, targets = [project, full], view = true, crds, read, dataAccess = write } = {}) {
  const runner = hookRunner()
  const calls = []
  const scope = {
    selectedCluster: 7, selectedNamespace: ns, namespaces: ['team', 'other'], clusters: targets,
    label: 'project', setSelectedCluster() {}, setSelectedNamespace() {},
  }
  const auth = { useAuthStore: select => select({
    user: { id: 11 }, hasPermission: (_, action = 'view') => action === 'view' ? view : action === 'view_data' ? dataAccess : write,
  }) }
  const get = async (url, options) => {
    calls.push({ method: 'get', url, options })
    if (url.endsWith('/crds')) {
      return crds ? crds() : { data: [{ name: 'widgets', kind: 'Widget', group: 'sample.test', version: 'v1', namespaced: true }] }
    }
    if (url.endsWith('/widgets')) {
      return { data: { items: ['team', 'other'].map(namespace => ({ metadata: { name: 'web', namespace } })) } }
    }
    if (url.endsWith('/services')) {
      const space = options.params.ns
      return services ? services(space) : { data: [{ name: 'web', namespace: space }] }
    }
    if (url.endsWith('/usage')) return { data: { uid: 'original', complete: true, references: [] } }
    if (read) return read(url)
    return { data: [{ namespace: 'team', name: 'sample', uid: 'original', access_modes: 'ReadWriteOnce' }] }
  }
  const request = { get }
  for (const method of ['post', 'put', 'del']) {
    request[method] = async (url, body, options) => calls.push({ method, url, body, options })
  }
  const service = loadSource('api/workload.ts', { './request': request })
  const appScope = { allClusters: async () => targets, clusterName: c => c.name }
  let fields = {}, elements, confirmation, destroyed = false
  const form = {
    resetFields() { fields = {} },
    setFieldValue(key, value) { fields[key] = value },
    setFieldsValue(values) { Object.assign(fields, values) },
    getFieldValue(key) { return fields[key] },
  }
  const Form = { useForm: () => [form], Item: 'Item', List: 'List' }
  const Modal = { confirm(props) { confirmation = props; return { destroy() { destroyed = true } } } }
  const jsx = (type, props) => ({ type, props })
  const shared = {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: {
      Form, Modal, Alert: 'Alert', Button: 'Button', Table: 'Table', Tooltip: 'Tooltip', Select: 'Select',
      Statistic: 'Statistic', Collapse: 'Collapse', Input: { TextArea: 'TextArea' },
      Typography: {}, message: { success() {}, warning() {}, info() {}, error() {} },
    },
  }
  const list = loadSource('pages/workload/useScopedWorkloadList.ts', {
    react: runner.react, '../../stores/auth': auth, '../../hooks/useWorkloadScope': { useWorkloadScope: () => scope },
  })
  const { default: Page } = loadSource('pages/' + file + '.tsx', {
    ...shared, '@ant-design/icons': {}, '../../stores/auth': auth,
    '../../api/request': request, '../../api/workload': service,
    '../../api/resources': loadSource('api/resources.ts', { './request': request }),
    '../../api/storage': loadSource('api/storage.ts', { './request': request }),
    '../apps/scope': appScope,
    './crdGroups': loadSource('pages/workload/crdGroups.ts'),
    './useScopedWorkloadList': list, '../workload/useScopedWorkloadList': list,
    '../../hooks/useMonitoring': loadSource('hooks/useMonitoring.tsx', {
      ...shared, '../api/workload': service, '../pages/apps/scope': appScope, '../stores/auth': auth,
    }),
  }, { AbortController, TextDecoder, atob })
  const visit = node => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node?.props || (node.type === Modal && !node.props.open)) return
    elements.push(node)
    visit(node.props.children)
    if (node.type === Modal) visit(node.props.footer)
    if (node.type === 'Collapse') node.props.items.forEach(item => visit(item.children))
    if (node.type === 'List') visit(node.props.children((fields.paths || []).map((_, name) => ({ key: name, name })), {}))
  }
  const all = type => elements.filter(node => node.type === type).map(node => node.props)
  const button = name => all('Button').find(props => props.children === name)
  const render = () => {
    elements = []
    visit(runner.render(Page))
    for (const table of all('Table')) {
      const action = table.columns.find(column => column.key === 'action' && !column.hidden)
      if (table.dataSource.length && action) visit(action.render(null, table.dataSource[0]))
    }
  }
  const flush = async () => {
    for (let i = 0; i < 3; i++) { render(); await new Promise(resolve => setImmediate(resolve)) }
  }
  await flush()
  return {
    all, button, scope, render, flush, calls, get fields() { return fields },
    get form() { return all(Form)[0] }, get modal() { return all(Modal)[0] },
    get confirmation() { return confirmation }, get destroyed() { return destroyed },
    action: title => all('Tooltip').find(item => item.title === title)?.children.props.onClick,
    field: key => all('Item').find(item => String(item.name) === key).children.props,
    switchCluster(id) { all('Select').find(p => p['aria-label'] === '选择集群').onChange(id); render() },
  }
}

test('metadata-only Secret details neither fetch values nor expose ungranted actions', async () => {
  const h = await mount('workload/Secrets')
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].options.params.ns, 'team')
  assert.ok(!h.button('创建') && !h.action('编辑') && !h.action('删除'))
  h.action('查看详情')()
  h.render()
  assert.ok(h.modal)
  assert.equal(h.calls.length, 1)
  assert.equal(h.button('显示值'), undefined)
  h.scope.selectedNamespace = 'other'
  await h.flush()
  assert.equal(h.modal, undefined)
  const writer = await mount('workload/Secrets', { write: true, dataAccess: false })
  assert.ok(writer.button('创建'))
  assert.equal(writer.action('编辑'), undefined)
  const hidden = await mount('workload/Secrets', { view: false })
  assert.equal(hidden.calls.length, 0)
})

test('Secret creation keeps target and literal text, rejecting malformed or duplicate lines', async () => {
  const h = await mount('workload/Secrets', { write: true })
  h.button('创建').onClick()
  h.render()
  assert.equal(h.fields.namespace, 'team')
  assert.equal(h.field('namespace').disabled, true)
  const submit = data => h.form.onFinish({ name: 'example', namespace: 'team', data })
  await submit('mode=blue\nmode=red')
  await submit('bad row')
  assert.ok(h.calls.every(c => c.method === 'get'))
  await submit('mode= 示例=a  ')
  const post = h.calls.find(c => c.method === 'post')
  assert.equal(post.options.params.ns, 'team')
  assert.equal(post.body.namespace, 'team')
  assert.equal(post.body.data.mode, ' 示例=a  ')
})

test('the single-line editor preserves UTF-8 and refuses lossy multiline edits', async () => {
  const row = { name: 'sample', namespace: 'team', keys: ['mode'] }
  for (const text of [' 示例=a ', 'first\nsecond']) {
    const h = await mount('workload/Secrets', {
      write: true,
      read: url => ({ data: url.endsWith('/secrets')
        ? [row]
        : { ...row, revealed: true, data: { mode: Buffer.from(text).toString('base64') } },
      }),
    })
    await h.action('编辑')()
    h.render()
    if (text.includes('\n')) assert.equal(h.modal, undefined)
    else assert.equal(h.fields.data, 'mode=' + text)
    assert.ok(h.calls.every(c => c.method === 'get'))
  }
})

test('the CRD page distinguishes project scope from a successful inventory and respects read-only actions', async () => {
  const h = await mount('workload/CRDs')
  assert.match(h.all('Alert')[0].message, /集群级/)
  assert.equal(h.calls.length, 0)
  assert.equal(h.all('Statistic').length, 0)
  h.switchCluster(8)
  await h.flush()
  assert.equal(h.calls[0].url, '/clusters/8/workloads/crds')
  assert.equal(h.all('Statistic')[0].value, 1)
  h.button('查看资源').onClick()
  await h.flush()
  assert.ok(h.button('详情') && !h.button('编辑') && !h.button('删除') && !h.button('创建资源'))
  const resources = h.all('Table')[1]
  assert.deepEqual(Array.from(resources.dataSource, resources.rowKey), ['team/web', 'other/web'])
  h.switchCluster(7)
  assert.ok(!h.modal && !h.all('Table').length)
  assert.equal(h.calls.length, 2)
})

test('CRD failures do not look like a zero count, and authorized users retain resource maintenance', async () => {
  let attempt = 0
  const h = await mount('workload/CRDs', { targets: [full], write: true, crds() {
    if (!attempt++) throw new Error('temporary')
    return { data: [{ name: 'widgets', group: 'sample.test', version: 'v1', kind: 'Widget' }] }
  } })
  assert.equal(h.all('Statistic').length, 0)
  assert.equal(h.all('Alert')[0].type, 'warning')
  h.all('Alert')[0].action.props.onClick()
  await h.flush()
  h.button('查看资源').onClick()
  await h.flush()
  assert.ok(h.button('详情') && h.button('编辑') && h.button('删除') && h.button('创建资源'))
  assert.ok(h.calls.every(c => c.method === 'get'))
})

test('PV and StorageClass skip project-only targets and expose read-only lists on full clusters', async () => {
  for (const file of clusterPages) {
    const h = await mount(file)
    assert.match(h.all('Alert')[0].message, /集群级/)
    assert.equal(h.calls.length, 0)
    assert.equal(h.all('Table').length, 0)
    h.switchCluster(8)
    await h.flush()
    assert.equal(h.calls.length, 1)
    assert.match(h.calls[0].url, /^\/clusters\/8\/workloads\//)
    assert.equal(h.all('Table')[0].dataSource.length, 1)
    assert.ok(!h.button('创建') && !h.action('编辑') && !h.action('删除'))
  }
})

test('authorized storage actions remain available and old dialogs close on cluster change', async () => {
  for (const file of clusterPages) {
    const h = await mount(file, { write: true, targets: [full, project] })
    assert.ok(h.button('创建') && h.action('编辑'))
    h.action('删除')()
    const pending = h.confirmation
    h.switchCluster(7)
    await pending.onOk()
    assert.ok(h.destroyed)
    assert.ok(!h.button('创建') && !h.action('删除'))
    assert.ok(h.calls.every(c => c.method === 'get'))
  }
})

test('read-only project users retain PVC usage and see no write controls on storage or network lists', async () => {
  for (const file of projectPages) {
    const h = await mount(file)
    assert.equal(h.calls[0].options.params.ns, 'team')
    assert.ok(!h.button('创建') && !h.action('编辑') && !h.action('删除'))
    assert.equal(h.all('Table')[0].columns.some(c => c.key === 'action' && !c.hidden), file.includes('Claims'))
    if (file.includes('Claims')) {
      await h.button('查看使用关系').onClick()
      h.render()
      assert.equal(h.modal.title, '数据卷使用关系')
      assert.ok(h.calls.at(-1).url.endsWith('/pvcs/team/sample/usage'))
    }
    const hidden = await mount(file, { view: false })
    assert.equal(hidden.calls.length, 0)
    assert.equal(hidden.all('Table').length, 0)
  }
})

test('PVC, Ingress and NetworkPolicy distinguish failed reads from empty lists and allow retry', async () => {
  for (const file of projectPages) {
    let attempts = 0
    const h = await mount(file, { read() {
      if (++attempts === 1) throw new Error('temporary')
      return { data: [] }
    } })
    assert.match(h.all('Table')[0].locale.emptyText, /读取失败.*刷新/, file)
    assert.equal(h.button('刷新').disabled, false, file)
    await h.button('刷新').onClick()
    h.render()
    assert.equal(attempts, 2, file)
    assert.equal(h.all('Table')[0].locale?.emptyText, undefined, file)
    assert.equal(h.all('Table')[0].dataSource.length, 0, file)
    assert.ok(h.calls.every(c => c.method === 'get' && c.options.params.ns === 'team'), file)
  }
})

test('PVC, Ingress and NetworkPolicy creates use the same selected namespace in URL and body', async () => {
  for (const file of projectPages) {
    const h = await mount(file, { write: true })
    h.button('创建').onClick()
    await h.flush()
    assert.equal(h.fields.namespace, 'team')
    assert.equal(h.field('namespace').disabled, true)
    const data = { ...h.fields, name: 'example' }
    if (file.endsWith('Ingresses')) {
      assert.equal(data.paths[0].path, '/')
      data.host = 'web.example.invalid'
      data.paths[0].service = 'web'
    } else if (file.endsWith('NetworkPolicies')) {
      data.app_label = 'web'
      data.policy_types = ['Ingress']
    }
    await h.form.onFinish({ ...data, namespace: 'other' })
    assert.ok(!h.calls.some(c => c.method === 'post'))
    await h.form.onFinish(data)
    const sent = h.calls.find(c => c.method === 'post')
    const ns = sent.options?.params.ns || new URL(sent.url, 'https://example.invalid').searchParams.get('ns')
    assert.equal(ns, 'team')
    assert.equal(sent.body.namespace, ns)
    if (file.endsWith('NetworkPolicies')) assert.equal(sent.body.pod_selector.app, 'web')
  }
})

test('a new Ingress namespace drops stale routing selections and ignores late Service responses', async () => {
  let finish
  const h = await mount('workload/Ingresses', {
    ns: '', write: true, services: ns => ns === 'team'
      ? new Promise(resolve => { finish = resolve })
      : { data: [{ name: 'new', namespace: ns }, { name: 'outside', namespace: 'team' }] },
  })
  h.button('创建').onClick()
  h.render()
  h.field('namespace').onChange('team')
  h.render()
  h.fields.paths[0].service = 'old'
  h.fields.tls_secret = 'previous-selection'
  h.field('namespace').onChange('other')
  await h.flush()
  finish({ data: [{ name: 'old', namespace: 'team' }] })
  await h.flush()
  assert.equal(h.fields.paths[0].service, undefined)
  assert.equal(h.fields.tls_secret, '')
  assert.deepEqual(Array.from(h.field('0,service').options, item => item.value), ['new'])
  await h.form.onFinish({ namespace: 'other', paths: [{ service: 'old' }] })
  assert.ok(!h.calls.some(c => c.method === 'post'))
})

test('switching namespace invalidates pending storage and network forms', async () => {
  for (const file of projectPages) {
    const h = await mount(file, { write: true })
    h.button('创建').onClick()
    await h.flush()
    const stale = h.form
    h.scope.selectedNamespace = 'other'
    await h.flush()
    assert.equal(h.modal, undefined)
    await stale.onFinish({ namespace: 'team', name: 'old', paths: [{ service: 'web' }] })
    assert.ok(h.calls.every(c => c.method === 'get'))
  }
})
