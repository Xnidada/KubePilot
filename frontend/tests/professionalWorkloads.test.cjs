const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')
const forms = loadSource('pages/workload/workloadForms.ts')
const batch = loadSource('pages/workload/jobBatch.ts')
const settle = () => new Promise(resolve => setImmediate(resolve))
const sample = {
  name: 'task', namespace: 'team', uid: 'uid-1', generation: 5,
  suspend: false, schedule: '0 3 * * 1', images: ['image:v1'],
  command: ['run', 'a b'], args: ['hello "team"', '', 'first\nsecond'],
}

async function mount(page, { actions = ['view'], rows = [sample], read, write, scheduler = false } = {}) {
  const runner = hookRunner()
  const scope = {
    clusters: [], namespaces: ['team', 'other'], selectedCluster: 7,
    selectedNamespace: 'team', label: 'lab', setSelectedCluster() {}, setSelectedNamespace() {},
  }
  const calls = [], success = [], warnings = [], errors = []
  let elements, confirmation
  const auth = { useAuthStore: select => select({
    user: { id: 9 },
    hasPermission: (resource, action = 'view') => actions.includes(resource + ':' + action) || actions.includes(action),
  }) }
  const request = {
    async get(url, config) {
      calls.push(['get', url, config])
      if (url.includes('/yaml/')) return { data: { yaml: 'kind: CronJob\n' } }
      return read ? read(url, config) : { data: rows }
    },
  }
  for (const method of ['put', 'post', 'del']) {
    request[method] = async (...args) => {
      calls.push([method, ...args])
      if (write) await write(...args)
      return { code: 0 }
    }
  }
  const list = loadSource('pages/workload/useScopedWorkloadList.ts', {
    react: runner.react, '../../stores/auth': auth, '../../hooks/useWorkloadScope': { useWorkloadScope: () => scope },
  })
  const Form = {
    useForm: () => [runner.react.useMemo(() => ({
      values: {}, resetFields() { this.values = {} }, setFieldsValue(values) { Object.assign(this.values, values) },
    }), [])],
    useWatch: (name, form) => form.values[name],
  }
  const Modal = { confirm(p) { confirmation = p }, warning(p) { warnings.push(p) } }
  const jsx = (type, props) => ({ type, props })
  const { default: Page } = loadSource('pages/workload/' + page + '.tsx', {
    react: runner.react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-router-dom': { useNavigate: () => () => {} },
    antd: {
      Form, Modal, Input: { TextArea: 'TextArea' }, Button: 'Button', Tooltip: 'Tooltip', Popconfirm: 'Confirm',
      Table: 'Table', Typography: {}, Descriptions: {}, Radio: {}, Alert: 'Alert',
      message: { success: text => success.push(text), warning: text => warnings.push(text), error: text => errors.push(text) },
    },
    '@ant-design/icons': {}, '../../stores/auth': auth, '../../api/request': request,
    '../../api/workload': loadSource('api/workload.ts', { './request': request }),
    '../../hooks/usePolling': { usePolling() {}, hasTerminatingResource: () => false },
    '../apps/Shared': { useFeature: () => scheduler }, '../../components/StatusTag': 'StatusTag',
    './workloadForms': forms, './jobBatch': batch, './useScopedWorkloadList': list,
    './useBatchSelection': loadSource('pages/workload/useBatchSelection.ts', { react: runner.react }),
  })
  const find = type => elements.filter(el => el.type === type).map(el => el.props)
  const visit = node => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node?.props || (node.type === Modal && !node.props.open)) return
    elements.push(node)
    visit(node.props.children)
    visit(node.props.action)
  }
  const button = label => find('Button').find(b => b.children === label)
  const render = () => {
    elements = []
    visit(runner.render(Page))
    const table = find('Table')[0]
    const row = table?.columns.find(c => c.key === 'action')
    if (row && table.dataSource[0]) visit(row.render(null, table.dataSource[0]))
    return table
  }
  const flush = async () => { render(); await settle(); return render() }
  await flush()
  return {
    calls, success, warnings, errors, render, flush, scope, button, find, unmount: runner.unmount,
    tip: label => find('Tooltip').find(p => p.title === label)?.children.props.onClick,
    search: value => { elements.find(el => el.props.placeholder === '搜索...').props.onChange({ target: { value } }); return render() },
    get form() { return find(Form)[0] }, get modal() { return find(Modal)[0] },
    get confirmation() { return confirmation }, get writes() { return calls.filter(([method]) => method !== 'get') },
  }
}

