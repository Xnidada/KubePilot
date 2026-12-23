export interface CRDResource {
  group: string
  version: string
  kind: string
  name: string
  namespaced: boolean
  verbs: string[]
}

interface CRDGroup {
  group: string
  resources: CRDResource[]
}

export function groupCRDs(crds: CRDResource[]) {
  const index = new Map<string, CRDGroup>()
  let clusterScopedCount = 0
  for (const crd of crds) {
    const group = crd.group || 'core'
    let entry = index.get(group)
    if (!entry) {
      entry = { group, resources: [] }
      index.set(group, entry)
    }
    entry.resources.push(crd)
    if (!crd.namespaced) clusterScopedCount++
  }
  return { groups: Array.from(index.values()), clusterScopedCount }
}

export function filterCRDGroups(groups: CRDGroup[], searchText: string) {
  if (!searchText) return groups
  const query = searchText.toLowerCase()
  return groups.filter(group =>
    group.group.toLowerCase().includes(query) ||
    group.resources.some(resource =>
      resource.kind.toLowerCase().includes(query) || resource.name.toLowerCase().includes(query),
    ),
  )
}
