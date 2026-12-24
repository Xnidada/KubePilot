const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')

function diagnosis() {
  const calls = []
  const list = type => async (...args) => {
    calls.push([type, ...args])
    if (type === 'node') return { data: [{ name: 'worker-1' }] }
    const [, namespace] = args
    if (namespace === 'empty') return { data: null }
    return { data: [
      { name: `${type}-other`, namespace: 'unrelated' },
      { name: `${type}-${namespace}`, namespace },
    ] }
  }
  const api = { getPods: list('pod'), getDeployments: list('deployment'), getServices: list('service'), getNodes: list('node') }
  return { calls, ...loadSource('pages/aiops/diagnosisResources.ts', { '../../api/workload': api }) }
}

test('diagnosis only offers supported resources and scopes each request to the selected namespace', async () => {
  const { calls, resourceTypes, diagnosisTarget, loadDiagnosisNames } = diagnosis()
  assert.deepEqual(Array.from(resourceTypes, v => v.value).sort(), ['deployment', 'node', 'pod', 'service'])
  for (const type of ['pod', 'deployment', 'service']) {
    const target = diagnosisTarget('problem', type, 4, 'team')
    assert.deepEqual([...await loadDiagnosisNames(target)], [`${type}-team`])
  }
  const node = diagnosisTarget('problem', 'node', 4, 'team')
  assert.equal(node.namespace, undefined)
  assert.deepEqual([...await loadDiagnosisNames(node)], ['worker-1'])
  assert.deepEqual(calls, [['pod', 4, 'team'], ['deployment', 4, 'team'], ['service', 4, 'team'], ['node', 4]])
})

test('log diagnosis always fetches Pods after switching modes, clusters or namespaces', async () => {
  const { calls, diagnosisTarget, loadDiagnosisNames } = diagnosis()
  const names = async (...args) => Array.from(await loadDiagnosisNames(diagnosisTarget(...args)))
  assert.deepEqual(await names('problem', 'deployment', 1, 'team'), ['deployment-team'])
  assert.deepEqual(await names('logs', 'deployment', 1, 'team'), ['pod-team'])
  assert.deepEqual(await names('logs', 'node', 2, 'qa'), ['pod-qa'])
  assert.deepEqual(await names('logs', undefined, 2, 'empty'), [])
  assert.deepEqual(calls, [['deployment', 1, 'team'], ['pod', 1, 'team'], ['pod', 2, 'qa'], ['pod', 2, 'empty']])
})

test('incomplete or unsupported diagnosis targets do not trigger broad resource lookups', () => {
  const { diagnosisTarget } = diagnosis()
  for (const type of ['pod', 'service', 'deployment']) {
    assert.equal(diagnosisTarget('problem', type, 7, ''), undefined)
    assert.equal(diagnosisTarget('problem', type, 0, 'team'), undefined)
  }
  for (const type of [undefined, 'pvc', 'statefulset', 'other']) {
    assert.equal(diagnosisTarget('problem', type, 7, 'team'), undefined)
  }
  assert.equal(diagnosisTarget('logs', 'node', 7), undefined)
  assert.equal(diagnosisTarget('problem', 'node', 0), undefined)
  assert.equal(diagnosisTarget('problem', 'node', 7).type, 'node')
})
