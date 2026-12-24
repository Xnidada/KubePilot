const { test } = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const path = require('node:path')
const fs = require('node:fs')
const ts = require('typescript')
const source = fs.readFileSync(path.join(__dirname, '../src/pages/apps/logic.ts'), 'utf8')
const logic = {}
vm.runInNewContext(
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText,
  { exports: logic },
)
const example = {
  name: 'web',
  desired: 1,
  ready: 1,
  status: 'Active',
  services: [],
  domains: [],
  volumes: [],
  pods: [],
  containers: [{ ports: [80] }],
}

test('switching to internal access or disabling storage drops hidden form values', () => {
  const original = {
    access: 'internal',
    domain: 'stale.example.org',
    ingressClass: 'edge',
    tls: 'old-cert',
    storage: { mount: '/data' },
    scale: { max: 2 },
  }
  assert.deepEqual(structuredClone(logic.normalize(original, false, false)), { access: 'internal' })
  assert.ok(original.domain)
})
test('existing volumes are never provisioned again, scaling is excluded', () => {
  const plan = logic.normalize(
    { storage: { size: 100, class: 'fast', existing: 'files', mount: '/data' }, scale: { max: 5 } },
    true,
    true,
  )
  assert.deepEqual(structuredClone(plan), { storage: { existing: 'files', mount: '/data' } })
})
test('healthy instances with a broken entry do not look like a successful release', () => {
  const issues = logic.findings({
    ...example,
    access: 'domain',
    services: [{ name: 'web', endpoints: 0, ports: [{ target: '9000' }] }],
  })
  assert.equal(issues.length, 3)
  assert.ok(issues.every((v) => v.tab === 'network'))
  assert.equal(logic.findings({ ...example, status: 'Stopped', desired: 0, ready: 0 })[0].severity, 'info')
})
test('offline diagnosis points to actionable recovery controls', () => {
  for (const [status, tab] of Object.entries({
    ImagePullBackOff: 'update',
    CrashLoopBackOff: 'logs',
    OOMKilled: 'capacity',
    Pending: 'storage',
    CreateContainerConfigError: 'config',
  })) {
    const issue = logic.podIssue({ name: 'shop', status })
    assert.equal(issue.tab, tab)
    assert.ok(issue.evidence.includes(status))
  }
  assert.equal(logic.podIssue({ name: 'shop', status: 'Running', reason: 'OOMKilled' }).severity, 'warning')
})
test('uninstall preview excludes shared resources, credentials and every data volume', () => {
  const app = {
    ...example,
    managed: true,
    volumes: [{ name: 'db', type: 'PVC' }],
    services: [
      { uid: '456', name: 'shared', managed: false },
      { name: 'web', managed: true, uid: '123' },
    ],
  }
  assert.deepEqual([...logic.related(app)], ['services/web/123'])
  assert.equal(logic.related({ ...app, managed: false }).length, 0)
})
test('service advice reflects creation rights and unavailable lists do not imply a missing service', () => {
  assert.match(logic.findings(example, false)[0].next, /联系有权限的人员/)
  assert.match(logic.findings(example, true)[0].next, /请添加服务/)
  assert.equal(logic.findings({ ...example, services: undefined }, false).length, 0)
})
test('uninstall needs a complete inventory and permissions for the managed resources only', () => {
  const app = { ...example, managed: true, policies: [],
    services: [{ name: 'web', uid: 'u', managed: true }],
    domains: [{ ingress: 'shared', uid: 'i', managed: false }] }
  const can = (resource, action) => action === 'delete' && ['deployments', 'services'].includes(resource)
  assert.equal(logic.canUninstall(app, can), true)
  for (const list of ['domains', 'services', 'policies'])
    assert.equal(logic.canUninstall({ ...app, [list]: undefined }, can), false, list)
  assert.equal(logic.canUninstall({ ...app, policies: [{ name: 'h', uid: 'x', managed: true }] }, can), false)
  assert.equal(logic.canUninstall({ managed: false }, can), true)
  assert.equal(logic.canUninstall({ managed: false }, () => false), false)
})
test('AI proposals include the exact scoped target and never auto-submit values', () => {
  const prompt = logic.contextPrompt({ cluster: 7, ns: 'qa' }, 'shop', '排查异常')
  assert.match(prompt, /7.*qa.*shop/)
  assert.match(prompt, /只读/)
})
test('cold start does not show an entry failure before a pod has started', () => {
  const startup = {
    ...example,
    created: new Date().toISOString(),
    ready: 0,
    status: 'Updating',
    services: [{ name: 'web', endpoints: 0, ports: [] }],
    pods: [{ name: 'web', status: 'Pending' }],
  }
  assert.equal(logic.findings(startup).length, 0)
  assert.equal(
    logic.findings({ ...startup, pods: [{ name: 'web', status: 'ErrImagePull' }] })[0].severity,
    'error',
  )
  assert.equal(logic.findings({ ...startup, created: '2020-01-01T00:00:00Z' })[0].title, '等待调度或存储')
})

