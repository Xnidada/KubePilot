const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const hookRunner = require('./hookRunner.cjs')

function limitedWizard(grants) {
  const runner = hookRunner()
  const calls = []
  const buttons = new Map()
  const jsx = (type, props) => {
    if (type === 'button') buttons.set(props.children, props.onClick)
    return { type, props }
  }
  const { default: Wizard } = loadSource('pages/apps/Wizard.tsx', {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': {
      useNavigate: () => path => calls.push(path),
      useSearchParams: () => [new URLSearchParams()],
    },
    antd: { Button: 'button', Result: 'result', Form: { useForm: () => [{}], useWatch: () => undefined } },
    '@ant-design/icons': {},
    '../../api/apps': {},
    './scope': { paramsFor: t => new URLSearchParams(t).toString() },
    './ComposeDraft': {},
    './logic': {},
    './Shared': { useFeature: () => false, useOptions: () => ({ data: { grants } }) },
  })
  const result = runner.render(() => {
    const view = Wizard({ t: { cluster: 4, ns: 'team-dev' } })
    return view.type(view.props)
  })
  return { calls, buttons, status: result.props.status }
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
