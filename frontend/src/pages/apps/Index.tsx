import { useEffect, useMemo, useState } from 'react'
import { useLocation, useMatch, useNavigate } from 'react-router-dom'
import { Alert, Button, Card, Empty, Input, Result, Select, Space, Spin, Table, Tag, Typography } from 'antd'
import {
  AppstoreOutlined,
  ArrowRightOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { useAuthStore } from '../../stores/auth'
import { getDeployments, type Deployment } from '../../api/workload'
import { getIngresses, type Ingress } from '../../api/resources'
import { TargetPicker, appPath, errorText, paramsFor, type Scope } from './scope'
import { Credential, State, useFeature, useOptions } from './Shared'
import { inventoryState, type InventoryMode } from './inventory'
import Wizard from './Wizard'
import Detail from './Detail'

function Registry({ t }: Scope) {
  const { data, failure, reload } = useOptions(t)
  const nav = useNavigate()
  if (failure) return <Alert type="error" message={failure} action={<Button onClick={reload}>重试</Button>} />
  if (!data) return <Spin />
  return (
    <>
      <div className="kp-row">
        <p className="kp-muted">选择仓库凭据发布私有镜像。每个凭据只在当前项目空间使用。</p>
        <Credential t={t} kind="registry" after={reload} />
      </div>
      {data.warnings?.map((v) => (
        <Alert key={v} message={v} type="warning" />
      ))}
      <Table
        dataSource={data.registries.map((name) => ({ name }))}
        rowKey="name"
        locale={{ emptyText: '还没有镜像仓库凭据，公共镜像无需配置。' }}
        columns={[
          { title: '仓库凭据', dataIndex: 'name' },
          {
            title: '操作',
            hidden: !data.grants.deployments || !data.grants.services,
            render: (_, row) => (
              <Button
                type="link"
                onClick={() => nav(`/apps/new?${paramsFor(t)}&registry=${encodeURIComponent(row.name)}`)}
              >
                使用此凭据部署
              </Button>
            ),
          },
        ]}
      />
    </>
  )
}

function Inventory({ t, mode }: Scope & { mode: InventoryMode }) {
  const nav = useNavigate()
  const location = useLocation()
  const [items, setItems] = useState<Deployment[]>()
  const [domains, setDomains] = useState<Ingress[]>([])
  const [revision, bump] = useState(0)
  const [failure, fail] = useState('')
  const saved = location.state?.inventory
  const { search, status } = inventoryState(saved, items?.length || 0, mode)
  const scope = paramsFor(t)
  // Freeze the original scope before a detail view remembers its own namespace.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (!params.has('cluster') || !params.has('ns')) {
      nav({ search: '?' + scope }, { replace: true, state: location.state })
    }
  }, [location.search, location.state, nav, scope])
  const canCreate = useAuthStore((s) => s.hasPermission('deployments', 'create'))
  const canRollback = useAuthStore((s) => s.hasPermission('deployments', 'execute'))
  const canManageAccess = useAuthStore((s) => ['create', 'edit'].some(action =>
    s.hasPermission('services', action) || s.hasPermission('ingresses', action)))
  const store = useFeature('appstore')
  useEffect(() => {
    let alive = true
    fail('')
    Promise.all([
      getDeployments(t.cluster, t.ns || undefined),
      mode === 'domains' ? getIngresses(t.cluster, t.ns || undefined) : undefined,
    ])
      .then(([res, ing]) => {
        if (alive) {
          setItems(res.data || [])
          setDomains(ing?.data || [])
        }
      })
      .catch((e) => {
        if (alive) fail(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [t.cluster, t.ns, mode, revision])
  const list = useMemo(
    () =>
      (items || []).filter(
        (v) =>
          (status === 'all' ||
            (status === 'managed'
              ? v.managed
              : status === 'other'
                ? v.status !== 'Active'
                : v.status === status)) &&
          [v.name, v.namespace, ...v.images].join(' ').toLowerCase().includes(search.toLowerCase()),
      ),
    [items, search, status],
  )
  const current = inventoryState(saved, list.length, mode)
  const { page, pageSize } = current
  const change = (patch: Partial<typeof current>) =>
    nav({ search: '?' + scope }, { replace: true, state: { inventory: { ...current, ...patch } } })
  const open = (v: Deployment, tab?: string) =>
    nav(appPath({ ...t, ns: v.namespace }, v.name, tab), { state: { source: mode, uid: v.uid } })
  const actions = (
    <Space wrap>
      {store && <Button onClick={() => nav('/appstore?' + paramsFor(t))}>应用商店</Button>}
      {canCreate && (
        <Button type="primary" icon={<PlusOutlined />} onClick={() => nav('/apps/new?' + paramsFor(t))}>
          部署应用
        </Button>
      )}
    </Space>
  )
  if (failure)
    return (
      <Result
        status="warning"
        title="未能读取应用"
        subTitle={failure}
        extra={<Button onClick={() => bump((v) => v + 1)}>重试</Button>}
      />
    )
  if (!items) return <Spin />
  return (
    <>
      {mode === 'apps' && (
        <div className="kp-stats">
          {(
            [
              ['应用总数', items.length],
              ['运行正常', items.filter((v) => v.status === 'Active').length],
              ['发布中', items.filter((v) => v.status === 'Updating').length],
              [
                '需要关注',
                items.filter((v) => !['Stopped', 'Active', 'Updating', 'Terminating'].includes(v.status))
                  .length,
              ],
              ['已暂停', items.filter((v) => v.status === 'Stopped').length],
            ] as const
          ).map(([name, count]) => (
            <div key={name} className="kp-stat">
              <small>{name}</small>
              <strong>{count}</strong>
            </div>
          ))}
        </div>
      )}
      {mode === 'domains' && (
        <>
          <Table
            size="small"
            dataSource={domains}
            rowKey={(v) => v.namespace + '/' + v.name}
            locale={{ emptyText: canManageAccess ? '没有已绑定的域名。请在下方选择应用并添加域名。' : '没有已绑定的域名。' }}
            columns={[
              { title: '域名', render: (_, v) => v.hosts?.join(', ') || '未指定' },
              { title: '空间', dataIndex: 'namespace' },
              { title: '入口地址', render: (_, v) => v.address || '待分配' },
              { title: '协议', render: (_, v) => (v.tls ? 'HTTPS' : 'HTTP') },
            ]}
          />
          <h3>{canManageAccess ? '选择应用管理入口、域名和证书' : '选择应用查看入口和域名'}</h3>
        </>
      )}
      <div className="kp-row">
        <div className="kp-toolbar">
          <Input
            prefix={<SearchOutlined />}
            placeholder="搜索应用、空间或镜像"
            allowClear
            style={{ width: 240 }}
            value={search}
            onChange={(e) => change({ search: e.target.value, page: 1 })}
          />
          <Select
            aria-label="应用状态"
            style={{ width: 148 }}
            value={status}
            onChange={(v) => change({ status: v, page: 1 })}
            options={[
              { label: '全部应用', value: 'all' },
              { label: '应用中心发布', value: 'managed' },
              { label: '运行正常', value: 'Active' },
              { label: '非运行状态', value: 'other' },
              { label: '已暂停', value: 'Stopped' },
            ]}
          />
          <Button
            aria-label="刷新应用"
            icon={<ReloadOutlined />}
            onClick={() => {
              bump((v) => v + 1)
              change({ page: 1 })
            }}
          >
            刷新
          </Button>
        </div>
        {mode === 'apps' && items.length > 0 && actions}
      </div>
      {!items.length ? (
        <Empty
          description={
            canCreate
              ? store ? '这个空间还没有应用，选择模板或填写镜像开始部署。' : '这个空间还没有应用，点击部署应用开始创建。'
              : '这个范围内没有可见的应用。如需发布，请联系管理员申请权限。'
          }
        >
          {actions}
        </Empty>
      ) : !list.length ? (
        <Empty description="没有符合筛选条件的应用" />
      ) : mode !== 'apps' ? (
        <Table
          dataSource={list}
          pagination={{ current: page, pageSize, onChange: (page, pageSize) => change({ page, pageSize }) }}
          rowKey={(v) => v.namespace + '/' + v.name}
          columns={[
            { title: '应用', dataIndex: 'name' },
            { title: '空间', dataIndex: 'namespace' },
            { title: '当前版本', render: (_, v) => (v.revision ? '#' + v.revision : '待生成') },
            { title: '镜像', ellipsis: true, render: (_, v) => v.images.join(', ') },
            { title: '状态', render: (_, v) => <State status={v.status} /> },
            {
              title: '操作',
              render: (_, v) => (
                <Button type="link" onClick={() => open(v, mode === 'domains' ? 'network' : 'history')}>
                  {mode === 'domains'
                    ? canManageAccess ? '管理访问' : '查看访问'
                    : canRollback ? '发布历史与回退' : '查看发布历史'}
                </Button>
              ),
            },
          ]}
        />
      ) : (
        <>
          <div className="kp-grid">
            {list.slice((page - 1) * pageSize, page * pageSize).map((v) => (
              <Card key={v.namespace + '/' + v.name}>
                <div className="kp-row">
                  <span className="kp-symbol">
                    <AppstoreOutlined />
                  </span>
                  <div className="kp-flex">
                    <div className="kp-item-title">{v.name}</div>
                    <span className="kp-muted">{v.namespace}</span>
                  </div>
                  <State status={v.status} />
                </div>
                <Typography.Text ellipsis={{ tooltip: true }} type="secondary">
                  {v.images.join(' · ')}
                </Typography.Text>
                <div className="kp-row">
                  <span>
                    实例就绪 <strong>{v.ready}</strong>
                  </span>
                  {v.managed ? <Tag color="blue">{v.template || '镜像部署'}</Tag> : <Tag>已有应用</Tag>}
                </div>
                <div className="kp-row kp-meta">
                  <span className="kp-muted">{v.revision ? '版本 #' + v.revision : '版本待生成'}</span>
                  <Space size={4}>
                    {v.status !== 'Active' && v.status !== 'Stopped' && (
                      <Button size="small" onClick={() => open(v, 'diagnosis')}>
                        诊断
                      </Button>
                    )}
                    <Button type="link" onClick={() => open(v)}>
                      查看详情 <ArrowRightOutlined />
                    </Button>
                  </Space>
                </div>
              </Card>
            ))}
          </div>
          {list.length > pageSize && (
            <div className="kp-toolbar">
              <Button disabled={page <= 1} onClick={() => change({ page: page - 1 })}>
                上一页
              </Button>
              第 {page} / {Math.ceil(list.length / pageSize)} 页
              <Button disabled={page * pageSize >= list.length} onClick={() => change({ page: page + 1 })}>
                下一页
              </Button>
            </div>
          )}
        </>
      )}
    </>
  )
}

export default function ApplicationCenter() {
  const route = useLocation().pathname
  const detail = useMatch('/apps/detail/:name')
  const mode =
    route === '/apps/new'
      ? 'new'
      : route === '/apps/domains'
        ? 'domains'
        : route === '/apps/registry'
          ? 'registry'
          : route === '/apps/releases'
            ? 'releases'
            : 'apps'
  const [title, info] = {
    apps: ['我的应用', '查看已授权空间中的应用，检查运行状态、访问入口和最近一次发布。'],
    new: ['部署应用', '填写镜像或使用应用商店模板，预检通过后再确认发布。'],
    domains: ['域名管理', '查看访问地址、配置 HTTPS 并核对域名解析。'],
    registry: ['镜像仓库', '管理拉取私有镜像时使用的凭据。'],
    releases: ['发布记录', '按应用查看历史镜像、变更内容和版本回退范围。'],
  }[mode]
  return (
    <div className={mode === 'new' ? 'kp-apps kp-deploy' : 'kp-apps'}>
      {!detail && (
        <div className="kp-title">
          <div>
            <h2>{title}</h2>
            <p>{info}</p>
          </div>
        </div>
      )}
      <TargetPicker allowAll={!detail && mode !== 'new' && mode !== 'registry'} locked={!!detail}>
        {(scope) =>
          detail ? (
            <Detail key={detail.params.name} {...scope} name={detail.params.name!} />
          ) : mode === 'new' ? (
            <Wizard {...scope} />
          ) : mode === 'registry' ? (
            <Registry {...scope} />
          ) : (
            <Inventory key={mode} {...scope} mode={mode} />
          )
        }
      </TargetPicker>
    </div>
  )
}
