const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const { parseDeploymentLabels, deploymentLabelRule, editedScheduling } = loadSource('components/deploymentLabels.ts')

test('advanced deployment keeps the empty worker label from the node selector example', () => {
  const value = parseDeploymentLabels('kubernetes.io/os=linux,node-role.kubernetes.io/worker=')
  assert.deepEqual(structuredClone(value), {
    'kubernetes.io/os': 'linux',
    'node-role.kubernetes.io/worker': '',
  })
  assert.deepEqual(structuredClone(parseDeploymentLabels(' role =   ')), { role: '' })
})

test('selector values survive the edit form round trip', () => {
  const original = { 'kubernetes.io/hostname': 'worker-01', 'example.org/ready': '', tier: 'v2.1' }
  const display = Object.entries(original).map(([key, value]) => `${key}=${value}`).join(', ')
  assert.deepEqual(structuredClone(parseDeploymentLabels(display)), original)
  for (const empty of [undefined, '', '  ']) assert.equal(parseDeploymentLabels(empty), undefined)
})

test('malformed or duplicate selectors are rejected without returning partial constraints', () => {
  for (const input of [
    'role', '=worker', '  =worker', 'role=worker=extra', 'role==',
    ',role=worker', 'role=worker,', 'role=worker, ,tier=db',
    'role=worker,invalid', 'role=, role =worker', 'role=worker,role=worker',
  ]) assert.throws(() => parseDeploymentLabels(input), input)
})

test('form validation explains invalid selectors and accepts empty label values', async () => {
  await deploymentLabelRule.validator({}, 'node-role.kubernetes.io/worker=')
  await assert.rejects(deploymentLabelRule.validator({}, 'bad'), /key=value/)
  await assert.rejects(deploymentLabelRule.validator({}, 'zone=a,zone=b'), /zone.*重复/)
})

// The update handler replaces nodeSelector whenever scheduling is present,
// but leaves tolerations untouched when the array is omitted.
test('editing only one scheduling field preserves the other in the serialized update', () => {
  const original = { 'node-role.kubernetes.io/worker': '', zone: 'west' }
  const tolerations = [{ key: 'batch', operator: 'Exists', effect: 'NoSchedule' }]
  const patch = (fields, values) => JSON.parse(JSON.stringify({
    scheduling: editedScheduling(new Set(fields), original, values),
  }))
  const changed = { node_selector: 'zone=east,example.org/ready=', tolerations }
  const expected = { zone: 'east', 'example.org/ready': '' }
  assert.deepEqual(patch(['replicas'], changed), {})
  assert.deepEqual(patch(['tolerations'], changed), { scheduling: { node_selector: original, tolerations } })
  assert.deepEqual(patch(['node_selector'], changed), { scheduling: { node_selector: expected } })
  assert.deepEqual(patch(['node_selector', 'tolerations'], changed), {
    scheduling: { node_selector: expected, tolerations },
  })
  assert.deepEqual(patch(['tolerations'], { tolerations: [] }), { scheduling: { node_selector: original, tolerations: [] } })
  assert.deepEqual(patch(['node_selector'], { node_selector: '' }), { scheduling: {} })
})
