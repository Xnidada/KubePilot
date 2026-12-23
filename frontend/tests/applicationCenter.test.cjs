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
test('AI proposals include the exact scoped target and never auto-submit values', () => {
  const prompt = logic.contextPrompt({ cluster: 7, ns: 'qa' }, 'shop', '排查异常')
  assert.match(prompt, /7.*qa.*shop/)
  assert.match(prompt, /只读/)
})
