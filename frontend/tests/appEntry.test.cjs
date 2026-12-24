const { test } = require('node:test')
const assert = require('node:assert/strict')
const router = require('react-router-dom')
const loadSource = require('./loadSource.cjs')
const hookRunner = require('./hookRunner.cjs')

const page = { __esModule: true, default: () => null }
const { default: App } = loadSource('App.tsx', {
  react: require('react'),
  'react/jsx-runtime': require('react/jsx-runtime'),
  'react-router-dom': router,
  antd: {},
  './layouts/MainLayout': page,
  './pages/Login': page,
  './stores/auth': { useAuthStore: select => select({ isAuthenticated: true }) },
})
const routes = router.createRoutesFromElements(App().props.children)
const match = path => router.matchRoutes(routes, path).at(-1)

test('the private root redirects only its index to the dashboard and leaves deep links intact', () => {
  const root = match('/').route
  assert.equal(root.index, true)
  assert.equal(root.element.type, router.Navigate)
  assert.equal(root.element.props.to, '/dashboard')
  assert.equal(root.element.props.replace, true)
  const detail = match('/apps/detail/shop?cluster=7&ns=qa&tab=history')
  assert.equal(detail.params['*'], 'detail/shop')
  assert.equal(detail.route, match('/apps').route)
  assert.notEqual(detail.route.element.type, router.Navigate)
  assert.notEqual(detail.route, match('/dashboard').route)
  assert.equal(match('/clusters/12').params.id, '12')
})

// Exercise the successful login callbacks against a simulated API. No browser
// storage, network requests or real identities are involved.
async function afterLogin(method) {
  const runner = hookRunner()
  const params = new URLSearchParams(method === 'oauth' ? 'oauth=complete' : '')
  const navigate = path => { destination = path }
  const account = { token: 'fixture', user: { id: 7 } }
  const auth = { setToken() {}, setUser() {} }
  let destination, submit
  const Form = { useForm: () => [{}] }
  const jsx = (type, props) => {
    if (type === Form) submit = props.onFinish
    return { type, props }
  }
  const { default: Login } = loadSource('pages/Login.tsx', {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': { useNavigate: () => navigate, useSearchParams: () => [params, () => {}] },
    antd: { Form, Input: {}, Typography: {}, message: { info() {}, success() {} } },
    '@ant-design/icons': {},
    '../stores/auth': { useAuthStore: () => auth },
    '../api/auth': {
      listPublicOAuthProviders: async () => ({ data: [] }),
      login: async () => ({ data: method === '2fa' ? { require_2fa: true, pending_token: 'fixture' } : account }),
      verify2FALogin: async () => ({ data: account }),
      exchangeOAuthLogin: async () => ({ data: account }),
    },
  })
  runner.render(Login)
  if (method === 'oauth') await new Promise(resolve => setImmediate(resolve))
  else {
    await submit({})
    if (method === '2fa') {
      assert.equal(destination, undefined)
      runner.render(Login)
      await submit({ code: 'fixture' })
    }
  }
  assert.ok(destination, 'login did not navigate')
  const { element } = match(destination).route
  return element.type === router.Navigate ? element.props.to : destination
}

test('ordinary, two-factor and single sign-on completion all land on the dashboard', async () => {
  for (const method of ['ordinary', '2fa', 'oauth']) {
    assert.equal(await afterLogin(method), '/dashboard', method)
  }
})
