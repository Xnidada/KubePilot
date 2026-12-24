const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const hookRunner = require('./hookRunner.cjs')

const task = { id: 5, task_id: 'job-5', namespace: 'team', name: 'train', status: 'running', retry_count: 0, max_retry: 3 }
const queue = { id: 13, name: 'qa', status: 'active', running_tasks: 2, pending_tasks: 6, max_tasks: 10 }
const roles = {
  viewer: ['view'],
  user: ['view', 'create'],
  operator: ['view', 'create', 'edit', 'delete'],
  admin: ['view', 'create', 'edit', 'delete', 'execute'],
}

async function mount(page, role, options = {}) {
  const runner = hookRunner()
  const created = [], removed = [], queries = [], warnings = [], namespaceCalls = []
  let fields = {}, controls = [], confirmation, poll
  const form = {
    resetFields() { fields = {} },
    setFieldValue(name, value) { fields[name] = value },
    setFieldsValue(patch) { Object.assign(fields, patch) },
  }
  const Form = { Item: 'Item', useForm: () => [form], useWatch: name => fields[name] }
  const Modal = { confirm(values) { confirmation = values } }
  const jsx = (type, props) => ({ type, props })
  const { default: Page } = loadSource('pages/scheduler/' + page + '.tsx', {
    react: runner.react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: {
      Form, Modal, Input: { TextArea: 'TextArea' }, Typography: {}, Alert: 'Alert', Table: 'Table',
      Select: 'Select', Segmented: 'Segmented', Button: 'Button', Tooltip: 'Tooltip', Popconfirm: 'Popconfirm',
      message: { success() {}, error: msg => warnings.push(msg), warning: msg => warnings.push(msg) },
    },
    '@ant-design/icons': {},
    '../../stores/auth': { useAuthStore: select => select({
      user: { id: 41 },
      hasPermission: (resource, action) => resource === 'scheduler'
        ? roles[role].includes(action) : resource === 'namespaces',
    }) },
    '../../hooks/useInterval': { useInterval: fn => { poll = fn } },
    '../../components/ModuleHealthAlert': {},
    '../apps/scope': { allClusters: async () => options.clusters || [{ id: 9, name: 'dev' }], clusterName: c => c.name },
    '../../api/workload': { getNamespaceNames: async id => {
      namespaceCalls.push(id)
      return { data: options.spaces ? await options.spaces(id) : ['team'] }
    } },
    '../../api/scheduler': {
      listQueues: async () => ({ data: [queue] }),
      listTasks: async query => {
        queries.push(query)
        return { data: options.tasks ? await options.tasks(query) : [task], total: 80 }
      },
      createTask: async data => created.push(data),
      deleteTask: async id => removed.push(id),
    },
  })
  function visit(node) {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!node?.props || (node.type === Modal && !node.props.open)) return
    controls.push(node)
    if (node.type === Modal) visit(node.props.title)
    visit(node.props.children)
  }
  const all = type => controls.filter(c => c.type === type).map(c => c.props)
  const button = label => all('Button').find(b => b.children === label)
  const table = () => all('Table')[0]
  function render() {
    controls = []
    visit(runner.render(Page))
  }
  const flush = async () => {
    for (let i = 0; i < 4; i++) { render(); await new Promise(resolve => setImmediate(resolve)) }
  }
  await flush()
  return {
    all, button, table, render, flush, form, created, removed, queries, warnings, namespaceCalls,
    get modal() { return all(Modal)[0] }, get editor() { return all(Form)[0] },
    get confirm() { return confirmation }, get fields() { return fields },
    get yaml() { return all('TextArea').find(item => item.rows === 20) },
    action(row) {
      render()
      const col = table().columns.find(c => c.key === 'action')
      if (col) visit(col.render(null, row))
      return all('Tooltip').map(t => t.title)
    },
    select(keys) { table().rowSelection.onChange(keys); render() },
    filter(by, value) { all('Select').find(s => s.placeholder === by).onChange(value); render() },
    poll() { poll(); render() },
    changeCluster(id) {
      fields.cluster_id = id
      all('Select').find(s => s.placeholder === '选择集群').onChange(id)
      render()
    },
  }
}

test('scheduler controls distinguish read, create, execute, edit and delete permissions', async () => {
  for (const [role, rights] of Object.entries(roles)) {
    const tasks = await mount('Tasks', role)
    assert.equal(!!tasks.button('提交任务'), rights.includes('create'))
    assert.equal(!!tasks.table().rowSelection, rights.includes('delete'))
    assert.ok(tasks.action(task).includes('查看详情'))
    assert.equal(tasks.action(task).includes('取消'), rights.includes('execute'))
    assert.equal(tasks.action({ ...task, status: 'failed' }).includes('重试'), rights.includes('execute'))
    assert.ok(!tasks.action({ ...task, status: 'failed', retry_count: 3 }).includes('重试'))
    assert.equal(tasks.action(task).includes('删除'), rights.includes('delete'))
    const queues = await mount('Queues', role)
    assert.equal(!!queues.button('创建队列'), rights.includes('create'))
    const idle = { ...queue, running_tasks: 0, pending_tasks: 0 }
    assert.equal(queues.action(idle).includes('编辑'), rights.includes('edit'))
    assert.equal(queues.action(idle).includes('删除'), rights.includes('delete'))
    if (rights.includes('delete')) {
      queues.action(queue)
      assert.ok(queues.all('Popconfirm')[0].disabled)
    } else assert.ok(!queues.table().columns.some(c => c.key === 'action'))
    assert.equal(queues.table().columns.find(c => c.key === 'usage').render(null, queue).props.percent, 80)
  }
})

