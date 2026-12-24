import type { MenuProps } from 'antd'

type MenuRoute = { selectedKeys: string[]; openKeys: string[] }

function menuKeyForPath(pathname: string) {
  const path = pathname.replace(/\/+$/, '')
  if (/^\/apps\/detail\/[^/]+$/.test(path)) return '/apps'
  if (/^\/clusters\/[^/]+$/.test(path)) return '/clusters'
  if (path === '/workloads/deployments/create') return '/workloads/deployments'
  return path
}

export function resolveMenuRoute(items: MenuProps['items'], pathname: string): MenuRoute {
  const target = menuKeyForPath(pathname)

  function find(nodes: MenuProps['items'], parents: string[]): MenuRoute | undefined {
    for (const item of nodes ?? []) {
      if (!item || item.type === 'divider') continue
      const key = String(item.key ?? '')
      if ('children' in item && item.children) {
        const match = find(item.children, key ? [...parents, key] : parents)
        if (match) return match
      } else if (key && key === target) {
        return { selectedKeys: [key], openKeys: parents }
      }
    }
  }

  return find(items, []) ?? { selectedKeys: [], openKeys: [] }
}
