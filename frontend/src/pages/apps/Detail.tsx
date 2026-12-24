import { useCallback, useEffect, useState } from 'react'
import { Alert, Button, Empty, Result, Select, Space, Spin, Steps, Table, Tabs, Tag } from 'antd'
import { ArrowLeftOutlined, ReloadOutlined, MedicineBoxOutlined } from '@ant-design/icons'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuthStore } from '../../stores/auth'
import { inspect, type Details, type PodInfo, type Target } from '../../api/apps'
import { History } from '../../components/DeploymentHistoryModal'
import LogViewer from '../../components/LogViewer'
import { QuickActions, ChangeDialog, type Action, type PanelProps } from './Actions'
import { NetworkPanel, Visit } from './Network'
import { State, Ask, useFeature } from './Shared'
import { browserPort, website, reachHint, findings } from './logic'
import { type Scope, paramsFor, errorText } from './scope'
import { inventoryLabel } from './inventory'

function Instances({ app, t }: PanelProps) {
  const nav = useNavigate()
  const ai = useFeature('aiops', 'aiops', 'execute')
  const canViewPods = useAuthStore(s => s.hasPermission('pods'))
  const [view, set] = useState<{ pod: string; container: string }>()
  const [containers, choose] = useState<Record<string, string>>({})
  if (!app.pods && canViewPods) {
    return (
      <Alert
        type="info"
        showIcon
        message="暂时无法核实哪些实例属于此应用。可到当前空间的 Pod 列表中核对名称和日志。"
        action={<Button onClick={() => nav('/workloads/pods?' + paramsFor(t))}>查看空间 Pod</Button>}
      />
    )
  }
  return (
    <>
      <Table<PodInfo>
        size="small"
        pagination={{ pageSize: 6, hideOnSinglePage: true }}
        dataSource={app.pods || []}
        rowKey="name"
        locale={{ emptyText: app.pods ? '当前没有运行实例' : '无法读取实例，请检查权限' }}
        columns={[
          { title: '实例', dataIndex: 'name', ellipsis: true },
          { title: '状态', render: (_, p) => <State status={p.status} /> },
          { title: '就绪', render: (_, p) => `${p.ready}/${p.total}` },
          { title: '重启', dataIndex: 'restarts' },
          {
            title: '容器与日志',
            render: (_, p) => {
              const container = containers[p.name] || p.containers[0]
              return (
                <Space wrap>
                  {p.containers.length > 1 && (
                    <Select
                      aria-label="查看哪个容器"
                      value={container}
                      options={p.containers.map((value) => ({ value, label: value }))}
                      onChange={(value) => choose((old) => ({ ...old, [p.name]: value }))}
                    />
                  )}
                  <Button size="small" onClick={() => set({ pod: p.name, container })}>
                    查看日志
                  </Button>
                  {ai && (
                    <Button
                      size="small"
                      onClick={() =>
                        nav('/aiops/diagnosis?' + paramsFor(t), {
                          state: { name: p.name, type: 'pod', container, mode: 'logs' },
                        })
                      }
                    >
                      分析日志
                    </Button>
                  )}
                </Space>
              )
            },
          },
        ]}
      />
      {view && (
        <LogViewer
          visible
          onClose={() => set(undefined)}
          clusterId={t.cluster}
          namespace={t.ns}
          podName={view.pod}
          containerName={view.container}
        />
      )}
    </>
  )
}

