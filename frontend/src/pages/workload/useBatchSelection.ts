import { useLayoutEffect, useMemo, useRef, useState, type Key } from 'react'

interface WorkloadRow {
  name: string
  namespace: string
  uid?: string
}

export const workloadRowKey = (row: WorkloadRow) => `${row.namespace}/${row.name}`

export function useBatchSelection<T extends WorkloadRow>(
  rows: T[], clusterId: number, namespace: string, loading: boolean,
) {
  const scope = `${clusterId}/${namespace}`
  const [searchText, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [checked, setChecked] = useState<{ scope: string; rows: T[] }>({ scope, rows: [] })

  const dataSource = useMemo(() => rows.filter(row =>
    (!namespace || row.namespace === namespace) && row.name.includes(searchText)
  ), [rows, namespace, searchText])
  const current = Math.min(page, Math.max(1, Math.ceil(dataSource.length / pageSize)))
  const visible = useMemo(() => {
    const pageRows = dataSource.slice((current - 1) * pageSize, current * pageSize)
    return new Map(pageRows.map(row => [workloadRowKey(row), row]))
  }, [dataSource, current, pageSize])

  const selection = useMemo(() => {
    const retained = checked.scope === scope ? checked.rows.filter(row => {
      const latest = visible.get(workloadRowKey(row))
      return latest && latest.uid === row.uid
    }) : []
    return { rows: retained, keys: retained.map(workloadRowKey), loading }
  }, [checked, scope, visible, loading])

  // 静态确认框可能跨过翻页、轮询或卸载。只允许确认时仍然有效的那次选择。
  const latestSelection = useRef<typeof selection | null>(null)
  useLayoutEffect(() => {
    latestSelection.current = selection
    if (checked.scope !== scope || selection.rows.length !== checked.rows.length) {
      setChecked({ scope, rows: selection.rows })
    }
    if (checked.scope !== scope) setPage(1)
    else if (page !== current) setPage(current)
    return () => { latestSelection.current = null }
  }, [selection, checked, scope, page, current])

  return {
    searchText,
    setSearchText(value: string) {
      setSearch(value)
      setPage(1)
    },
    dataSource,
    pagination: {
      current,
      pageSize,
      onChange(next: number, size: number) {
        setPage(next)
        setPageSize(size)
      },
    },
    selectedRows: selection.rows,
    selectedRowKeys: selection.keys,
    setSelectedRowKeys(keys: Key[]) {
      const selected = new Set(keys)
      setChecked({ scope, rows: [...visible.values()].filter(row => selected.has(workloadRowKey(row))) })
    },
    isSelectionCurrent: () => !!clusterId && !selection.loading && selection.keys.length > 0 &&
      latestSelection.current === selection,
  }
}
