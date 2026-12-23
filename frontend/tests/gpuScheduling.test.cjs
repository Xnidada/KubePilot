const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const nodesURL = '/clusters/7/workloads/nodes'
const source = fs.readFileSync(path.join(__dirname, '../src/api/workload.ts'), 'utf8')
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText

function workload(get) {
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

test('GPU summary uses one list and preserves node order, totals and missing quantities', async () => {
  const calls = []
  const api = workload(async (url, options) => {
    calls.push([url, options?.params?.include_gpu])
    return { data: [
      { name: 'cpu', gpu_capacity: '0', gpu_allocatable: '0' },
      { name: 'z', gpu_capacity: '8', gpu_allocatable: '3' },
      { name: 'empty', gpu_capacity: '', gpu_allocatable: '' },
      { name: 'a', gpu_capacity: '2' },
    ] }
  })
  assert.deepEqual(structuredClone(await api.getGPUInfo(7)), [
    { node: 'z', gpu_type: 'nvidia.com/gpu', total: 8, allocated: 5, free: 3 },
    { node: 'a', gpu_type: 'nvidia.com/gpu', total: 2, allocated: 2, free: 0 },
  ])
  await api.getNodes(7)
  assert.deepEqual(calls, [[nodesURL, 1], [nodesURL, undefined]])
})

test('older servers use node details and tolerate missing or inaccessible nodes', async () => {
  const calls = []
  const api = workload(async url => {
    calls.push(url)
    if (url === nodesURL) return { data: [{ name: 'gone' }, { name: 'cpu' }, { name: 'gpu' }] }
    if (url.endsWith('/gone')) throw new Error('node not found')
    if (url.endsWith('/cpu')) return { data: {} }
    return { data: { capacity: { 'nvidia.com/gpu': '4' }, allocatable: { 'nvidia.com/gpu': '1' } } }
  })
  assert.deepEqual(structuredClone(await api.getGPUInfo(7)), [
    { node: 'gpu', gpu_type: 'nvidia.com/gpu', total: 4, allocated: 3, free: 1 },
  ])
  assert.deepEqual(calls, [nodesURL, ...['gone', 'cpu', 'gpu'].map(name => nodesURL + '/' + name)])
})

test('empty and denied node lists never trigger fallback requests', async () => {
  let calls = 0
  const api = workload(async () => {
    if (++calls === 1) return { data: [] }
    throw new Error('forbidden')
  })
  assert.equal((await api.getGPUInfo(7)).length, 0)
  await assert.rejects(api.getGPUInfo(7), /forbidden/)
  assert.equal(calls, 2)
})

// Optional benchmark: same client, legacy and enriched responses over loopback HTTP.
if (process.env.GPU_BENCH === '1') {
  test('GPU list round trips, 512 nodes', async t => {
    const http = require('node:http')
    const axios = require('axios')
    const nodes = Array.from({ length: 512 }, (_, i) => ({ name: 'node-' + i, status: 'Ready' }))
    const summary = nodes.map((node, i) => ({
      ...node, gpu_capacity: i % 4 ? '0' : '8', gpu_allocatable: i % 4 ? '0' : '5',
    }))
    let legacy = false
    let calls = 0
    const server = http.createServer((req, res) => {
      calls++
      const url = new URL(req.url, 'http://localhost')
      let data
      if (url.pathname === nodesURL) {
        data = legacy || !url.searchParams.has('include_gpu') ? nodes : summary
      } else {
        const node = summary[Number(url.pathname.split('-').pop())]
        data = { capacity: { 'nvidia.com/gpu': node.gpu_capacity }, allocatable: { 'nvidia.com/gpu': node.gpu_allocatable } }
      }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ code: 0, data }))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => server.close())
    const client = axios.create({ baseURL: 'http://127.0.0.1:' + server.address().port, proxy: false })
    const api = workload(async (url, options) => (await client.get(url, options)).data)
    const samples = { legacy: [], summary: [] }
    let reference
    for (let i = 0; i < 6; i++) {
      for (const mode of i % 2 ? ['summary', 'legacy'] : ['legacy', 'summary']) {
        legacy = mode === 'legacy'
        calls = 0
        const start = performance.now()
        const rows = await api.getGPUInfo(7)
        const ms = performance.now() - start
        assert.equal(calls, legacy ? nodes.length + 1 : 1)
        assert.equal(rows.length, nodes.length / 4)
        reference ??= rows
        assert.deepEqual(rows, reference)
        if (i > 0) samples[mode].push(ms)
      }
    }
    const median = times => times.sort((a, b) => a - b)[2]
    t.diagnostic(JSON.stringify({ ms: samples, speedup: median(samples.legacy) / median(samples.summary) }))
  })
}