function Rollout({ app }: { app: Details }) {
  const pods = app.pods?.filter((p) => p.revision === app.revision) || []
  const pulling = pods.some((p) => ['ErrImagePull', 'ImagePullBackOff', 'InvalidImageName'].includes(p.status))
  const started = pods.some((p) => ['Running', 'NotReady', 'CrashLoopBackOff'].includes(p.status))
  const active = app.status === 'Active'
  const endpoint = app.services?.some((s) => s.endpoints !== undefined && s.endpoints > 0)
  const stopped = app.status === 'Stopped'
  if (stopped) return <Alert type="info" showIcon message="应用已暂停，启动后才能接收请求。" />
  const current = active ? (endpoint ? 4 : 3) : started ? 2 : 1
  const broken = pulling || app.status === 'Failed' || (active && app.services?.some((s) => s.endpoints === 0))
  return (
    <section className="kp-panel">
      <div className="kp-row">
        <h3>发布进度</h3>
        <span className="kp-muted">当前版本 {app.revision ? '#' + app.revision : '待生成'}</span>
      </div>
      <Steps
        size="small"
        current={current}
        status={broken ? 'error' : 'process'}
        items={[
          { title: '已提交' },
          { title: '下载镜像', description: pulling ? '下载失败' : undefined },
          { title: '启动与就绪', description: `${app.ready} / ${app.desired} 就绪` },
          {
            title: '入口检查',
            description: endpoint ? '已有就绪后端' : app.services?.length ? '等待后端' : '入口待确认',
          },
          {
            title: '验证访问',
            description:
              app.domains?.length || app.services?.some((s) => s.ports?.some((p) => p.external))
                ? '请从实际网络验证'
                : '查看内部连接说明',
          },
        ]}
      />
    </section>
  )
}

function quickLink(app: Details, t: Target) {
  const domain = app.domains?.[0]
  if (domain) return <Visit address={`${domain.tls ? 'https' : 'http'}://${domain.host}`} link />
  const service = app.services?.find((s) => s.managed) || app.services?.[0]
  const port = service?.ports?.[0]
  if (!port) return <span>暂无访问地址</span>
  return port.external ? (
    <Visit
      key={port.external}
      address={browserPort(port) ? website(port) : port.external}
      link={browserPort(port)}
      managed={
        service?.managed && service.type === 'NodePort' && !website(port).startsWith('https:')
          ? { t, name: app.name, uid: app.uid, serviceUID: service.uid }
          : undefined
      }
    />
  ) : (
    <Space wrap>
      <Tag>集群内部</Tag>
      <Visit address={port.internal} />
    </Space>
  )
}

