const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createStore } = require('zustand/vanilla')
const loadSource = require('./loadSource.cjs')
const hookRunner = require('./hookRunner.cjs')
const routes = loadSource('layouts/menuRoute.ts')

// Capture the props passed by MainLayout to Ant Design. Keep hook state across
// navigation, mode changes and module refreshes, without requiring a browser.
async function layout(url, { expert = true, can = () => true, modules = [], userId = 7, preferences } = {}) {
  const runner = hookRunner()
  let menu, mode, refresh, drawer, navToggle, onResize
  const media = {
    matches: false,
    addEventListener(_, cb) { onResize = cb },
    removeEventListener() { onResize = undefined },
  }
  let location = new URL(url, 'https://example.test')
  const navigate = path => { location = new URL(path, location) }
  const auth = { user: { id: userId }, hasPermission: can }
  const useAuthStore = select => select ? select(auth) : auth
  useAuthStore.getState = () => auth
  const storage = preferences || new Map([[`kp-mode-${userId}`, expert ? 'expert' : 'simple']])
  const modeStore = loadSource('stores/mode.ts', {
    './auth': { useAuthStore },
    zustand: { create(init) {
      const store = createStore(init)
      return select => select(store.getState())
    } },
  }, { localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) } })
  const jsx = (type, props) => {
    if (type === 'Menu') menu = props
    if (type === 'Drawer') drawer = props
    if (type === 'Button' && props['aria-label']?.endsWith('导航')) navToggle = props
    if (type === 'Segmented') mode = props
    return { type, props }
  }
  const { default: MainLayout } = loadSource('layouts/MainLayout.tsx', {
    react: runner.react,
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-router-dom': { useNavigate: () => navigate, useLocation: () => location },
    antd: { Layout: {}, Button: 'Button', Drawer: 'Drawer', Menu: 'Menu', Segmented: 'Segmented', theme: { useToken: () => ({ token: {} }) } },
    '@ant-design/icons': {},
    '../stores/auth': { useAuthStore },
    '../stores/mode': modeStore,
    '../api/modules': { listModules: async () => ({ data: modules.map(name => ({ name, enabled: true, healthy: true })) }) },
    '../hooks/useInterval': { useInterval: fn => { refresh = fn } },
    './menuRoute': routes,
  }, { window: { innerWidth: 1280, matchMedia: () => media }, URLSearchParams, sessionStorage: { getItem: () => null } })

  function render() {
    drawer = undefined
    runner.render(MainLayout)
    return menu
  }
  render()
  await new Promise(resolve => setImmediate(resolve))
  render()
  return {
    get drawer() { return drawer },
    get label() { return navToggle['aria-label'] },
    compact(matches) { media.matches = matches; onResize(); render() },
    toggle() { navToggle.onClick(); render() },
    get menu() { return menu },
    get mode() { return mode?.value },
    get location() { return location },
    click(key) { menu.onClick({ key }); return render() },
    go(path) { navigate(path); return render() },
    changeMode(value) { mode.onChange(value); return render() },
    open(keys) { menu.onOpenChange(keys); return render() },
    async refresh(nextModules = modules) { modules = nextModules; await refresh(); return render() },
  }
}

test('compact navigation follows viewport changes and closes on route selection', async () => {
  const h = await layout('/dashboard', { expert: false })
  assert.equal(h.drawer, undefined)
  h.compact(true)
  assert.equal(h.label, '打开导航')
  assert.equal(h.drawer.open, false)
  h.toggle()
  assert.equal(h.drawer.open, true)
  h.click('/apps/new')
  assert.equal(h.drawer.open, false)
  assert.equal(h.location.pathname, '/apps/new')
  h.compact(false)
  assert.equal(h.drawer, undefined)
  assert.equal(h.label, '收起导航')
})

test('dashboard is the first and only dashboard entry for both modes, including a read-only viewer', async () => {
  const can = (resource, action = 'view') => ['deployments', 'clusters', 'metrics'].includes(resource) && action === 'view'
  for (const expert of [false, true]) {
    const h = await layout('/apps?cluster=7&ns=qa', { expert, can })
    assert.equal(h.menu.items[0].key, '/dashboard')
    assert.equal(h.menu.items[0].label, '仪表盘')
    assert.equal(h.menu.items.filter(item => item.key === '/dashboard').length, 1)
    assert.deepEqual([...h.click('/dashboard').selectedKeys], ['/dashboard'])
    assert.equal(h.location.pathname, '/dashboard')
    assert.equal(h.mode, expert ? 'expert' : 'simple')
  }
})

