import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { message } from 'antd'
import { allClusters, clusterName, paramsFor } from '../pages/apps/scope'
import type { Cluster } from '../api/cluster'
import { getNamespaceNames } from '../api/workload'

const emptySpaces: string[] = []

// Keep the selected target through creation, cancellation and browser history.
// An unavailable explicit target must never fall back to another cluster.
export function useWorkloadScope() {
  const [params, setParams] = useSearchParams()
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [spaces, setSpaces] = useState<{ id: number; names: string[] }>()
  const wanted = Number(params.get('cluster'))
  const current = wanted
    ? clusters.find((c) => c.id === wanted)
    : clusters.length === 1
      ? clusters[0]
      : undefined
  const selectedCluster = current?.id || 0
  const namespaces = spaces?.id === selectedCluster ? spaces.names : emptySpaces
  const selectedNamespace = params.get('ns') || ''
  useEffect(() => {
    let active = true
    allClusters()
      .then((list) => {
        if (active) setClusters(list)
      })
      .catch(() => {
        if (active) message.error('读取集群失败')
      })
    return () => {
      active = false
    }
  }, [])
  useEffect(() => {
    let active = true
    if (selectedCluster)
      getNamespaceNames(selectedCluster)
        .then((res) => {
          if (active) setSpaces({ id: selectedCluster, names: res.data || [] })
        })
        .catch(() => {
          if (active) message.error('读取命名空间失败')
        })
    return () => {
      active = false
    }
  }, [selectedCluster])
  function change(cluster: number, ns: string) {
    setParams(paramsFor({ cluster, ns }), { replace: true })
  }
  return {
    clusters,
    selectedCluster,
    selectedNamespace,
    namespaces,
    label: current ? clusterName(current) : '未选择环境',
    setSelectedCluster: (id: number) => change(id, ''),
    setSelectedNamespace: (ns: string) => change(selectedCluster, ns || ''),
    query: paramsFor({ cluster: selectedCluster, ns: selectedNamespace }),
  }
}
