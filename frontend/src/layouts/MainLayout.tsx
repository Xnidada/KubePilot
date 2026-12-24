import { Suspense, useEffect, useMemo, useState, useCallback } from 'react'
import { Outlet, useNavigate, useLocation } from 'react-router-dom'
import { Layout, Menu, Avatar, Drawer, Dropdown, Space, Button, theme, Tooltip, Badge, Segmented } from 'antd'
import {
  DashboardOutlined,
  AppstoreOutlined,
  RocketOutlined,
  ShoppingOutlined,
  GlobalOutlined,
  CloudOutlined,
  HistoryOutlined,
  ClusterOutlined,
  CloudServerOutlined,
  LineChartOutlined,
  SettingOutlined,
  UserOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  DatabaseOutlined,
  RobotOutlined,
  ApiOutlined,
  ControlOutlined,
  GithubOutlined,
  ScheduleOutlined,
  ToolOutlined,
} from '@ant-design/icons'
import type { MenuProps } from 'antd'
import { useAuthStore } from '../stores/auth'
import { listModules } from '../api/modules'
import { useMode, useExpert } from '../stores/mode'
import { useInterval } from '../hooks/useInterval'
import { resolveMenuRoute } from './menuRoute'

const { Header, Sider, Content } = Layout

/** Menu keys owned by feature modules — hidden when the module is disabled. */
const menuModuleMap: Record<string, string> = {
  '/aiops': 'aiops',
  '/aiops/agent': 'aiops',
  '/aiops/changes': 'aiops',
  '/aiops/diagnosis': 'aiops',
  '/aiops/tools': 'aiops',
  '/aiops/memories': 'aiops',
  '/aiops/settings': 'aiops',
  '/scheduler': 'scheduler',
  '/scheduler/tasks': 'scheduler',
  '/scheduler/queues': 'scheduler',
  '/cluster/inspection': 'inspection',
  '/cluster/event-forward': 'eventforward',
  '/system/backup': 'backup',
  '/system/webhooks': 'webhook',
  '/appstore': 'appstore',
}