test('six workload lists respect view-only roles and preserve read actions', async () => {
  for (const name of ['Jobs', 'CronJobs', 'ReplicaSets', 'StatefulSets', 'DaemonSets', 'HPAs']) {
    const h = await mount(name)
    assert.equal(h.render().rowSelection, undefined, name)
    for (const btn of ['创建', '创建 HPA', '任务调度创建']) assert.equal(h.button(btn), undefined, name)
    for (const tip of ['伸缩', '暂停调度', '图形编辑']) assert.equal(h.tip(tip), undefined, name)
    assert.equal(h.find('Confirm').length, 0, name)
    if (name === 'ReplicaSets' || name === 'StatefulSets') assert.ok(h.tip('查看详情'))
    if (name === 'CronJobs') {
      await h.tip('查看 YAML')()
      h.render()
      assert.equal(h.find('TextArea')[0].readOnly, true)
      assert.equal(h.modal.onOk, undefined)
    }
    assert.equal(h.writes.length, 0)
    const denied = await mount(name, { actions: [] })
    assert.equal(denied.calls.length, 0)
    assert.equal(denied.find('Table').length, 0)
  }
})

test('workload list errors persist until a successful refresh, even when the retry returns no rows', async () => {
  for (const name of ['Jobs', 'CronJobs', 'ReplicaSets', 'StatefulSets', 'DaemonSets', 'HPAs']) {
    let attempts = 0
    const h = await mount(name, { read() {
      if (++attempts === 1) throw new Error('temporary')
      return { data: [] }
    } })
    assert.match(h.render().locale.emptyText, /读取失败.*刷新/, name)
    assert.equal(h.button('刷新').disabled, false, name)
    await h.button('刷新').onClick()
    const table = h.render()
    assert.equal(attempts, 2, name)
    assert.equal(table.dataSource.length, 0, name)
    assert.equal(table.locale?.emptyText, undefined, name)
  }
})

test('failed refresh clears Job selection and a retry cannot revive an old confirmation', async () => {
  let fail = false
  const h = await mount('Jobs', { actions: ['view', 'delete'], read() {
    if (fail) throw new Error('temporary')
    return { data: [sample] }
  } })
  h.render().rowSelection.onChange(['team/task'])
  h.render()
  h.button('批量删除').onClick()
  const previous = h.confirmation
  fail = true
  await h.button('刷新').onClick()
  assert.equal(h.render().dataSource.length, 0)
  assert.equal(h.button('批量删除'), undefined)
  fail = false
  await h.button('刷新').onClick()
  const table = h.render()
  assert.equal(table.dataSource.length, 1)
  assert.equal(table.rowSelection.selectedRowKeys.length, 0)
  await previous.onOk()
  assert.equal(h.writes.length, 0)
})

test('late workload failures cannot replace a newer result or persist across cluster changes', async () => {
  let rejectOld, attempts = 0
  const h = await mount('StatefulSets', { read(url) {
    if (url.includes('/8/')) return { data: [] }
    if (++attempts === 1) return new Promise((_, reject) => { rejectOld = reject })
    if (attempts === 2) return { data: [sample] }
    throw new Error('failed')
  } })
  await h.button('刷新').onClick()
  rejectOld(new Error('late response'))
  await settle()
  assert.equal(h.render().dataSource.length, 1)
  assert.equal(h.render().locale?.emptyText, undefined)
  await h.button('刷新').onClick()
  assert.match(h.render().locale.emptyText, /读取失败/)
  h.scope.selectedCluster = 8
  assert.equal(h.render().locale?.emptyText, undefined)
  await h.flush()
  assert.equal(h.render().dataSource.length, 0)
})