function Panels({ refreshing, ...props }: PanelProps & { refreshing: boolean }) {
  const { app, t, refresh } = props
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const nav = useNavigate()
  const can = useAuthStore((s) => s.hasPermission)
  const ai = useFeature('aiops', 'aiops', 'execute')
  const backup = useFeature('backup', 'backups', 'create')
  const [action, show] = useState<Action>()
  const [diagnosed, setDiagnosed] = useState(false)
  const issues = findings(app, can('services', 'create'))
  const tab = params.get('tab') || 'overview'
  function go(key: string) {
    if (key === 'update' && can('deployments', 'edit')) {
      show('update')
      return
    }
    const copy = new URLSearchParams(params)
    copy.set('tab', key === 'update' ? 'overview' : key)
    setParams(copy, { replace: true, state: location.state })
  }
  const summary = (
    <div className="kp-stats">
      <div className="kp-stat">
        <small>就绪实例 / 目标</small>
        <strong>
          {app.ready} / {app.desired}
        </strong>
      </div>
      <div className="kp-stat">
        <small>CPU 使用</small>
        <strong>{app.usage ? app.usage.cpu + ' m' : '暂无指标'}</strong>
      </div>
      <div className="kp-stat">
        <small>内存使用</small>
        <strong>{app.usage ? app.usage.memory + ' MiB' : '暂无指标'}</strong>
      </div>
      <div className="kp-stat">
        <small>持久化数据卷</small>
        <strong>{app.volumes.filter((v) => v.type === 'PVC').length}</strong>
      </div>
    </div>
  )
  const diagnostic = (
    <>
      <div className="kp-toolbar">
        <Button
          type="primary"
          icon={<MedicineBoxOutlined />}
          onClick={() => {
            refresh()
            setDiagnosed(true)
          }}
        >
          重新诊断
        </Button>
        {ai && (
          <Button
            onClick={() =>
              nav('/aiops/diagnosis?' + paramsFor(t), {
                state: { name: app.name, type: 'deployment', mode: 'problem' },
              })
            }
          >
            AI 深入分析
          </Button>
        )}
        <Ask
          name={app.name}
          t={t}
          label="排查访问链路"
          question="请依次检查域名、入口、就绪后端、实例和监听端口，解释不可访问的原因和验证方法。"
        />
      </div>
      <p className="kp-muted">
        {diagnosed ? '已请求重新检查。' : ''}
        基础诊断使用实时集群数据。{reachHint(app)}
      </p>
      {issues.map((issue, i) => (
        <Alert
          type={issue.severity}
          key={i}
          showIcon
          message={issue.title}
          description={
            <>
              <div>{issue.evidence}</div>
              {issue.next}
            </>
          }
          action={
            <Button size="small" onClick={() => go(issue.tab)}>
              查看处理入口
            </Button>
          }
        />
      ))}
      {!issues.length && (
        <Alert
          type={app.warnings?.length ? 'info' : 'success'}
          showIcon
          message="已读取的实例和服务信息中未发现常见故障。仍需验证应用业务响应。"
        />
      )}
      <Instances {...props} />
    </>
  )
  return (
    <>
      <div className="kp-title">
        <div>
          <Space wrap>
            <h2>{app.name}</h2>
            <State
              status={
                app.status === 'Updating' && issues.some((v) => v.severity === 'error') ? 'Failed' : app.status
              }
            />
            <Tag>{app.managed ? app.template || '镜像部署' : '已有应用'}</Tag>
          </Space>
          <p>
            创建于 {new Date(app.created).toLocaleString()} ·{' '}
            {app.strategy === 'Recreate' ? '先停后启' : '滚动更新'}
          </p>
        </div>
        <QuickActions app={app} t={t} action={show} />
      </div>
      {app.warnings?.length ? <Alert type="warning" showIcon message={app.warnings.join('。')} /> : null}
      {issues.length > 0 && tab !== 'diagnosis' && app.status !== 'Stopped' && (
        <Alert
          type={issues[0].severity}
          showIcon
          message={issues[0].title}
          description={issues[0].next}
          action={
            <Button
              size="small"
              onClick={() => {
                go('diagnosis')
                refresh()
              }}
            >
              一键诊断
            </Button>
          }
        />
      )}
      <Tabs
        activeKey={tab}
        onChange={go}
        items={[
          {
            key: 'overview',
            label: '概览',
            children: (
              <>
                <div className="kp-summary">
                  <div className="kp-row">
                    {quickLink(app, t)}
                    <Button type="link" onClick={() => go('network')}>
                      {can('services', 'create') || can('services', 'edit') || can('ingresses', 'edit') || can('ingresses', 'create') ? '管理访问' : '查看访问'}
                    </Button>
                  </div>
                </div>
                <Rollout app={app} />
                {summary}
                <div className="kp-panel">
                  {app.containers.map((ct) => (
                    <p key={ct.name}>
                      <strong>{ct.name}</strong>　{ct.image}
                    </p>
                  ))}
                </div>
                <div className="kp-row">
                  <h3>运行实例</h3>
                  <Button
                    icon={<MedicineBoxOutlined />}
                    onClick={() => {
                      go('diagnosis')
                      refresh()
                    }}
                  >
                    一键诊断
                  </Button>
                </div>
                <Instances {...props} />
              </>
            ),
          },
          { key: 'logs', label: '实例与日志', children: <Instances {...props} /> },
          {
            key: 'config',
            label: '环境变量',
            children: (
              <>
                {can('deployments', 'edit') && (
                  <Button type="primary" onClick={() => show('config')}>
                    修改环境变量
                  </Button>
                )}
                {app.containers.map((ct) => (
                  <div key={ct.name} className="kp-panel">
                    <h3>{ct.name}</h3>
                    <Table
                      size="small"
                      rowKey="name"
                      dataSource={ct.env}
                      columns={[
                        { title: '名称', dataIndex: 'name' },
                        { title: '配置来源', dataIndex: 'source' },
                        { title: '值', render: () => '已隐藏' },
                      ]}
                    />
                  </div>
                ))}
              </>
            ),
          },
          { key: 'network', label: '网络与域名', children: <NetworkPanel {...props} /> },
          {
            key: 'storage',
            label: '存储与备份',
            children: (
              <>
                <Alert
                  type="warning"
                  showIcon
                  message="容器重建后，未挂载的文件可能丢失。持久化只能保留挂载目录，不能替代异地备份。"
                  description="本地卷依赖所在节点，节点损坏时可能无法恢复。请核查快照或文件级备份是否覆盖重要目录。"
                />
                <div className="kp-toolbar">
                  {can('deployments', 'edit') && can('pvcs') && can('pods') && app.policies?.length === 0 &&
                    app.desired <= 1 && !app.volumes.some((v) => v.type === 'PVC') && (
                    <Button onClick={() => show('storage')}>挂载已有卷</Button>
                  )}
                  {can('pvcs') && (
                    <Button onClick={() => nav('/storage/pvcs?' + paramsFor(t))}>
                      {can('pvcs', 'create') || can('pvcs', 'edit') ? '管理数据卷' : '查看数据卷'}
                    </Button>
                  )}
                  {backup && (
                    <Button
                      onClick={() => nav('/system/backup?tab=backups', { state: { target: t, app: app.name } })}
                    >
                      备份此项目空间
                    </Button>
                  )}
                </div>
                {app.volumes.length ? (
                  <Table
                    dataSource={app.volumes}
                    rowKey="name"
                    size="small"
                    columns={[
                      { title: '卷名', dataIndex: 'name' },
                      {
                        title: '存储方式',
                        render: (_, v) =>
                          (
                            ({
                              PVC: '持久化',
                              EmptyDir: '临时，实例移除即丢失',
                              HostPath: '节点本地目录',
                            }) as Record<string, string>
                          )[v.type] || v.type,
                      },
                      { title: '目录', render: (_, v) => v.mounts.join('、') || '未挂载' },
                      { title: '申请容量', dataIndex: 'size', render: (value: string) => value || '—' },
                      {
                        title: '存储绑定',
                        dataIndex: 'status',
                        render: (value: string) => (value === 'Bound' ? '已绑定底层卷' : value || '—'),
                      },
                      {
                        title: '存储类型',
                        dataIndex: 'class',
                        render: (value: string, v) => value || (v.type === 'PVC' ? '静态或未指定' : '不适用'),
                      },
                    ]}
                  />
                ) : (
                  <Empty description="没有数据卷" />
                )}
              </>
            ),
          },
          {
            key: 'capacity',
            label: '资源与监控',
            children: (
              <>
                {summary}
                <p className="kp-muted">
                  {app.usage
                    ? `统计包含 ${app.usage.measured} 个可读取指标的实例。1000 m 等于 1 核。`
                    : '暂未获得资源数据，请检查指标服务和查看权限。'}
                </p>
                <div className="kp-toolbar">
                  {can('deployments', 'edit') && <Button onClick={() => show('capacity')}>调整规格</Button>}
                  {can('hpas', 'create') &&
                    app.policies?.length === 0 &&
                    !app.volumes.some((v) => v.type === 'PVC') && (
                      <Button onClick={() => show('autoscale')}>自动扩容</Button>
                    )}
                  <Ask
                    t={t}
                    name={app.name}
                    label="推荐资源规格"
                    question="请结合现有资源用量、重启记录和配额，推荐 CPU 与内存的预留量、上限和扩容范围。"
                  />
                </div>
                {app.policies?.map((p) => (
                  <Alert
                    key={p.uid}
                    message={`自动扩容已启用，实例范围 ${p.min}–${p.max}。调整策略请进入专业模式的 HPA 自动伸缩。`}
                  />
                ))}
                <Table
                  size="small"
                  rowKey="name"
                  dataSource={app.containers}
                  columns={[
                    { title: '容器', dataIndex: 'name' },
                    {
                      title: 'CPU 预留 / 上限（毫核）',
                      render: (_, v) => `${v.requestCPU} / ${v.cpu || '未限制'}`,
                    },
                    {
                      title: '内存预留 / 上限（MiB）',
                      render: (_, v) => `${v.requestMemory} / ${v.memory || '未限制'}`,
                    },
                  ]}
                />
              </>
            ),
          },
          {
            key: 'history',
            label: '发布历史',
            children: (
              <History
                clusterId={t.cluster}
                namespace={t.ns}
                name={app.name}
                onSuccess={refresh}
                active={tab === 'history' && !refreshing}
                refreshKey={`${app.uid}/${app.generation}/${app.revision}`}
              />
            ),
          },
          {
            key: 'diagnosis',
            label: `诊断${issues.length ? ' (' + issues.length + ')' : ''}`,
            children: diagnostic,
          },
        ]}
      />
      {action && <ChangeDialog {...props} action={action} close={() => show(undefined)} />}
    </>
  )
}