const dashboardItem = { key: '/dashboard', label: '仪表盘', icon: <DashboardOutlined /> }
const appMenu: MenuProps['items'] = [
  { key: '/apps', label: '我的应用', icon: <AppstoreOutlined /> },
  { key: '/apps/new', label: '部署应用', icon: <RocketOutlined /> },
  { key: '/appstore', label: '应用商店', icon: <ShoppingOutlined /> },
  { key: '/apps/domains', label: '域名管理', icon: <GlobalOutlined /> },
  { key: '/apps/registry', label: '镜像仓库', icon: <CloudOutlined /> },
  { key: '/apps/releases', label: '发布记录', icon: <HistoryOutlined /> },
]
const simpleMenu: MenuProps['items'] = [
  dashboardItem,
  ...appMenu,
  {type:'divider'},
  { key:'/aiops/agent', label:'AI 助手', icon:<RobotOutlined /> },
  { key:'/system/backup', label:'备份与恢复', icon:<DatabaseOutlined /> },
]
const menuItems: MenuProps['items'] = [
  dashboardItem,
  { key:'/apps-center', label:'应用中心', icon:<AppstoreOutlined />, children:appMenu },
  {
    key: '/clusters',
    icon: <ClusterOutlined />,
    label: '集群管理',
  },
  {
    type: 'divider',
  },
  {
    key: '/workloads',
    icon: <CloudServerOutlined />,
    label: '工作负载',
    children: [
      {
        key: '/workloads/deployments',
        label: 'Deployment',
      },
      {
        key: '/workloads/statefulsets',
        label: 'StatefulSet',
      },
      {
        key: '/workloads/daemonsets',
        label: 'DaemonSet',
      },
      {
        key: '/workloads/replicasets',
        label: 'ReplicaSet',
      },
      {
        key: '/workloads/pods',
        label: 'Pod',
      },
      {
        key: '/workloads/jobs',
        label: 'Job',
      },
      {
        key: '/workloads/cronjobs',
        label: 'CronJob',
      },
      {
        key: '/workloads/hpas',
        label: 'HPA 自动伸缩',
      },
    ],
  },
  {
    key: '/network',
    icon: <ApiOutlined />,
    label: '网络',
    children: [
      {
        key: '/workloads/services',
        label: 'Service',
      },
      {
        key: '/workloads/ingresses',
        label: 'Ingress',
      },
      {
        key: '/workloads/gateway-api',
        label: 'Gateway API',
      },
      {
        key: '/workloads/networkpolicies',
        label: 'NetworkPolicy',
      },
    ],
  },
  {
    key: '/storage',
    icon: <DatabaseOutlined />,
    label: '存储',
    children: [
      {
        key: '/storage/storageclasses',
        label: 'StorageClass',
      },
      {
        key: '/storage/pvs',
        label: 'PersistentVolume',
      },
      {
        key: '/storage/pvcs',
        label: 'PVC',
      },
    ],
  },
  {
    key: '/config',
    icon: <ControlOutlined />,
    label: '配置',
    children: [
      {
        key: '/workloads/configmaps',
        label: 'ConfigMap',
      },
      {
        key: '/workloads/secrets',
        label: 'Secret',
      },
      {
        key: '/workloads/namespaces',
        label: '命名空间',
      },
      {
        key: '/workloads/crds',
        label: 'CRD',
      },
    ],
  },
  {
    type: 'divider',
  },
  {
    key: '/monitor-group',
    icon: <LineChartOutlined />,
    label: '监控',
    children: [
      {
        key: '/monitor/dashboard',
        label: '资源监控',
      },
      {
        key: '/monitor/node-pressure',
        label: '节点压力',
      },
      {
        key: '/monitor/cost',
        label: '资源成本',
      },
      {
        key: '/monitor/alerts',
        label: '告警中心',
      },
      {
        key: '/monitor',
        label: '事件告警',
      },
      {
        key: '/ops/events',
        label: '事件时间线',
      },
    ],
  },
  {
    key: '/ops',
    icon: <ToolOutlined />,
    label: '运维',
    children: [
      {
        key: '/cluster/inspection',
        label: '集群巡检',
      },
      {
        key: '/cluster/event-forward',
        label: 'Event 转发',
      },
      {
        key: '/ops/resource-graph',
        label: '资源依赖图',
      },
      {
        key: '/ops/idle-resources',
        label: '闲置资源清理',
      },
      {
        key: '/workloads/env-clone',
        label: '环境克隆',
      },
      {
        key: '/workloads/gpu',
        label: 'GPU 调度',
      },
    ],
  },
  {
    key: '/scheduler',
    icon: <ScheduleOutlined />,
    label: '任务调度',
    children: [
      {
        key: '/scheduler/tasks',
        label: '任务管理',
      },
      {
        key: '/scheduler/queues',
        label: '队列管理',
      },
    ],
  },
  {
    type: 'divider',
  },
  {
    key: '/aiops',
    icon: <RobotOutlined />,
    label: 'AI 智能',
    children: [
      {
        key: '/aiops/agent',
        label: 'AI Agent',
      },
      {
        key: '/aiops/changes',
        label: '变更中心',
      },
      {
        key: '/aiops/diagnosis',
        label: '智能诊断',
      },
      {
        key: '/aiops/tools',
        label: 'AI 工具箱',
      },
      {
        key: '/aiops/memories',
        label: '记忆中心',
      },
      {
        key: '/aiops/settings',
        label: 'AI 设置',
      },
    ],
  },
  {
    key: '/system',
    icon: <SettingOutlined />,
    label: '系统',
    children: [
      {
        key: '/system/users',
        label: '用户管理',
      },
      {
        key: '/system/user-groups',
        label: '用户组管理',
      },
      {
        key: '/system/roles',
        label: '角色管理',
      },
      {
        key: '/system/2fa',
        label: '两步验证',
      },
      {
        key: '/system/backup',
        label: '备份管理',
      },
      {
        key: '/system/webhooks',
        label: 'Webhook 通知',
      },
      {
        key: '/system/sso',
        label: 'SSO 配置',
      },
      {
        key: '/system/modules',
        label: '功能模块',
      },
      {
        key: '/system/login-logs',
        label: '登入日志',
      },
    ],
  },
]

