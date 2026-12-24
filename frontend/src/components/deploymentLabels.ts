import type { SchedulingConfig, Toleration } from '../api/workload'

// Kubernetes labels may have an empty value. Dropping a "key=" pair from a
// node selector would silently allow scheduling on a different set of nodes.
export function parseDeploymentLabels(input?: string): Record<string, string> | undefined {
  if (!input?.trim()) return undefined
  const entries = new Map<string, string>()
  for (const pair of input.split(',')) {
    const parts = pair.split('=')
    const key = parts[0].trim()
    if (!key || parts.length !== 2) {
      throw new Error('请用英文逗号分隔 key=value，空值请写成 key=')
    }
    if (entries.has(key)) throw new Error(`标签键 ${key} 重复，请只填写一次`)
    entries.set(key, parts[1].trim())
  }
  return Object.fromEntries(entries)
}

export const deploymentLabelRule = {
  async validator(_: unknown, value?: string) {
    parseDeploymentLabels(value)
  },
}

// The update handler replaces the selector whenever scheduling is present,
// but only replaces tolerations when they are explicitly submitted.
export function editedScheduling(
  dirty: ReadonlySet<string>,
  originalSelector: Record<string, string> | undefined,
  values: { node_selector?: string; tolerations?: Toleration[] },
): SchedulingConfig | undefined {
  if (!dirty.has('node_selector') && !dirty.has('tolerations')) return
  return {
    node_selector: dirty.has('node_selector') ? parseDeploymentLabels(values.node_selector) : originalSelector,
    tolerations: dirty.has('tolerations') ? values.tolerations || [] : undefined,
  }
}