test('mode switches preserve shared URLs, but leave expert-only and hidden pages for the dashboard', async () => {
  const h = await layout('/dashboard', { modules: ['backup', 'appstore'] })
  for (const url of [
    '/dashboard', '/apps?cluster=7&ns=qa', '/apps/detail/shop?cluster=7&ns=qa&tab=history',
    '/system/backup?tab=restores', '/appstore?cluster=7&ns=qa',
  ]) {
    h.go(url)
    for (const mode of ['simple', 'expert']) {
      h.changeMode(mode)
      assert.equal(h.location.pathname + h.location.search, url)
      assert.equal(h.mode, mode)
    }
  }
  h.go('/workloads/pods?cluster=7&ns=qa')
  assert.deepEqual([...h.changeMode('simple').selectedKeys], ['/dashboard'])
  assert.equal(h.location.search, '')
  h.changeMode('expert')
  await h.refresh([])
  h.go('/system/backup')
  h.changeMode('simple')
  assert.equal(h.location.pathname, '/dashboard')
})

test('dashboard navigation and reload preserve mode preferences separately for each user', async () => {
  const preferences = new Map()
  const first = await layout('/dashboard', { preferences, userId: 11 })
  assert.equal(first.mode, 'simple')
  first.changeMode('expert')
  first.click('/dashboard')
  assert.equal(preferences.get('kp-mode-11'), 'expert')
  assert.equal((await layout('/dashboard', { preferences, userId: 11 })).mode, 'expert')
  assert.equal((await layout('/dashboard', { preferences, userId: 12 })).mode, 'simple')
  first.changeMode('simple')
  assert.equal(preferences.get('kp-mode-11'), 'simple')
})

test('a developer sees the workload picker routes without empty expert groups', async () => {
  const readable = ['deployments', 'pods', 'services', 'configmaps', 'namespaces', 'scheduler']
  const can = (resource, action = 'view') =>
    (action === 'view' && readable.includes(resource)) || (resource === 'deployments' && action === 'create')
  const h = await layout('/workloads/pods', { can, modules: ['scheduler', 'appstore', 'aiops', 'inspection'] })
  const groups = new Map(Array.from(h.menu.items, item => [item.key, item.children]))
  const keys = group => Array.from(groups.get(group), item => item.key)
  assert.deepEqual(keys('/workloads'), ['/workloads/deployments', '/workloads/pods'])
  assert.deepEqual(keys('/network'), ['/workloads/services'])
  assert.deepEqual(keys('/config'), ['/workloads/configmaps', '/workloads/namespaces'])
  assert.deepEqual(keys('/apps-center'), ['/apps', '/apps/new', '/apps/releases'])
  for (const absent of ['/clusters', '/storage', '/monitor-group', '/ops', '/aiops']) {
    assert.equal(groups.has(absent), false, absent)
  }
  assert.ok(groups.has('/scheduler'))
  await h.refresh([])
  assert.ok(!h.menu.items.some(item => item.key === '/scheduler'))
})

test('expert navigation combines resource permissions, execution rights and enabled modules', async () => {
  const readable = ['clusters', 'deployments', 'custom_resources', 'pvcs', 'events', 'nodes', 'operations', 'namespaces', 'inspection']
  const can = (resource, action = 'view') => action === 'view' && readable.includes(resource)
  const h = await layout('/ops/events', { can, modules: ['inspection', 'eventforward'] })
  const keys = (menu, group) => Array.from(menu.items.find(item => item.key === group).children, item => item.key)
  assert.deepEqual(keys(h.menu, '/storage'), ['/storage/pvcs'])
  assert.deepEqual(keys(h.menu, '/network'), ['/workloads/gateway-api'])
  assert.deepEqual(keys(h.menu, '/monitor-group'), ['/monitor/node-pressure', '/monitor', '/ops/events'])
  assert.deepEqual(keys(h.menu, '/ops'), ['/cluster/inspection', '/ops/resource-graph', '/ops/idle-resources', '/workloads/gpu'])
  assert.deepEqual([...h.go('/workloads/env-clone').selectedKeys], [])
  assert.ok(!keys(await h.refresh([]), '/ops').includes('/cluster/inspection'))
  const allowed = await layout('/workloads/env-clone', {
    can: (resource, action) => can(resource, action) || (resource === 'namespaces' && action === 'execute'),
  })
  assert.deepEqual([...allowed.menu.selectedKeys], ['/workloads/env-clone'])
})

