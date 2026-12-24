const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const hookRunner = require('./hookRunner.cjs')

function limitedWizard(grants, { state = null, template, registry, claims = [], registries = [] } = {}) {
  const runner = hookRunner()
  const calls = []
  const buttons = new Map()
  const controls = new Map()
  const notices = []
  let form
  const jsx = (type, props) => {
    if (type === 'button') buttons.set(props.children, props.onClick)
    if (type === 'switch') controls.set(props['aria-label'], props)
    if (type === 'alert') notices.push(props.message)
    if (props.onFinish) form = props
    return { type, props }
  }
  const { default: Wizard } = loadSource('pages/apps/Wizard.tsx', {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': {
      useNavigate: () => path => calls.push(path),
      useLocation: () => ({ state }),
      useSearchParams: () => [new URLSearchParams()],
    },
    antd: {
      Button: 'button', Result: 'result', Switch: 'switch', Alert: 'alert', Radio: {},
      Form: { useForm: () => [{}], useWatch: () => undefined },
    },
    '@ant-design/icons': {},
    '../../api/apps': {},
    './scope': { paramsFor: t => new URLSearchParams(t).toString() },
    './ComposeDraft': {},
    './logic': loadSource('pages/apps/logic.ts'),
    './Shared': {
      choices: list => list, required: [{ required: true }], useFeature: () => true,
      useOptions: () => ({ data: { grants, claims, registries, classes: [] } }),
    },
  })
  const result = runner.render(() => {
    const view = Wizard({ t: { cluster: 4, ns: 'team-dev' } })
    return view.type({ ...view.props, template, registry })
  })
  return { calls, buttons, controls, notices, form, status: result.props.status, title: result.props.title }
}

test('a developer without Service creation can open advanced deployment in the same namespace', () => {
  const { calls, buttons, status } = limitedWizard({ deployments: true, services: false })
  assert.equal(status, 'info')
  assert.deepEqual(calls, [])
  buttons.get('高级部署')()
  assert.deepEqual(calls, ['/workloads/deployments/create?cluster=4&ns=team-dev'])
})

test('a read-only namespace has an exit back to the list without an advanced deployment action', () => {
  const { calls, buttons, status } = limitedWizard({ deployments: false, services: false })
  assert.equal(status, '403')
  assert.equal(buttons.has('高级部署'), false)
  buttons.get('返回我的应用')()
  assert.deepEqual(calls, ['/apps?cluster=4&ns=team-dev'])
})

test('storage and automatic scaling require the policy checks used during preflight', () => {
  const grants = { deployments: true, services: true, pvcs: true, hpas: true }
  const denied = limitedWizard(grants)
  assert.equal(denied.controls.get('永久保存文件').disabled, true)
  assert.equal(denied.controls.has('自动扩容'), false)
  const allowed = limitedWizard({ ...grants, view_hpas: true })
  assert.equal(allowed.controls.get('永久保存文件').disabled, false)
  assert.ok(allowed.controls.has('自动扩容'))
  const reuse = { deployments: true, services: true, reuse_claim: true }
  assert.equal(limitedWizard(reuse).controls.get('永久保存文件').disabled, true)
  assert.equal(limitedWizard(reuse, { claims: [{ name: 'files' }] }).controls.get('永久保存文件').disabled, false)
})

test('a storage-dependent template can return to the originating catalog without losing filters', () => {
  const grants = { deployments: true, services: true, appstore: true }
  const { title, buttons, calls } = limitedWizard(grants, {
    template: { id: 'db', mount: '/data' }, state: { source: 'appstore' },
  })
  assert.equal(title, '此模板需要持久化存储')
  buttons.get('返回应用商店')()
  assert.deepEqual(calls, [-1])
  const direct = limitedWizard(grants, { template: { id: 'web' } })
  direct.buttons.get('选择商店模板')()
  assert.deepEqual(direct.calls, ['/appstore?cluster=4&ns=team-dev'])
})

test('registry shortcuts preselect only an available credential in this namespace', () => {
  const grants = { deployments: true, services: true, view_secrets: true }
  const stale = limitedWizard(grants, { registry: 'another', registries: ['existing'] })
  assert.equal(stale.form.initialValues.pullSecret, undefined)
  assert.ok(stale.notices.some(message => /原仓库凭据/.test(message)))
  const valid = limitedWizard(grants, { registry: 'existing', registries: ['existing'] })
  assert.equal(valid.form.initialValues.pullSecret, 'existing')
})

test('scaling fields validate the range and check the initial count only for new deployments', async () => {
  const jsx = (type, props) => ({ type, ...props })
  const { ScaleFields } = loadSource('pages/apps/Shared.tsx', {
    react: {}, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-router-dom': {},
    antd: { Form: { Item: 'field' } }, '@ant-design/icons': {}, '../../api/apps': {},
    '../../stores/auth': {}, './scope': {}, './logic': {},
  })
  function validate(checkInitial, initial, min, max) {
    const field = ScaleFields({ checkInitial }).children.find(({ name }) => name[1] === 'max')
    const rule = field.rules.at(-1)({ getFieldValue: path => path === 'replicas' ? initial : min })
    return rule.validator(null, max)
  }
  await assert.rejects(validate(true, 1, 2, 2), /须大于/)
  await assert.rejects(validate(true, 1, 2, 3), /初始实例/)
  await assert.rejects(validate(true, 5, 2, 3), /初始实例/)
  await validate(true, 3, 2, 3)
  await validate(false, 1, 2, 3)
})

test('mount controls keep the read-only binding and remove only the selected row', () => {
  const nodes = []
  const jsx = (type, props) => {
    const node = { type, ...props }
    nodes.push(node)
    return node
  }
  const { default: Fields } = loadSource('components/DeploymentContainerFields.tsx', {
    'react/jsx-runtime': { jsx, jsxs: jsx }, '@ant-design/icons': {}, './deploymentForm.css': {},
    './deploymentEdit': {},
    antd: {
      Form: { useFormInstance: () => ({}), useWatch: () => [{ name: 'files' }], List: 'list', Item: 'item' },
      Button: 'button', Switch: 'switch', Select: 'select',
    },
  })
  Fields({ index: 1 })
  const list = nodes.find(n => n.type === 'list')
  assert.deepEqual([...list.name], [1, 'volume_mounts'])
  const removed = []
  list.children([{ key: 10, name: 0 }, { key: 11, name: 1 }], { remove: index => removed.push(index) })
  const toggles = nodes.filter(n => n.type === 'item' && n.name?.[1] === 'read_only')
  assert.deepEqual(toggles.map(t => [t.name[0], t.valuePropName, t.children['aria-label']]),
    [[0, 'checked', '只读挂载'], [1, 'checked', '只读挂载']])
  const buttons = nodes.filter(n => n.type === 'button' && n['aria-label'] === '取消挂载')
  assert.equal(buttons.length, 2)
  buttons[1].onClick()
  assert.deepEqual(removed, [1])
})