test('task selection is local to the page and filter, including pending confirmation and late replies', async () => {
  let resolveOld
  const view = await mount('Tasks', 'operator', { tasks: q => q.status === 'failed'
    ? new Promise(resolve => { resolveOld = resolve }) : [task] })
  view.select([task.id, 999])
  assert.deepEqual(Array.from(view.table().rowSelection.selectedRowKeys), [task.id])
  view.button('批量删除').onClick()
  view.table().pagination.onChange(2, 20)
  await view.flush()
  assert.equal(view.table().pagination.current, 2)
  assert.equal(view.table().rowSelection.selectedRowKeys.length, 0)
  await view.confirm.onOk()
  assert.deepEqual(view.removed, [])
  view.select([task.id])
  view.filter('队列筛选', queue.id)
  await view.flush()
  assert.equal(view.queries.at(-1).queue_id, queue.id)
  assert.equal(view.queries.at(-1).page, 1)
  assert.equal(view.table().rowSelection.selectedRowKeys.length, 0)
  view.select([task.id])
  view.filter('状态筛选', 'failed')
  assert.equal(view.table().rowSelection.selectedRowKeys.length, 0)
  view.filter('状态筛选', 'running')
  await view.flush()
  resolveOld([{ ...task, id: 999, status: 'failed' }])
  await view.flush()
  assert.equal(view.table().dataSource[0].id, task.id)
})

test('polling forgets replaced task identities and rejects stale batch confirmations', async () => {
  let row = task
  const view = await mount('Tasks', 'operator', { tasks: () => [row] })
  view.select([task.id])
  view.button('批量删除').onClick()
  row = { ...task, task_id: 'replacement' }
  view.poll()
  await view.flush()
  assert.equal(view.table().rowSelection.selectedRowKeys.length, 0)
  await view.confirm.onOk()
  assert.deepEqual(view.removed, [])
})

test('form and YAML templates use the granted project and never fill an implicit default', async () => {
  const view = await mount('Tasks', 'user')
  view.button('提交任务').onClick()
  await view.flush()
  assert.equal(view.fields.cluster_id, 9)
  assert.equal(view.fields.namespace, 'team')
  assert.deepEqual(view.namespaceCalls, [9])
  const input = { name: 'demo', image: 'web', cluster_id: 9, queue_id: queue.id }
  await view.editor.onFinish(input)
  assert.equal(view.created.length, 0)
  view.form.setFieldsValue(input)
  view.all('Segmented')[0].onChange('yaml')
  view.render()
  const template = view.yaml.value
  assert.match(template, /queue_id: 13\ncluster_id: 9\nnamespace: "team"/)
  for (const namespace of ['', 'default']) {
    view.yaml.onChange({ target: { value: template.replace('namespace: "team"', 'namespace: ' + namespace) } })
    view.render()
    await view.modal.onOk()
    assert.equal(view.created.length, 0)
  }
  view.yaml.onChange({ target: { value: template } })
  view.render()
  await view.modal.onOk()
  assert.equal(view.created[0].namespace, 'team')
  assert.equal(view.created[0].cluster_id, 9)
  assert.equal(view.created[0].queue_id, 13)
  assert.deepEqual([...view.created[0].args], ['echo hello && sleep 10'])
})

test('the basic form keeps a shell script intact and splits ordinary arguments on whitespace', async () => {
  for (const [command, args, expected] of [
    ['/bin/sh  -c', 'echo hello', ['echo hello']],
    ['bash -c', 'echo first\necho second', ['echo first\necho second']],
    ['python', 'job.py   --count  4', ['job.py', '--count', '4']],
  ]) {
    const view = await mount('Tasks', 'user')
    view.button('提交任务').onClick()
    await view.flush()
    await view.editor.onFinish({
      name: 'example', image: 'demo', cluster_id: 9, queue_id: queue.id, namespace: 'team', command, args,
    })
    assert.deepEqual([...view.created[0].command], command.split(/\s+/))
    assert.deepEqual([...view.created[0].args], expected)
  }
})

test('switching clusters clears old namespaces and ignores out-of-order lists', async () => {
  let resolveOld
  const view = await mount('Tasks', 'operator', {
    clusters: [{ id: 9, name: 'dev' }, { id: 12, name: 'qa' }],
    spaces: id => id === 9 ? new Promise(resolve => { resolveOld = resolve }) : ['one', 'two'],
  })
  view.button('提交任务').onClick()
  await view.flush()
  view.changeCluster(9)
  view.changeCluster(12)
  await view.flush()
  resolveOld(['old'])
  await view.flush()
  assert.equal(view.fields.namespace, undefined)
  const picker = view.all('Select').find(s => s.placeholder === '选择命名空间')
  assert.deepEqual(Array.from(picker.options, o => o.value), ['one', 'two'])
  const input = { cluster_id: 12, queue_id: queue.id, namespace: 'old', name: 'demo', image: 'web' }
  await view.editor.onFinish(input)
  assert.equal(view.created.length, 0)
  await view.editor.onFinish({ ...input, namespace: 'two' })
  assert.equal(view.created[0].namespace, 'two')
})
