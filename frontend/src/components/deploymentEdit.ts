import type { ProbeConfig } from '../api/workload'

export function parseRollingValue(value?: string | number) {
  const raw = String(value ?? '').trim()
  if (!raw) return undefined
  if (!/^\d+%?$/.test(raw) || Number(raw.replace('%', '')) > 2147483647) {
    throw new Error('请输入非负整数或百分比，例如 1 或 25%')
  }
  return raw.endsWith('%') ? raw : Number(raw)
}

export const rollingRule = {
  async validator(_: unknown, value?: string | number) {
    parseRollingValue(value)
  },
}

export function readOnlyProbe(probe?: ProbeConfig) {
  if (!probe) return false
  if (probe.probe_type === 'http') return !probe.http_get?.port
  if (probe.probe_type === 'tcp') return !probe.tcp_socket?.port
  return true
}

export function editedProbe(
  values: Record<string, unknown>,
  kind: 'liveness' | 'readiness',
  original?: ProbeConfig,
): ProbeConfig | undefined {
  if (!values[kind + '_probe_enabled']) return
  if (readOnlyProbe(original)) return original
  const type = values[kind + '_probe_type'] || original?.probe_type || 'http'
  const { http_get, tcp_socket, ...timing } = original || {}
  if (type === 'tcp') {
    const port = Number(values[kind + '_tcp_port'] ?? tcp_socket?.port ?? 8080)
    return { ...timing, probe_type: 'tcp', tcp_socket: { port } }
  }
  const path = String(values[kind + '_http_path'] ?? http_get?.path ?? '/')
  const port = Number(values[kind + '_http_port'] ?? http_get?.port ?? 8080)
  return { ...timing, probe_type: 'http', http_get: { ...http_get, path, port } }
}
