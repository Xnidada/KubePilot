const { test } = require('node:test')
const assert = require('node:assert/strict')
const hookRunner = require('./hookRunner.cjs')
const loadSource = require('./loadSource.cjs')

const templates = [
  { id: 'redis', name: 'Redis', category: '缓存', description: '缓存服务' },
  { id: 'mysql', name: 'MySQL', category: '数据库', description: '关系数据库' },
  { id: 'postgres', name: 'PostgreSQL', category: '数据库', description: '关系数据库' },
]

async function store(entry = { search: '?cluster=4&ns=team' }, canInstall = true) {
  const runner = hookRunner()
  const stack = [entry]
  let search, category, install
  function navigate(to, options = {}) {
    const next = { search: to.search, to, state: options.state }
    if (options.replace) stack[stack.length - 1] = next
    else stack.push(next)
  }
  function jsx(type, props) {
    if (type === 'Input') search = props
    if (type === 'Select') category = props
    if (type === 'Button' && props.children === '配置安装') install.push(props)
    return { type, props }
  }
  const { default: List } = loadSource('pages/appstore/List.tsx', {
    react: runner.react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: { Input: 'Input', Select: 'Select', Button: 'Button' },
    '@ant-design/icons': {},
    'react-router-dom': {
      useLocation: () => stack.at(-1),
      useNavigate: () => navigate,
      useSearchParams: () => [new URLSearchParams(stack.at(-1).search)],
    },
    '../../api/apps': { catalog: async () => ({ data: templates }) },
    '../../stores/auth': { useAuthStore: select => select({ hasPermission: () => canInstall }) },
    '../apps/scope': { errorText: e => e.message },
    '../apps/Shared': { useFeature: () => true },
  }, { URLSearchParams })
  function render() {
    runner.render(() => { install = []; return List() })
    return { search, category, install }
  }
  render()
  await new Promise(resolve => setImmediate(resolve))
  return { stack, render }
}

test('template setup remembers its store origin and a back navigation restores both filters', async () => {
  const { stack, render } = await store()
  render().category.onChange('数据库')
  render().search.onChange({ target: { value: 'PoST' } })
  assert.equal(stack.length, 1)
  assert.equal(stack[0].search, '?cluster=4&ns=team')
  assert.equal(render().install.length, 1)
  render().install[0].onClick()
  assert.equal(stack.length, 2)
  assert.equal(stack[1].to, '/apps/new?cluster=4&ns=team&template=postgres')
  assert.equal(stack[1].state.source, 'appstore')
  const returned = await store(stack[0])
  assert.equal(returned.render().search.value, 'PoST')
  assert.equal(returned.render().category.value, '数据库')
  assert.equal(returned.render().install.length, 1)
  returned.render().search.onChange({ target: { value: '' } })
  assert.equal(returned.render().search.value, '')
  assert.equal(returned.render().category.value, '数据库')
  assert.equal(returned.render().install.length, 2)
})

test('stale filter state resets invalid fields and does not enable installation for viewers', async () => {
  const { render } = await store({ search: '', state: { catalog: { category: '已下架', search: 9 } } }, false)
  assert.equal(render().category.value, '全部')
  assert.equal(render().search.value, '')
  assert.equal(render().install.length, templates.length)
  assert.ok(render().install.every(button => button.disabled))
})

test('an empty namespace survives filter changes and entering the wizard', async () => {
  const { stack, render } = await store({ search: '?cluster=7&ns=' })
  render().search.onChange({ target: { value: 'redis' } })
  render().install[0].onClick()
  assert.equal(stack[0].search, '?cluster=7&ns=')
  assert.equal(stack[1].to, '/apps/new?cluster=7&ns=&template=redis')
  assert.equal(stack[1].state.source, 'appstore')
})
