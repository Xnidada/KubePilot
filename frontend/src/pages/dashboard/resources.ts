import { getClusterOverview, type ClusterOverview } from '../../api/metrics'
import { getDeployments, getPods } from '../../api/workload'

interface DashboardAccess {
  metrics: boolean
  deployments: boolean
  pods: boolean
}

// Cluster metrics and namespace-filtered lists describe different scopes.
// Decide which data the user can see before issuing any requests.
export async function dashboardResources(id: number, access: DashboardAccess): Promise<Partial<ClusterOverview>> {
  if (access.metrics) return (await getClusterOverview(id)).data
  const [deployments, pods] = await Promise.all([
    access.deployments ? getDeployments(id) : undefined,
    access.pods ? getPods(id) : undefined,
  ])
  const counts: Partial<ClusterOverview> = {}
  if (deployments) counts.deployment_count = deployments.data.length
  if (pods) {
    counts.pod_count = pods.data.length
    counts.pod_running = pods.data.filter(p => p.status === 'Running').length
  }
  return counts
}