const menuPermissionMap: Record<string, { resource: string; action: string }> = {
  '/apps': {resource:'deployments', action:'view'},
  '/apps/new': {resource:'deployments', action:'create'},
  '/appstore': {resource:'appstore', action:'view'},
  '/apps/domains': {resource:'ingresses', action:'view'},
  '/apps/registry': {resource:'secrets', action:'view'},
  '/apps/releases': {resource:'deployments', action:'view'},
  '/clusters': { resource: 'clusters', action: 'view' },
  '/workloads/deployments': { resource: 'deployments', action: 'view' },
  '/workloads/statefulsets': { resource: 'statefulsets', action: 'view' },
  '/workloads/daemonsets': { resource: 'daemonsets', action: 'view' },
  '/workloads/replicasets': { resource: 'replicasets', action: 'view' },
  '/workloads/pods': { resource: 'pods', action: 'view' },
  '/workloads/jobs': { resource: 'jobs', action: 'view' },
  '/workloads/cronjobs': { resource: 'cronjobs', action: 'view' },
  '/workloads/hpas': { resource: 'hpas', action: 'view' },
  '/workloads/services': { resource: 'services', action: 'view' },
  '/workloads/ingresses': { resource: 'ingresses', action: 'view' },
  '/workloads/gateway-api': { resource: 'custom_resources', action: 'view' },
  '/workloads/networkpolicies': { resource: 'networkpolicies', action: 'view' },
  '/storage/storageclasses': { resource: 'storageclasses', action: 'view' },
  '/storage/pvs': { resource: 'pvs', action: 'view' },
  '/storage/pvcs': { resource: 'pvcs', action: 'view' },
  '/workloads/configmaps': { resource: 'configmaps', action: 'view' },
  '/workloads/secrets': { resource: 'secrets', action: 'view' },
  '/workloads/namespaces': { resource: 'namespaces', action: 'view' },
  '/workloads/crds': { resource: 'crds', action: 'view' },
  '/monitor/dashboard': { resource: 'metrics', action: 'view' },
  '/monitor/node-pressure': { resource: 'nodes', action: 'view' },
  '/monitor/cost': { resource: 'cost', action: 'view' },
  '/monitor/alerts': { resource: 'alerts', action: 'view' },
  '/monitor': { resource: 'events', action: 'view' },
  '/ops/events': { resource: 'events', action: 'view' },
  '/ops/resource-graph': { resource: 'operations', action: 'view' },
  '/ops/idle-resources': { resource: 'operations', action: 'view' },
  '/workloads/env-clone': { resource: 'namespaces', action: 'execute' },
  '/workloads/gpu': { resource: 'nodes', action: 'view' },
  '/system/users': { resource: 'users', action: 'view' },
  '/system/user-groups': { resource: 'user_groups', action: 'view' },
  '/system/roles': { resource: 'roles', action: 'view' },
  '/system/backup': { resource: 'backups', action: 'view' },
  '/system/webhooks': { resource: 'webhooks', action: 'view' },
  '/system/sso': { resource: 'users', action: 'admin' },
  '/system/login-logs': { resource: 'login_logs', action: 'view' },
  // 浏览 AI 页面只需 view；实际对话/诊断等 API 仍校验 execute
  '/aiops/agent': { resource: 'aiops', action: 'view' },
  '/aiops/changes': { resource: 'aiops', action: 'execute' },
  '/aiops/diagnosis': { resource: 'aiops', action: 'view' },
  '/aiops/tools': { resource: 'aiops', action: 'view' },
  '/aiops/memories': { resource: 'aiops', action: 'view' },
  '/aiops/settings': { resource: 'aiops_config', action: 'view' },
  '/scheduler': { resource: 'scheduler', action: 'view' },
  '/cluster/inspection': { resource: 'inspection', action: 'view' },
  '/cluster/event-forward': { resource: 'event_forward', action: 'view' },
}

