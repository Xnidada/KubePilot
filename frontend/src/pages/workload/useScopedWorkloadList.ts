import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useWorkloadScope } from '../../hooks/useWorkloadScope'
import { useAuthStore } from '../../stores/auth'

export function useScopedWorkloadList<T>(
  resource: string,
  load: (clusterId: number, namespace?: string) => Promise<{ data: T[] }>,
) {
  const scope = useWorkloadScope()
  const { selectedCluster, selectedNamespace } = scope
  const canView = useAuthStore(s => s.hasPermission(resource, 'view'))
  const account = useAuthStore(s => s.user?.id)
  const scopeKey = `${account}/${resource}/${selectedCluster}/${selectedNamespace}/${canView}`
  const target = useMemo(() => ({ scopeKey }), [scopeKey])
  const active = useRef<typeof target>()
  const sequence = useRef(0)
  const [rows, setRows] = useState<T[]>([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const isCurrent = useCallback(() => !!selectedCluster && active.current === target, [selectedCluster, target])

  // Changing the scope invalidates both in-flight reads and old dialog callbacks.
  useLayoutEffect(() => {
    active.current = target
    setRows([])
    setLoading(false)
    setFailed(false)
    return () => {
      active.current = undefined
      sequence.current++
    }
  }, [target])

  const refresh = useCallback(async () => {
    if (!canView || !isCurrent()) return
    const id = ++sequence.current
    setLoading(true)
    try {
      const result = await load(selectedCluster, selectedNamespace || undefined)
      if (id !== sequence.current) return
      setRows(result.data || [])
      setFailed(false)
    } catch {
      if (id !== sequence.current) return
      setRows([])
      setFailed(true)
    } finally {
      if (id === sequence.current) setLoading(false)
    }
  }, [load, selectedCluster, selectedNamespace, canView, isCurrent])

  useEffect(() => { void refresh() }, [refresh])

  const canSelectNamespace = !!selectedCluster && scope.namespaces.length > 0 &&
    (!selectedNamespace || scope.namespaces.includes(selectedNamespace))
  const acceptsNamespace = (ns: string) =>
    isCurrent() && (!selectedNamespace || selectedNamespace === ns) && scope.namespaces.includes(ns)

  const tableLocale = failed ? { emptyText: '列表读取失败，请点击上方「刷新」重试。' } : undefined
  return { ...scope, rows, loading, tableLocale, refresh, scopeKey, isCurrent, canView, canSelectNamespace, acceptsNamespace }
}