test('the selected claim identity survives preview', () => {
  const input = { storage: { existing: 'files', uid: 'old', class: 'unused', mount: '/data' } }
  assert.equal(logic.normalize(input, true, false).storage.uid, 'old')
})
test('a TCP database has an internal client check instead of browser instructions', () => {
  const port = { protocol: 'TCP', port: 6379, target: '6379', internal: 'redis.team.svc:6379', external: '' }
  assert.equal(logic.browserPort(port), false)
  const hint = logic.reachHint({ ...example, services: [{ ports: [port] }] })
  assert.match(hint, /redis.team.svc:6379.*PING/)
  assert.doesNotMatch(hint, /浏览器|DNS/)
  assert.equal(logic.browserPort({ ...port, protocol: 'UDP', port: 80, target: '80' }), false)
  assert.equal(logic.website({ ...port, appProtocol: 'https', external: 'web:30443' }), 'https://web:30443')
})
test('model draft cannot change target, attach credentials or adopt an old volume', () => {
  const input = {
    name: 'web',
    image: 'nginx:stable-alpine',
    port: 80,
    cpu: 500,
    memory: 512,
    access: 'node',
    persist: true,
    mount: '/data',
    size: 5,
  }
  const plan = logic.readDraft(
    JSON.stringify({
      ...input,
      cluster: 22,
      ns: 'prod',
      env: [{ name: 'PASSWORD' }],
      existing: 'old',
      replicas: 50,
      pullSecret: 'prod',
    }),
  )
  assert.deepEqual(structuredClone(plan), {
    name: 'web',
    image: input.image,
    port: 80,
    resources: { cpu: 500, memory: 512 },
    access: 'node',
    replicas: 1,
    storage: { size: 5, mount: '/data' },
  })
  for (const bad of [
    { access: 'external' },
    { port: -1 },
    { mount: '/../root' },
    { image: 'https://invalid' },
  ]) {
    assert.throws(() => logic.readDraft(JSON.stringify({ ...input, ...bad })))
  }
})
test('registry transport failure explains why changing credentials will not fix it', () => {
  const issue = logic.podIssue({ name: 'shop-1', status: 'ImagePullBackOff', reason: 'RegistryProxy' })
  assert.match(issue.title, /代理/)
  assert.match(issue.evidence, /ImagePullBackOff/)
  assert.doesNotMatch(issue.next, /凭据/)
})
test('HTTP checks are described in context on the network tab', () => {
  const app = {
    ...example,
    services: [{ ports: [{ external: 'site.example:80', port: 80, target: '80', protocol: 'TCP' }] }],
  }
  assert.doesNotMatch(logic.reachHint(app, true), /请到/)
  assert.match(logic.reachHint(app), /网络与域名/)
})
