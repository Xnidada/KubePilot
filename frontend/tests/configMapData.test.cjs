const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

const fields = loadSource('pages/workload/configMapData.ts')
const { configMapEntries, configMapData } = fields
const original = {
  'app.ini': '  mode=dev  \n\npath=a=b\n',
  'blank.txt': '',
  'indented.yaml': 'app:\r\n  enabled: true\r\n',
  'spaced': '  keep both sides  ',
  ['__proto__']: 'ordinary key',
}

test('editing one ConfigMap key round-trips other values, empty strings and line endings', () => {
  const rows = configMapEntries(original)
  assert.deepEqual(structuredClone(configMapData('', rows)), original)
  rows.find(row => row.key === 'spaced').value = ' x= y ==\n\n'
  assert.deepEqual(structuredClone(configMapData('', rows)), { ...original, spaced: ' x= y ==\n\n' })
  assert.deepEqual(structuredClone(configMapData('a=   b=c \r\nempty=\r\n', [{ key: 'file', value: '\n\n' }])), {
    a: '   b=c ', empty: '', file: '\n\n',
  })
})

test('quick input never loses a malformed line or overwrites duplicate text or binary keys', () => {
  for (const text of ['a=ok\nmissing equals', 'a=ok\n\nb=x', '=missing-key', 'bad key=v', '..reserved=x']) {
    assert.throws(() => configMapData(text), /第 \d+ 行/)
  }
  assert.throws(() => configMapData('key=old\n key =new'), /重复/)
  assert.throws(() => configMapData('key=old', [{ key: 'key', value: 'new' }]), /重复/)
  assert.throws(() => configMapData('', [{ key: 'a', value: '' }, { key: 'a', value: '' }]), /重复/)
  assert.throws(() => configMapData('', [{ key: 'file', value: 'x' }], { file: 'AQ==' }), /二进制/)
  assert.throws(() => configMapData('', [{ key: 'x', value: undefined }]), /缺少配置值/)
})

const current = { name: 'settings', namespace: 'team', uid: 'cm-7', resourceVersion: '12345678901234567890' }
const detail = { metadata: current, data: original, binaryData: { binary: 'AQ==' } }
const settle = () => new Promise(resolve => setImmediate(resolve))

function page({ role = 'operator', ns = 'team', cluster = 7, read, update } = {}) {
  const runner = hookRunner()
  const scope = {
    selectedCluster: cluster, selectedNamespace: ns, label: 'lab',
    clusters: [{ id: cluster, name: 'lab' }], namespaces: ['team', 'other'],
  }
  const messages = [], calls = []
  const Form = { useForm: () => [{}], Item: 'Item', List: 'List' }
  let table, modal, form, list, tips, buttons, confirm, values
  const jsx = (type, props, key) => {
    if (type === 'Table') table = props
    if (type === 'Modal') modal = props
    if (type === Form) form = props
    if (type === Form.List) list = props
    if (type === 'Button' && typeof props.children === 'string') buttons.set(props.children, props)
    if (type === 'Tooltip') tips.set(props.title, props.children.props.onClick)
    if (type === 'Popconfirm') confirm = props.onConfirm
    if (type === 'TextArea') values.push(props)
    return { type, props, key }
  }
  const request = {
    async get(url, options) {
      calls.push(['get', url, options])
      return read ? read(url, options) : { data: url.endsWith('/configmaps') ? [current] : detail }
    },
    async put(...args) { calls.push(['put', ...args]); if (update) await update() },
    async post(...args) { calls.push(['post', ...args]) },
    async del(...args) { calls.push(['del', ...args]) },
  }
  const { default: Component } = loadSource('pages/workload/ConfigMaps.tsx', {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: {
      Form, Table: 'Table', Modal: 'Modal', Tooltip: 'Tooltip', Button: 'Button', Popconfirm: 'Popconfirm',
      Input: { TextArea: 'TextArea' }, Typography: {}, Space: {},
      message: { success: text => messages.push(text), error: text => messages.push(text) },
    },
    '@ant-design/icons': {},
    '../../api/resources': loadSource('api/resources.ts', { './request': request }),
    '../../hooks/useWorkloadScope': { useWorkloadScope: () => scope },
    '../../stores/auth': { useAuthStore: select => select({
      hasPermission: (resource, action) => resource === 'configmaps' &&
        (action === 'view' || role === 'operator' || role === 'admin'),
    }) },
    '../apps/scope': { clusterName: c => c.name },
    './configMapData': fields,
  })

  function render() {
    const child = Component()
    runner.render(() => {
      modal = form = list = confirm = undefined
      tips = new Map()
      buttons = new Map()
      values = []
      return child.type(child.props)
    })
    const row = table.columns.find(col => col.key === 'action')
    const actions = item => { row.render(null, item); return tips }
    if (table.dataSource.length) actions(table.dataSource[0])
    if (list) list.children(form.initialValues.entries.map((_, name) => ({ name, key: name })), {})
    return { key: child.key, table, buttons, tips, modal, form, values, confirm, actions }
  }
  render()
  return { render, messages, calls, unmount: runner.unmount }
}

