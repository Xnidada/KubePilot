const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../src/api/metrics.ts'), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

function metrics(get) {
  const exports = {}
  vm.runInNewContext(compiled, {
    exports,
    require(name) {
      assert.equal(name, './request')
      return { get }
    },
  })
  return exports
}

const prefix = '/clusters/7/workloads/metrics/'

test('monitor requests one overview, including empty details, without changing the ordinary dashboard', async () => {
  const calls = []
  const data = { node_count: 1, nodes: [{ name: 'worker' }], deployments: [] }
  const api = metrics(async (url, options) => {
    calls.push([url, options?.params?.dashboard])
    return { data }
  })
  assert.deepEqual(structuredClone(await api.getDashboardMetrics(7)), data)
  await api.getClusterOverview(7)
  assert.deepEqual(calls, [[prefix + 'overview', 1], [prefix + 'overview', undefined]])
})

test('older backends only receive the missing detail requests', async () => {
  for (const partial of [false, true]) {
    const calls = []
    const api = metrics(async url => {
      calls.push(url)
      if (url === prefix + 'overview') return { data: partial ? { node_count: 0, nodes: [] } : { node_count: 0 } }
      if (url === prefix + 'deployments') return { data: [{ name: 'api' }] }
      if (url === prefix + 'nodes') return { data: [] }
      throw new Error('unexpected route: ' + url)
    })
    assert.deepEqual(structuredClone(await api.getDashboardMetrics(7)), {
      node_count: 0, deployments: [{ name: 'api' }], nodes: [],
    })
    const expected = [prefix + 'overview', prefix + 'deployments']
    if (!partial) expected.push(prefix + 'nodes')
    assert.deepEqual(calls, expected)
  }
})

test('a denied overview never triggers additional metrics requests', async () => {
  let calls = 0
  const api = metrics(async () => {
    calls++
    throw new Error('forbidden')
  })
  await assert.rejects(api.getDashboardMetrics(7), /forbidden/)
  assert.equal(calls, 1)
})
