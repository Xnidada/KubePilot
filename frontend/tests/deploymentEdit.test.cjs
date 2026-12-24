const { test } = require('node:test')
const assert = require('node:assert/strict')
const loadSource = require('./loadSource.cjs')
const { parseRollingValue, editedProbe } = loadSource('components/deploymentEdit.ts')

test('rolling update changes distinguish replica counts, percentages and omitted values', () => {
  for (const [input, expected] of [
    [undefined, undefined], ['', undefined], [0, 0], ['0', 0], ['2', 2], [25, 25],
    ['0%', '0%'], ['25%', '25%'], ['100%', '100%'],
  ]) assert.equal(parseRollingValue(input), expected)
  for (const input of [-1, 1.5, '-1%', '2.5%', '1e3', '%', '25%%', '3 pods', NaN, Infinity]) {
    assert.throws(() => parseRollingValue(input), String(input))
  }
})

const timings = {
  initial_delay_seconds: 11, period_seconds: 21, timeout_seconds: 8, success_threshold: 1, failure_threshold: 6,
}

test('a path or port edit keeps the HTTPS scheme, timing and thresholds of both probes', () => {
  for (const kind of ['liveness', 'readiness']) {
    const original = { ...timings, probe_type: 'http', http_get: { path: '/old', port: 8443, scheme: 'HTTPS' } }
    for (const { path, port } of [{ path: '/new', port: 8443 }, { path: '/old', port: 9443 }]) {
      const values = {
        [kind + '_probe_enabled']: true, [kind + '_probe_type']: 'http',
        [kind + '_http_path']: path, [kind + '_http_port']: port,
      }
      const actual = editedProbe(values, kind, structuredClone(original))
      assert.deepEqual(JSON.parse(JSON.stringify(actual)), { ...original, http_get: { ...original.http_get, path, port } })
    }
    assert.equal(editedProbe({ [kind + '_probe_enabled']: false }, kind, original), undefined)
  }
})

test('image edits leave Exec, gRPC and named-port probes intact without an 8080 fallback', () => {
  for (const probe of [
    { probe_type: 'exec', exec: { command: ['/bin/check', 'two words'] } },
    { probe_type: 'grpc' },
    { probe_type: 'http', http_get: { path: '/ready', port: 0, scheme: 'HTTPS' } },
    { probe_type: 'tcp', tcp_socket: { port: 0 } },
  ]) {
    const original = { ...timings, ...probe }
    const values = {
      image: 'app:v2', readiness_probe_enabled: true, readiness_probe_type: probe.probe_type,
      readiness_http_path: probe.http_get?.path, readiness_http_port: probe.http_get?.port,
      readiness_tcp_port: probe.tcp_socket?.port,
    }
    const actual = editedProbe(values, 'readiness', structuredClone(original))
    assert.deepEqual(JSON.parse(JSON.stringify(actual)), original)
  }
})