test('developer and viewer can inspect the Kubernetes metadata but have no ConfigMap writes', async () => {
  for (const role of ['user', 'viewer']) {
    const p = page({ role })
    await settle()
    const opened = p.render()
    assert.deepEqual([...opened.tips.keys()], ['查看详情'])
    assert.equal(opened.buttons.has('创建'), false)
    assert.equal(opened.confirm, undefined)
    await opened.tips.get('查看详情')()
    const view = p.render()
    assert.match(view.modal.title, /settings/)
    assert.equal(view.modal.footer, null)
    assert.ok(p.calls.every(([method]) => method === 'get'))
  }
})

test('quick create and multiline fields share the chosen namespace and block invalid submissions', async () => {
  const p = page()
  await settle()
  p.render().buttons.get('创建').onClick()
  const editor = p.render()
  assert.equal(editor.form.initialValues.namespace, 'team')
  const values = { name: 'sample', namespace: 'team', data: 'a= abc==\nempty=', entries: [{ key: 'file', value: ' a\n\nb\n' }] }
  await editor.form.onFinish({ ...values, data: 'bad line' })
  await editor.form.onFinish({ ...values, namespace: 'other' })
  assert.equal(p.calls.some(([method]) => method === 'post'), false)
  await editor.form.onFinish(values)
  assert.deepEqual(structuredClone(p.calls.find(([method]) => method === 'post')), [
    'post', '/clusters/7/workloads/configmaps',
    { name: 'sample', namespace: 'team', data: { a: ' abc==', empty: '', file: ' a\n\nb\n' } },
    { params: { ns: 'team' } },
  ])
})

test('the editor binds separate value fields, uses metadata identity, and leaves binaryData untouched', async () => {
  const p = page()
  await settle()
  await p.render().tips.get('编辑')()
  const editor = p.render()
  assert.match(editor.modal.title, /team \/ settings/)
  assert.equal(editor.values.length, Object.keys(original).length)
  const { entries } = editor.form.initialValues
  await editor.form.onFinish({ entries: entries.concat({ key: 'binary', value: '' }) })
  assert.equal(p.calls.some(([method]) => method === 'put'), false)
  entries.find(row => row.key === 'blank.txt').value = 'first\n\nsecond=42\n'
  await editor.form.onFinish({ entries })
  assert.deepEqual(structuredClone(p.calls.find(([method]) => method === 'put')), [
    'put', '/clusters/7/workloads/configmaps/team/settings', {
      data: { ...original, 'blank.txt': 'first\n\nsecond=42\n' },
      uid: current.uid, resource_version: current.resourceVersion,
    },
  ])
  assert.equal(p.render().modal, undefined)
})

test('only the latest read opens a dialog and a failed save leaves the draft in place', async () => {
  let resolveFirst
  const p = page({
    read(url) {
      if (url.endsWith('/configmaps')) return { data: [current] }
      if (url.endsWith('/slow')) return new Promise(resolve => { resolveFirst = resolve })
      return { data: detail }
    },
    update: async () => { throw new Error('version conflict') },
  })
  await settle()
  const stale = p.render().actions({ ...current, name: 'slow' }).get('编辑')()
  await p.render().tips.get('编辑')()
  resolveFirst({ data: { metadata: { ...current, name: 'slow' } } })
  await stale
  const editor = p.render()
  assert.match(editor.modal.title, /settings/)
  await editor.form.onFinish(editor.form.initialValues)
  assert.match(p.render().modal.title, /settings/)
})

test('changing namespace or cluster discards the old form and stale confirmations cannot write', async () => {
  const p = page()
  await settle()
  const first = p.render()
  await first.tips.get('编辑')()
  const editor = p.render()
  p.unmount()
  const ns = page({ ns: 'other' })
  const cluster = page({ cluster: 8 })
  assert.notEqual(first.key, ns.render().key)
  assert.notEqual(first.key, cluster.render().key)
  assert.equal(ns.render().modal, undefined)
  await editor.form.onFinish(editor.form.initialValues)
  await first.confirm()
  assert.ok(p.calls.every(([method]) => method === 'get'))
  const absent = page({ cluster: 0 })
  assert.equal(absent.calls.length, 0)
  assert.equal(absent.render().buttons.get('创建').disabled, true)
})

test('metadata mismatch and missing version information never open an editor', async () => {
  for (const metadata of [{ ...current, uid: '' }, { ...current, resourceVersion: '' }, { ...current, namespace: 'wrong' }]) {
    const p = page({ read: url => ({ data: url.endsWith('/configmaps') ? [current] : { ...detail, metadata } }) })
    await settle()
    await p.render().tips.get('编辑')()
    assert.equal(p.render().modal, undefined)
    assert.equal(p.messages.length, 1)
  }
})
