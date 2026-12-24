import { getPods, getDeployments, getServices, getNodes } from '../../api/workload'

// Match the resource descriptions supported by getResourceDescribeInfo.
export const resourceTypes = [
  { label: 'Pod', value: 'pod' },
  { label: 'Deployment', value: 'deployment' },
  { label: 'Service', value: 'service' },
  { label: 'Node', value: 'node' },
]

export function diagnosisTarget(mode: string, resourceType?: string, clusterId?: number, namespace?: string) {
  if (!clusterId) return
  const type = mode === 'logs' ? 'pod' : resourceType
  if (type === 'node') return { type, clusterId, namespace: undefined } as const
  if (!namespace || (type !== 'pod' && type !== 'deployment' && type !== 'service')) return
  return { type, clusterId, namespace } as const
}

export async function loadDiagnosisNames(target: NonNullable<ReturnType<typeof diagnosisTarget>>) {
  const { type, clusterId, namespace } = target
  if (type === 'node') return ((await getNodes(clusterId)).data || []).map((node) => node.name)
  const list = { pod: getPods, deployment: getDeployments, service: getServices }[type]
  const { data } = await list(clusterId, namespace)
  return (data || []).filter((item) => item.namespace === namespace).map((item) => item.name)
}
