const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/pages/workload/crdGroups.ts'), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText
const api = {}
vm.runInNewContext(compiled, { exports: api })
const { groupCRDs, filterCRDGroups } = api

const crds = [
  { group: 'z.example.io', kind: 'Chart', name: 'charts', namespaced: true },
  { group: '', kind: 'Service', name: 'services', namespaced: true },
  { group: 'a.example.io', kind: 'Gateway', name: 'gateways', namespaced: false },
  { group: 'z.example.io', kind: 'Policy', name: 'policies', namespaced: false },
  { group: 'core', kind: 'Pod', name: 'pods', namespaced: true },
]

test('CRD groups preserve first occurrence, resource order and core fallback', () => {
  const { groups, clusterScopedCount } = groupCRDs(crds)
  assert.equal(clusterScopedCount, 2)
  assert.deepEqual(structuredClone(groups), [
    { group: 'z.example.io', resources: [crds[0], crds[3]] },
    { group: 'core', resources: [crds[1], crds[4]] },
    { group: 'a.example.io', resources: [crds[2]] },
  ])
  assert.deepEqual(structuredClone(groupCRDs([])), { groups: [], clusterScopedCount: 0 })
})

test('search matches group, kind or plural name case-insensitively and keeps the entire group', () => {
  const { groups } = groupCRDs(crds)
  for (const query of ['Z.Example', 'POLICY', 'pOLICieS']) {
    const result = filterCRDGroups(groups, query)
    assert.equal(result.length, 1)
    assert.equal(result[0], groups[0])
    assert.equal(result[0].resources.length, 2)
  }
  assert.equal(filterCRDGroups(groups, 'non-existent').length, 0)
  assert.equal(filterCRDGroups(groups, ''), groups)
})
