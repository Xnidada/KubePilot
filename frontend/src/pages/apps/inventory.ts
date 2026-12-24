export type InventoryMode = 'apps' | 'domains' | 'releases'

export function inventoryLabel(source: unknown) {
  if (source === 'apps') return '我的应用'
  if (source === 'domains') return '域名管理'
  if (source === 'releases') return '发布记录'
}

export function inventoryState(saved: unknown, total: number, mode: InventoryMode) {
  const state = saved as { search?: string; status?: string; page?: number; pageSize?: number } | null
  const { search, status = 'all', page = 1, pageSize: size = 10 } = state || {}
  const pageSize = mode === 'apps' ? 12 : [10, 20, 50, 100].includes(size) ? size : 10
  return {
    search: typeof search === 'string' ? search : '',
    status: ['all', 'managed', 'other', 'Active', 'Stopped'].includes(status) ? status : 'all',
    page: Number.isInteger(page) ? Math.max(1, Math.min(page, Math.ceil(total / pageSize))) : 1,
    pageSize,
  }
}