export default function Detail({ t, cluster, name }: Scope & { name: string }) {
  const [app, set] = useState<Details>()
  const [failure, fail] = useState('')
  const [rev, bump] = useState(0)
  const [busy, loading] = useState(true)
  const [last, setLast] = useState<Date>()
  const nav = useNavigate()
  const location = useLocation()
  const refresh = useCallback(() => {
    loading(true)
    bump((n) => n + 1)
  }, [])
  const state = location.state as { uid?: string; deployed?: boolean; source?: string } | null
  const backLabel = inventoryLabel(state?.source)
  const clusterId = t.cluster,
    ns = t.ns
  useEffect(() => {
    const target: Target = { cluster: clusterId, ns }
    const controller = new AbortController()
    let timer: number | undefined
    const load = async () => {
      try {
        if (!document.hidden || !timer) {
          const res = await inspect(target, name, controller.signal)
          if (controller.signal.aborted) return
          if (state?.uid && res.data.uid !== state.uid) {
            set(undefined)
            fail('发现同名应用已经重新创建，请返回列表核对。')
            return
          }
          set(res.data)
          fail('')
          setLast(new Date())
          const waiting =
            res.data.status === 'Updating' ||
            (res.data.services?.some((v) => v.endpoints === 0) && res.data.desired > 0)
          timer = window.setTimeout(load, waiting ? 4000 : 30000)
        } else timer = window.setTimeout(load, 10000)
      } catch (e) {
        if (!controller.signal.aborted) fail(errorText(e))
      } finally {
        if (!controller.signal.aborted) loading(false)
      }
    }
    loading(true)
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [clusterId, ns, name, rev, state?.uid])
  return (
    <>
      <div className="kp-row" style={{ marginBottom: 14 }}>
        <Button icon={<ArrowLeftOutlined />} onClick={() => backLabel ? nav(-1) : nav('/apps?' + paramsFor(t))}>
          {backLabel || '我的应用'}
        </Button>
        <Space>
          <span className="kp-muted">{last ? '检查于 ' + last.toLocaleTimeString() : ''}</span>
          <Button loading={busy} icon={<ReloadOutlined />} onClick={refresh}>
            刷新
          </Button>
        </Space>
      </div>
      {failure ? (
        <Result
          status="warning"
          title="未能核实当前应用"
          subTitle={failure}
          extra={<Button onClick={refresh}>重新检查</Button>}
        />
      ) : !app ? (
        <Spin />
      ) : (
        <Panels app={app} t={t} cluster={cluster} refresh={refresh} refreshing={busy} />
      )}
    </>
  )
}