test('Job selection tracks the current page and invalidates a pending confirmation after a scope change', async () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ ...sample, name: 'job-' + i, uid: 'uid-' + i }))
  const h = await mount('Jobs', { rows, actions: ['view', 'jobs:delete'] })
  h.render().rowSelection.onChange(['team/job-0'])
  assert.deepEqual([...h.search('job-1').rowSelection.selectedRowKeys], [])
  const table = h.search('')
  table.rowSelection.onChange(['team/job-0'])
  h.render().pagination.onChange(2, 10)
  assert.deepEqual([...h.render().rowSelection.selectedRowKeys], [])
  h.render().rowSelection.onChange(['team/job-10'])
  h.render()
  h.button('批量删除').onClick()
  h.scope.selectedCluster = 8
  h.render()
  await h.confirmation.onOk()
  assert.equal(h.writes.length, 0)
  assert.equal(h.warnings.length, 1)
})

test('Job scheduler navigation requires the module and permission, and delete reports partial results', async () => {
  const h = await mount('Jobs', {
    actions: ['view', 'delete', 'scheduler:create'], scheduler: true,
    rows: [sample, { ...sample, name: 'next', uid: 'uid-2' }],
    write(url) { if (url.endsWith('/next')) throw new Error('not accepted') },
  })
  assert.ok(h.button('任务调度创建'))
  h.render().rowSelection.onChange(['team/task', 'team/next'])
  h.render()
  h.button('批量删除').onClick()
  await h.confirmation.onOk()
  assert.deepEqual(structuredClone(h.writes), [
    ['del', '/clusters/7/workloads/jobs/team/task', { params: { uid: 'uid-1' } }],
    ['del', '/clusters/7/workloads/jobs/team/next', { params: { uid: 'uid-2' } }],
  ])
  assert.equal(h.success.length, 0)
  assert.match(h.warnings[0].title, /删除 1 项，失败 1 项/)
  assert.equal(h.warnings[0].content[0].props.children, 'team/next')
  const noModule = await mount('Jobs', { actions: ['view', 'scheduler:create'] })
  assert.equal(noModule.button('任务调度创建'), undefined)
})

test('batch execution stops when the scope changes and never submits a row without its UID', async () => {
  const calls = []
  const result = await batch.runJobBatch([{ ...sample, uid: '' }, sample, sample], () => calls.length === 0, async row => calls.push(row))
  assert.equal(calls.length, 1)
  assert.deepEqual(structuredClone(result), { succeeded: 1, failed: ['team/task'], skipped: 1 })
})

test('CronJob custom schedule, command arguments, zero history limit and namespace survive create and edit', async () => {
  const h = await mount('CronJobs', { actions: ['view', 'create', 'edit'] })
  h.button('创建').onClick()
  h.render()
  await h.form.onFinish({
    name: 'test', namespace: 'team', image: 'image:v1', scheduleType: 'custom', schedule: '0 6 * * 1-5',
    successfulHistory: 0, failedHistory: 2, suspend: true, cpuRequest: '100m', memoryLimit: '128Mi',
  })
  const [, path, create, options] = h.writes[0]
  assert.equal(path, '/clusters/7/workloads/cronjobs')
  assert.equal(create.namespace, options.params.ns)
  assert.equal(create.schedule, '0 6 * * 1-5')
  assert.equal(create.successful_history, 0)
  assert.equal(create.failed_history, 2)
  assert.equal(create.resources.cpu_request, '100m')
  assert.equal(create.resources.memory_limit, '128Mi')
  h.render()
  h.tip('图形编辑')()
  h.render()
  await h.form.onFinish({ ...h.form.form.values, image: 'image:v2' })
  assert.deepEqual(structuredClone(h.writes[1]), ['put', '/clusters/7/workloads/cronjobs/team/task', {
    uid: sample.uid, generation: 5, image: 'image:v2', schedule: sample.schedule,
    command: sample.command, args: sample.args, suspend: false,
  }])
})

