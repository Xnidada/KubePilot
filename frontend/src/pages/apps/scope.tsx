import { useState, useEffect, type ReactNode } from 'react'
import { Alert, Button, Empty, Select, Space, Spin, Tag } from 'antd'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { getClusterList, type Cluster } from '../../api/cluster'
import { getNamespaceNames } from '../../api/workload'
import { useAuthStore } from '../../stores/auth'
import type { Target } from '../../api/apps'
import './apps.css'

export const envName = (cluster?: Cluster) =>
  cluster?.environment === 'development' ? '开发' : cluster?.environment === 'staging' ? '预发' : '生产'
export const clusterName = (cluster: Cluster) => `${cluster.display_name || cluster.name} · ${envName(cluster)}`
export const paramsFor = (t: Target) => new URLSearchParams({ cluster: String(t.cluster), ns: t.ns }).toString()
export const appPath = (t: Target, name: string, tab = 'overview') =>
  `/apps/detail/${encodeURIComponent(name)}?${paramsFor(t)}&tab=${tab}`
export const errorText = (error: unknown) => {
  const e = error as { response?: { data?: { message?: string }; status?: number }; message?: string }
  const description = e?.response?.data?.message || e?.message
  if (description && /[\u4e00-\u9fa5]/.test(description)) return description
  if (e?.response?.status === 403) return '请联系管理员核对角色和空间授权'
  if (e?.response?.status === 404) return '资源不存在，可能已被移除。请刷新后确认'
  return '未能确认结果，请检查网络并刷新核对，避免重复提交'
}

export async function allClusters() {
  const first = await getClusterList(1, 100)
  const items = [...(first.data || [])]
  for (let page = 2; page <= Math.ceil(first.total / 100); page++) {
    const next = await getClusterList(page, 100)
    items.push(...(next.data || []))
  }
  return items
}

export function Environment({ cluster, ns }: { cluster: Cluster; ns: string }) {
  return (
    <Space wrap>
      <Tag color={envName(cluster) === '生产' ? 'red' : 'blue'}>{envName(cluster)}环境</Tag>
      <strong>{cluster.display_name || cluster.name}</strong> / {ns || '全部授权空间'}
    </Space>
  )
}

export interface Scope {
  t: Target
  cluster: Cluster
}
export function TargetPicker({
  children,
  allowAll = false,
  locked = false,
}: {
  children: (scope: Scope) => ReactNode
  allowAll?: boolean
  locked?: boolean
}) {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const user = useAuthStore((s) => s.user)
  const canCreate = useAuthStore((s) => s.hasPermission('clusters', 'create'))
  const nav = useNavigate()
  const [clusters, setClusters] = useState<Cluster[]>()
  const [spaces, setSpaces] = useState<{ id: number; names: string[] }>()
  const [failure, setFailure] = useState('')
  const [reload, setReload] = useState(0)
  const key = `kp-target-${user?.id}`
  const previous = new URLSearchParams(locked ? '' : sessionStorage.getItem(key) || '')
  const id = Number(params.get('cluster') ?? previous.get('cluster'))
  const cluster =
    clusters?.find((c) => c.id === id) ?? (!id && !locked && clusters?.length === 1 ? clusters[0] : undefined)
  const requested = params.get('ns') ?? (params.has('cluster') ? '' : previous.get('ns')) ?? ''
  const names = spaces?.id === cluster?.id ? spaces?.names : undefined
  const ns = requested || (!locked && !allowAll && names?.length === 1 ? names[0] : '')
  const valid = !!names?.length && (ns ? names.includes(ns) : allowAll)
  useEffect(() => {
    let alive = true
    setFailure('')
    allClusters()
      .then((list) => {
        if (alive) setClusters(list)
      })
      .catch((e) => {
        if (alive) setFailure(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [reload, key])
  useEffect(() => {
    if (!cluster) return
    let alive = true
    setFailure('')
    setSpaces(undefined)
    getNamespaceNames(cluster.id)
      .then((res) => {
        if (alive) setSpaces({ id: cluster.id, names: (res.data || []).sort() })
      })
      .catch((e) => {
        if (alive) setFailure(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [cluster])
  useEffect(() => {
    if (cluster && valid) sessionStorage.setItem(key, paramsFor({ cluster: cluster.id, ns }))
  }, [cluster, ns, valid, key])
  function select(next: number, space: string) {
    const copy = new URLSearchParams(params)
    copy.set('cluster', String(next))
    copy.set('ns', space)
    if (next !== cluster?.id || space !== ns) copy.delete('registry')
    setParams(copy, { replace: true, state: location.state })
  }
  if (failure)
    return (
      <Alert
        type="error"
        showIcon
        message={failure}
        action={<Button onClick={() => setReload((x) => x + 1)}>重新连接</Button>}
      />
    )
  if (!clusters)
    return (
      <Spin tip="读取授权环境">
        <div style={{ height: 120 }} />
      </Spin>
    )
  if (!clusters.length)
    return (
      <Empty
        description={
          canCreate
            ? '还没有接入集群，接入后就可以发布应用。'
            : '还没有可用环境，请联系管理员为你授权集群和命名空间。'
        }
      >
        {canCreate && (
          <Button type="primary" onClick={() => nav('/clusters')}>
            接入集群
          </Button>
        )}
      </Empty>
    )
  if (locked && (!cluster || !requested || (names && !valid)))
    return (
      <Alert
        type="warning"
        message="找不到原环境或当前账号无权访问，已停止加载。"
        action={<Button onClick={() => nav('/apps?cluster=0&ns=')}>重新选择</Button>}
      />
    )
  return (
    <>
      <div className="kp-scope">
        {locked && cluster ? (
          <Environment cluster={cluster} ns={ns} />
        ) : (
          <div className="kp-targets">
            <div className="kp-target">
              <span>运行环境</span>
              <Select
                aria-label="运行环境"
                showSearch
                optionFilterProp="label"
                placeholder="选择集群"
                value={cluster?.id}
                options={clusters.map((x) => ({ value: x.id, label: clusterName(x) }))}
                onChange={(v) => select(v, '')}
              />
            </div>
            <div className="kp-target">
              <span>项目空间</span>
              <Select
                aria-label="项目空间"
                placeholder="选择命名空间"
                showSearch
                optionFilterProp="label"
                loading={!!cluster && !names}
                disabled={!cluster}
                value={ns || (allowAll ? '' : undefined)}
                options={[
                  ...(allowAll ? [{ value: '', label: '全部授权空间' }] : []),
                  ...(names || []).map((v) => ({ label: v, value: v })),
                ]}
                onChange={(v) => cluster && select(cluster.id, v)}
              />
            </div>
            {cluster && envName(cluster) === '生产' && <Tag color="red">生产环境</Tag>}
          </div>
        )}
        {cluster && cluster.status !== 'connected' && <Tag color="warning">连接状态待核实</Tag>}
      </div>
      {!cluster ? (
        <Empty description="请选择这次要操作的运行环境。" />
      ) : !names ? (
        <Spin />
      ) : !valid ? (
        <Alert
          type="info"
          showIcon
          message={
            !names.length
              ? '没有可用空间，请联系管理员授权。'
              : requested
                ? '原空间已不可用，请重新选择。'
                : '请选择应用所在的项目空间。资源和访问权限会按空间隔离。'
          }
        />
      ) : (
        <section key={paramsFor({ cluster: cluster.id, ns })}>
          {children({ cluster, t: { cluster: cluster.id, ns } })}
        </section>
      )}
    </>
  )
}
