const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const hookRunner = require('./hookRunner.cjs')

test('project creates send the exact selected namespace in both the request and data', async () => {
  const calls = []
  const request = { post: async (url, data, config) => calls.push([url, data.namespace, config.params.ns]) }
  const { createService, createPod } = loadSource('api/workload.ts', { './request': request })
  const { createConfigMap } = loadSource('api/resources.ts', { './request': request })
  for (const fn of [createPod, createService, createConfigMap]) {
    await fn(6, { name: 'sample', namespace: 'team-web' })
  }
  assert.deepEqual(calls, ['pods', 'services', 'configmaps'].map(kind => [
    '/clusters/6/workloads/' + kind, 'team-web', 'team-web',
  ]))
})

const target = loadSource('components/serviceTarget.ts')
test('port numbers stay numeric, named ports stay names and invalid targets are rejected', () => {
  for (const v of ['80', 80, ' 80 ']) assert.equal(target.serviceTarget(v), 80)
  for (const v of ['http', 'web-2', '2http']) assert.equal(target.serviceTarget(v), v)
  for (const v of ['', 0, 65536, 1.5, 'a--b', '-a', 'web-', 'HTTPS', 'invalid_port', 'this-name-is-too-long']) {
    assert.throws(() => target.serviceTarget(v))
  }
})

test('editing the Service preserves the original resource identity, target and node port', async () => {
  const runner = hookRunner()
  let submit, sent
  const Form = { useForm: () => [{ setFieldsValue() {} }], submit() {} }
  const jsx = (type, props) => {
    if (type === Form) submit = props.onFinish
    return { type, props }
  }
  const { default: Modal } = loadSource('components/EditServiceModal.tsx', {
    react: runner.react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    antd: { Form, message: { success() {} } }, '@ant-design/icons': {},
    '../api/workload': { updateService: async (...args) => { sent = args } },
    './serviceTarget': target,
  })
  const initialValues = { uid: 'service-id', resource_version: '37', type: 'NodePort' }
  runner.render(() => Modal({
    visible: true, clusterId: 6, namespace: 'team-web', name: 'web',
    initialValues, onSuccess() {}, onClose() {},
  }))
  for (const port of ['http', '80']) {
    const entry = { name: 'web', port: 8081, target_port: port, node_port: 31081, protocol: 'TCP' }
    await submit({ type: 'NodePort', ports: [entry] })
    assert.deepEqual(structuredClone(sent), [6, 'team-web', 'web', {
      ...initialValues, ports: [{ ...entry, target_port: port === 'http' ? 'http' : 80 }],
    }])
  }
})