test('CronJob batch pause filters out paused tasks, and a stale confirmation cannot change a new selection', async () => {
  const h = await mount('CronJobs', {
    actions: ['view', 'cronjobs:edit'], rows: [sample, { ...sample, uid: 'uid-2', name: 'other', suspend: true }],
  })
  h.render().rowSelection.onChange(['team/task', 'team/other'])
  h.render()
  assert.equal(h.button('批量删除'), undefined)
  h.button('批量暂停').onClick()
  const stale = h.confirmation
  h.search('other')
  await stale.onOk()
  assert.equal(h.writes.length, 0)
  h.search('').rowSelection.onChange(['team/task', 'team/other'])
  h.render()
  h.button('批量暂停').onClick()
  await h.confirmation.onOk()
  assert.deepEqual(structuredClone(h.writes), [['put', '/clusters/7/workloads/cronjobs/team/task', {
    uid: sample.uid, generation: 5, suspend: true,
  }]])
})

test('StatefulSet, DaemonSet and HPA forms use dedicated endpoints with scoped data', async () => {
  for (const name of ['StatefulSets', 'DaemonSets', 'HPAs']) {
    const h = await mount(name, { actions: ['view', 'create'] })
    h.button(name === 'HPAs' ? '创建 HPA' : '创建').onClick()
    h.render()
    assert.equal(h.form.initialValues.namespace, 'team')
    const submit = h.form.onFinish
    const values = name === 'HPAs'
      ? { name: 'test', namespace: 'team', target_kind: 'Deployment', target_name: 'web', max_replicas: 5 }
      : { name: 'test', namespace: 'team', image: 'web:v1', port: 8080, serviceName: 'headless', replicas: 2, cpuRequest: '50m' }
    await submit({ ...values, namespace: 'other' })
    assert.equal(h.writes.length, 0)
    await submit(values)
    const [, url, body, params] = h.writes[0]
    assert.equal(url, '/clusters/7/workloads/' + name.toLowerCase())
    assert.equal(body.namespace, 'team')
    assert.equal(params.params.ns, 'team')
    if (name !== 'HPAs') {
      assert.equal(body.ports[0].containerPort, 8080)
      assert.equal(body.resources.cpu_request, '50m')
      assert.equal(body.service_name, name === 'StatefulSets' ? 'headless' : undefined)
    }
    h.scope.selectedNamespace = 'other'
    h.render()
    await submit(values)
    assert.equal(h.writes.length, 1)
  }
})

test('ReplicaSet keeps details, scaling and deletion distinct and does not offer unsupported creation', async () => {
  const edit = await mount('ReplicaSets', { actions: ['view', 'edit', 'create'] })
  assert.equal(edit.tip('伸缩'), undefined)
  assert.equal(edit.find('Confirm').length, 0)
  const h = await mount('ReplicaSets', { actions: ['view', 'execute', 'delete', 'create'] })
  assert.equal(h.button('创建'), undefined)
  assert.ok(h.tip('查看详情') && h.tip('伸缩'))
  const removal = h.find('Confirm').find(item => item.children.props.title === '删除')
  assert.equal(typeof removal?.onConfirm, 'function')
  assert.equal(h.writes.length, 0)
  await removal.onConfirm()
  assert.deepEqual(h.writes, [['del', '/clusters/7/workloads/replicasets/team/task']])
})

test('late reads from the old cluster cannot replace the selected scope or submit from an old form', async () => {
  let release
  const h = await mount('StatefulSets', {
    actions: ['view', 'create'],
    read: url => url.includes('/7/') ? new Promise(resolve => { release = resolve }) : { data: [{ ...sample, name: 'new' }] },
  })
  h.button('创建').onClick()
  h.render()
  const save = h.form.onFinish
  h.scope.selectedCluster = 8
  await h.flush()
  release({ data: [{ ...sample, name: 'old' }] })
  await settle()
  assert.equal(h.render().dataSource[0].name, 'new')
  assert.equal(h.modal, undefined)
  await save({ name: 'old', namespace: 'team', image: 'web:v1' })
  assert.equal(h.writes.length, 0)
})