test('every expert menu key is unique and every leaf opens its actual visible parent', async () => {
  const { menu } = await layout('/workloads/namespaces', {
    modules: ['inspection', 'eventforward', 'aiops', 'appstore', 'backup', 'webhook', 'scheduler'],
  })
  assert.deepEqual([...menu.openKeys], ['/config'])
  const seen = new Set()
  function check(items, parents = []) {
    for (const item of items) {
      if (item.type === 'divider') continue
      assert.ok(!seen.has(item.key), 'duplicate key ' + item.key)
      seen.add(item.key)
      if (item.children) check(item.children, [...parents, item.key])
      else assert.deepEqual(structuredClone(routes.resolveMenuRoute(menu.items, item.key)), {
        selectedKeys: [item.key], openKeys: parents,
      }, item.key)
    }
  }
  check(menu.items)
  for (const [group, keys] of [
    ['/config', ['/workloads/namespaces', '/workloads/crds']],
    ['/ops', ['/workloads/env-clone', '/workloads/gpu', '/cluster/inspection', '/cluster/event-forward']],
    ['/monitor-group', ['/monitor', '/ops/events']],
  ]) {
    const children = menu.items.find(item => item.key === group).children
    for (const key of keys) assert.ok(children.some(item => item.key === key), key)
  }
})

test('details and creation pages select the parent leaf, hidden and unknown pages do not', async () => {
  const h = await layout('/apps/detail/shop?cluster=7&ns=qa', {
    can: (resource, action) => !(resource === 'deployments' && action === 'create'),
  })
  assert.deepEqual([...h.menu.selectedKeys], ['/apps'])
  assert.deepEqual([...h.menu.openKeys], ['/apps-center'])
  assert.deepEqual([...h.go('/clusters/7').selectedKeys], ['/clusters'])
  assert.deepEqual([...h.go('/workloads/deployments/create').selectedKeys], ['/workloads/deployments'])
  assert.ok(h.menu.openKeys.includes('/workloads'))
  for (const path of ['/apps/new', '/appstore', '/cluster/inspection', '/apps/unknown', '/workloads/deployments-old']) {
    assert.deepEqual([...h.go(path).selectedKeys], [], path)
  }
})

test('route changes reveal the destination, a metadata refresh respects manual collapse', async () => {
  const h = await layout('/ops/events')
  assert.deepEqual([...h.menu.openKeys], ['/monitor-group'])
  h.open(['/ops'])
  assert.deepEqual([...(await h.refresh()).openKeys], ['/ops'])
  const next = h.click('/workloads/namespaces')
  assert.deepEqual([...next.selectedKeys], ['/workloads/namespaces'])
  assert.ok(next.openKeys.includes('/config'))
  assert.ok(next.openKeys.includes('/ops'))
  assert.ok(h.go('/monitor').openKeys.includes('/monitor-group'))
})

test('disabling a module removes its open parent and selection until it becomes visible again', async () => {
  const h = await layout('/aiops/agent', { modules: ['aiops'] })
  assert.deepEqual([...h.menu.openKeys], ['/aiops'])
  await h.refresh([])
  assert.deepEqual([...h.menu.openKeys], [])
  assert.deepEqual([...h.menu.selectedKeys], [])
  assert.ok(!h.menu.items.some(item => item.key === '/aiops'))
  await h.refresh(['aiops'])
  assert.deepEqual([...h.menu.openKeys], ['/aiops'])
  assert.deepEqual([...h.menu.selectedKeys], ['/aiops/agent'])
})

test('simple and expert modes retain the app target without carrying unrelated query parameters', async () => {
  const h = await layout('/apps/detail/shop?cluster=7&ns=qa&tab=history', { expert: false })
  assert.deepEqual([...h.menu.selectedKeys], ['/apps'])
  assert.deepEqual([...h.menu.openKeys], [])
  assert.ok(h.changeMode('expert').openKeys.includes('/apps-center'))
  assert.deepEqual([...h.changeMode('simple').openKeys], [])
  assert.deepEqual([...h.click('/apps/new').selectedKeys], ['/apps/new'])
  assert.equal(h.location.pathname, '/apps/new')
  assert.deepEqual(Object.fromEntries(h.location.searchParams), { cluster: '7', ns: 'qa' })
})
