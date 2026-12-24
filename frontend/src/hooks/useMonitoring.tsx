import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Alert, Button, Select, Space, Spin, Typography } from 'antd'
import { getNamespaceNames } from '../api/workload'
import { allClusters } from '../pages/apps/scope'
import { useAuthStore } from '../stores/auth'

// A refresh or a new scope makes the previous result unavailable immediately,
// even before the effect cleanup runs. Pass a stable loader or useCallback.
export function useMonitorQuery<T>(
  id: number | undefined,
  load: (id: number) => Promise<T>,
  failure: string,
) {
  const [revision, bump] = useState(0)
  const refresh = useCallback(() => bump(value => value + 1), [])
  const request = useMemo(() => ({ id, load, revision }), [id, load, revision])
  const [result, setResult] = useState<{ request: typeof request; data?: T }>()
  useEffect(() => {
    if (!request.id) return
    let active = true
    request.load(request.id).then(data => {
      if (active) setResult({ request, data })
    }).catch(() => {
      if (active) setResult({ request })
    })
    return () => { active = false }
  }, [request])
  const current = result?.request === request ? result : undefined
  const loading = !!id && !current
  const failed = !!current && current.data == null
  const notice = loading ? <Spin /> : failed ? (
    <Alert type="warning" showIcon message={failure} action={<Button onClick={refresh}>重试</Button>} />
  ) : null
  return { data: current?.data, refresh, loading, failed, notice }
}

const namespaceNames = async (id: number) => (await getNamespaceNames(id)).data || []

export function useMonitorScope(
  resource: 'metrics' | 'nodes' | 'events' | 'operations' | 'cost',
  mode: 'cluster' | 'filter' | 'events' = 'cluster',
) {
  const account = useAuthStore(s => s.user?.id)
  const allowed = useAuthStore(s => s.hasPermission(resource))
  const canListSpaces = useAuthStore(s => s.hasPermission('namespaces'))
  const list = useMonitorQuery(allowed ? account : undefined, allClusters, '无法读取授权环境')
  const [choice, setChoice] = useState<{ id: number; namespace?: string }>()
  const items = list.data || []
  const cluster = choice ? items.find(item => item.id === choice.id) : items[0]
  const wide = cluster?.cluster_wide === true
  const id = wide || mode === 'events' ? cluster?.id : undefined
  const filter = canListSpaces && (mode === 'filter' || (mode === 'events' && !wide))
  const spaces = useMonitorQuery(filter ? id : undefined, namespaceNames, '无法读取命名空间筛选项')
  const names = spaces.data || []
  const namespace = mode === 'events' && !wide && names.length === 1
    ? names[0]
    : names.find(name => name === choice?.namespace)

  let scopeNotice = list.notice
  if (!allowed) {
    scopeNotice = <Alert type="info" showIcon message="当前角色没有此页面的查看权限。" />
  } else if (!list.notice && !cluster) {
    scopeNotice = <Alert type="info" showIcon message="没有可用的授权环境。" />
  } else if (cluster && !wide && mode !== 'events') {
    scopeNotice = (
      <Alert type="info" showIcon message="当前仅授权项目空间，本页需要集群级查看权限。"
        description={resource === 'events' ? '可在“事件告警”中查看已授权空间的事件。' : '请切换到具有集群级授权的环境，或联系管理员核对授权范围。'} />
    )
  }

  function header(title: string, actions?: ReactNode) {
    return (
      <>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
          <Typography.Title level={4} style={{ margin: 0 }}>{title}</Typography.Title>
          <Space wrap>
            {!!items.length && (
              <Select
                aria-label="选择集群" placeholder="选择集群" style={{ width: 220 }}
                value={cluster?.id} onChange={(next: number) => setChoice({ id: next })}
                options={items.map(item => ({
                  value: item.id,
                  label: (item.display_name || item.name) + (item.cluster_wide ? '' : ' · 仅项目空间'),
                }))}
              />
            )}
            {!!id && filter && (
              <Select
                aria-label="筛选命名空间" showSearch style={{ width: 200 }} loading={spaces.loading}
                placeholder={wide ? '所有命名空间' : '全部授权空间'}
                value={namespace} allowClear={wide || names.length > 1}
                options={names.map(value => ({ label: value, value }))}
                onChange={value => setChoice({ id, namespace: value })}
              />
            )}
            {!!id && actions}
          </Space>
        </div>
        {scopeNotice}
        {spaces.failed && spaces.notice}
      </>
    )
  }

  return { id, cluster, wide, namespace, loadingSpaces: spaces.loading, header }
}