const MainLayout: React.FC = () => {
  const [collapsed, setCollapsed] = useState(false)
  const [compact, setCompact] = useState(() => window.innerWidth <= 760)
  const [drawerOpen, setDrawerOpen] = useState(false)
  useEffect(() => {
    if (!window.matchMedia) return
    const media = window.matchMedia('(max-width: 760px)')
    const resize = () => {
      setCompact(media.matches)
      setDrawerOpen(false)
    }
    resize()
    media.addEventListener('change', resize)
    return () => media.removeEventListener('change', resize)
  }, [])
  const expert = useExpert()
  const toggle = useMode(s => s.toggle)
  const [enabledModules, setEnabledModules] = useState<Set<string> | null>(null)
  const [unhealthyCount, setUnhealthyCount] = useState(0)
  const [warnedCount, setWarnedCount] = useState(0)
  const navigate = useNavigate()
  const location = useLocation()
  const { user, logout, hasPermission } = useAuthStore()
  const { token: { colorBgContainer, borderRadiusLG } } = theme.useToken()

  const refreshModuleMeta = useCallback(async () => {
    try {
      const res = await listModules()
      const list = res.data || []
      setEnabledModules(new Set(list.filter((m) => m.enabled).map((m) => m.name)))
      const enabled = list.filter((m) => m.enabled)
      setUnhealthyCount(enabled.filter((m) => !m.healthy).length)
      setWarnedCount(enabled.filter((m) => m.healthy && typeof m.details?.health_warning === 'string').length)
    } catch {
      setEnabledModules(null) // fail open: show all module menus
    }
  }, [])

  useEffect(() => {
    refreshModuleMeta()
  }, [user?.id, refreshModuleMeta])

  useInterval(refreshModuleMeta, 20000, !!user)

  const visibleMenuItems = useMemo(() => {
    const healthBadge = (unhealthy: number, warned: number) => (
      unhealthy > 0
        ? <Badge count={unhealthy} size="small" overflowCount={9} />
        : warned > 0
          ? <Badge status="warning" />
          : null
    )
    const moduleEnabled = (key: string) => {
      if (!enabledModules) return true
      const mod = menuModuleMap[key]
      if (!mod) return true
      return enabledModules.has(mod)
    }
    const filterItems = (items: MenuProps['items']): MenuProps['items'] => {
      if (!items) return items
      return items
        .map(item => {
          if (!item || item.type === 'divider') return item
          const key = 'key' in item ? String(item.key || '') : ''
          if (!moduleEnabled(key)) return null
          const children = 'children' in item ? item.children : undefined
          let next: typeof item = item
          if (children) {
            const filteredChildren = filterItems(children)
            if (!filteredChildren || filteredChildren.length === 0) return null
            next = { ...item, children: filteredChildren }
          }
          const required = menuPermissionMap[key]
          if (required && !hasPermission(required.resource, required.action)) return null

          const badge = healthBadge(unhealthyCount, warnedCount)
          if (badge && key === '/system/modules') {
            next = { ...next, label: <span>功能模块 {badge}</span> }
          } else if (badge && key === '/system') {
            next = { ...next, label: <span>系统 {badge}</span> }
          }
          return next
        })
        .filter(Boolean) as MenuProps['items']
    }
    const visible = filterItems(expert ? menuItems : simpleMenu)
    // 整组入口被隐藏后，去掉相邻或悬空的分隔线。
    return visible?.filter((item, i, items) => item?.type !== 'divider' || (
      i > 0 && items[i - 1]?.type !== 'divider' && items.slice(i + 1).some(next => next?.type !== 'divider')
    ))
  }, [expert, hasPermission, user, enabledModules, unhealthyCount, warnedCount])

  const handleMenuClick: MenuProps['onClick'] = ({ key }) => {
    setDrawerOpen(false)
    if (key.startsWith('/apps') || key === '/appstore') {
      const params = new URLSearchParams(location.search)
      const saved = new URLSearchParams(sessionStorage.getItem('kp-target-' + user?.id) || '')
      const selected = params.has('cluster') ? params : saved
      const cluster = selected.get('cluster')
      if (cluster) {
        navigate(key + '?' + new URLSearchParams({cluster, ns: selected.get('ns') || ''}))
        return
      }
    }
    navigate(key)
  }

  const handleLogout = () => {
    logout()
    navigate('/login')
  }

  const userMenu: MenuProps['items'] = [
    {
      key: 'profile',
      icon: <UserOutlined />,
      label: '个人中心',
      onClick: () => navigate('/profile'),
    },
    {
      type: 'divider',
    },
    {
      key: 'logout',
      icon: <LogoutOutlined />,
      label: '退出登录',
      onClick: handleLogout,
    },
  ]

  const { selectedKeys, openKeys: routeGroups } = resolveMenuRoute(visibleMenuItems, location.pathname)
  const [openKeys, setOpenKeys] = useState(routeGroups)
  const selectedKey = selectedKeys[0]
  const visibleOpenKeys = openKeys.filter(key =>
    visibleMenuItems?.some(item => item && 'children' in item && item.children?.length && item.key === key)
  )

  // 模块健康状态会定时刷新，仅在导航或当前菜单可见性变化时自动展开。
  useEffect(() => {
    if (!expert) {
      setOpenKeys([])
    } else if (selectedKey) {
      setOpenKeys(previous => [...new Set([...previous, ...routeGroups])])
    }
  }, [expert, location.pathname, selectedKey])

  const popup = !compact && collapsed
  const navigation = (
    <Menu
      key={`${expert ? 'expert' : 'simple'}-${popup ? 'popup' : 'inline'}`}
      theme="dark"
      mode="inline"
      selectedKeys={selectedKeys}
      openKeys={popup ? undefined : visibleOpenKeys}
      onOpenChange={popup ? undefined : setOpenKeys}
      items={visibleMenuItems}
      onClick={handleMenuClick}
    />
  )
  return (
    <Layout className="kp-layout" style={{ minHeight: '100vh' }}>
      {compact ? (
        <Drawer
          title="KubePilot"
          placement="left"
          width={248}
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          styles={{ body: { padding: 0, background: '#001529' } }}
        >
          {navigation}
        </Drawer>
      ) : (
        <Sider
          trigger={null}
          collapsible
          collapsed={collapsed}
          style={{ overflow: 'auto', height: '100vh', position: 'fixed', inset: '0 auto 0 0', background: '#001529' }}
        >
          <div className="kp-brand" style={{ fontSize: collapsed ? 16 : 20 }}>
            {collapsed ? 'KP' : 'KubePilot'}
          </div>
          {navigation}
        </Sider>
      )}
      <Layout style={{ marginLeft: compact ? 0 : collapsed ? 80 : 200, transition: compact ? undefined : 'margin-left 0.2s' }}>
        <Header className="kp-header"
          style={{
            padding: compact ? '0 8px' : '0 24px',
            background: colorBgContainer,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            boxShadow: '0 1px 4px rgba(0,0,0,0.08)',
            position: 'sticky',
            top: 0,
            zIndex: 10,
          }}
        >
          <Button
            type="text"
            aria-label={compact ? '打开导航' : collapsed ? '展开导航' : '收起导航'}
            aria-expanded={compact ? drawerOpen : !collapsed}
            icon={compact || collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            onClick={() => compact ? setDrawerOpen(true) : setCollapsed(!collapsed)}
            style={{ fontSize: 16, width: 48, height: 48 }}
          />
          <Space size={compact ? 6 : "middle"}>
            {hasPermission('deployments') && <Segmented value={expert ? 'expert' : 'simple'}
              options={[{label:'简洁模式',value:'simple'}, {label:'专业模式',value:'expert'}]}
              onChange={mode => {
                toggle(mode === 'expert')
                if (mode === 'simple' && (!selectedKey || !simpleMenu.some(item => item?.key === selectedKey))) {
                  navigate('/dashboard')
                }
              }} />}
            {!compact && <Tooltip title="GitHub">
              <Button
                type="text"
                icon={<GithubOutlined />}
                className="kp-github" href="https://github.com/Xnidada/KubePilot"
                target="_blank"
                style={{ fontSize: 18 }}
              />
            </Tooltip>}
            <Dropdown menu={{ items: userMenu }} placement="bottomRight">
              <Space style={{ cursor: 'pointer' }}>
                <Avatar icon={<UserOutlined />} />
                {!compact && <span className="kp-username">{user?.real_name || user?.username || 'Admin'}</span>}
              </Space>
            </Dropdown>
          </Space>
        </Header>
        <Content
          style={{
            margin: compact ? 8 : 24,
            padding: compact ? 12 : 24,
            minWidth: 0,
            background: colorBgContainer,
            borderRadius: borderRadiusLG,
            minHeight: 280,
          }}
        >
          <Suspense fallback={<div role="status">正在加载页面…</div>}>
            <Outlet context={{ enabledModules }} />
          </Suspense>
        </Content>
      </Layout>
    </Layout>
  )
}

export default MainLayout
