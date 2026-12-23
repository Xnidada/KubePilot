import type { Details, Install, PodInfo, Target } from '../../api/apps'

export const states: Record<string, [string, string]> = {
  Active: ['运行正常', 'success'],
  Updating: ['发布中', 'processing'],
  Terminating: ['移除中', 'processing'],
  Stopped: ['已暂停', 'default'],
  RolloutPaused: ['更新已暂停', 'warning'],
  Failed: ['发布异常', 'error'],
  Pending: ['等待中', 'warning'],
  Running: ['运行中', 'success'],
  NotReady: ['尚未就绪', 'warning'],
  Succeeded: ['已完成', 'success'],
  Unknown: ['未知', 'default'],
  ContainerCreating: ['创建中', 'processing'],
}
export const accessNames = {
  internal: '仅集群内部',
  node: '通过节点地址访问',
  external: '负载均衡器',
  domain: '通过域名访问',
}
export const capacityPresets = [
  { label: '小型 · 0.5 核 / 512 MiB', cpu: 500, memory: 512 },
  { label: '标准 · 1 核 / 1 GiB', cpu: 1000, memory: 1024 },
  { label: '大型 · 2 核 / 2 GiB', cpu: 2000, memory: 2048 },
]

export interface Finding {
  title: string
  evidence: string
  next: string
  tab: string
  severity: 'error' | 'warning' | 'info'
}
const faults: Record<string, [string, string, string]> = {
  ImagePullBackOff: ['镜像下载失败', '检查镜像名称、版本和仓库凭据。修正镜像后重新发布。', 'update'],
  ErrImagePull: ['无法获取镜像', '核对仓库地址和访问权限，检查镜像版本是否存在。', 'update'],
  InvalidImageName: ['镜像名称无效', '请填写不含 https:// 的镜像地址和版本。', 'update'],
  CrashLoopBackOff: [
    '应用反复退出',
    '检查上一次启动日志、启动命令和环境变量。若新版本引起异常，可回退。',
    'logs',
  ],
  CreateContainerConfigError: ['容器配置不完整', '核对引用的配置文件和敏感变量是否存在。', 'config'],
  OOMKilled: ['内存不足导致进程被终止', '检查内存使用与上限，调整规格并排查程序内存增长。', 'capacity'],
  Unschedulable: ['暂时没有合适的节点', '检查资源请求、可用容量、数据卷所在节点和调度条件。', 'capacity'],
  Pending: ['等待调度或存储', '核对卷绑定状态、配额和可用容量，再检查调度事件。', 'storage'],
  NotReady: ['容器还不能接收请求', '核对监听端口、启动日志和就绪检查路径。', 'logs'],
  Error: ['应用进程异常退出', '查看日志中的退出原因，核对启动参数。', 'logs'],
  Failed: ['实例运行失败', '查看实例事件和启动日志，核对资源限制。', 'logs'],
}
export function podIssue(p: Pick<PodInfo, 'name' | 'status' | 'reason'>): Finding | undefined {
  const code = p.reason && faults[p.reason] ? p.reason : p.status
  const issue = faults[code]
  if (!issue) return undefined
  return {
    title: issue[0],
    evidence: `${p.name} · ${code}`,
    next: issue[1],
    tab: issue[2],
    severity: ['Pending', 'NotReady'].includes(code) || p.status === 'Running' ? 'warning' : 'error',
  }
}

export function findings(app: Details): Finding[] {
  const items: Finding[] = []
  const add = (
    title: string,
    evidence: string,
    next: string,
    tab: string,
    severity: Finding['severity'] = 'warning',
  ) => items.push({ title, evidence, next, tab, severity })
  if (app.status === 'Stopped') {
    add('应用已暂停', '目标实例数为 0，暂停期间无法访问。', '需要提供服务时点击启动。', 'capacity', 'info')
    return items
  }
  if (app.status === 'Failed')
    add(
      '应用发布失败',
      app.reason || '更新未完成',
      '查看异常实例，必要时回退到已验证的版本。',
      'history',
      'error',
    )
  for (const p of app.pods || []) {
    const item = podIssue(p)
    if (item) items.push(item)
  }
  for (const v of app.volumes) {
    if (v.type === 'PVC' && v.status && v.status !== 'Bound')
      add(
        '数据卷尚未可用',
        `${v.name} · ${v.status}`,
        '检查存储供应和容量。部分卷需要等实例调度后才会绑定。',
        'storage',
      )
    if (v.type === 'PVC' && !v.mounts.length)
      add('数据卷未挂载', v.name, '为需要保存数据的目录设置挂载路径。', 'storage', 'error')
  }
  if (app.services?.length === 0)
    add(
      '没有匹配的访问入口',
      '尚无网络服务指向此应用。',
      '如需访问，请添加服务。后台任务可以忽略此项。',
      'network',
    )
  for (const s of app.services || []) {
    if (s.endpoints === 0)
      add('入口没有就绪实例', s.name, '先检查实例就绪状态，再检查选择条件和容器端口。', 'network', 'error')
    if (s.type === 'LoadBalancer' && !s.ports?.some((port) => port.external))
      add('负载均衡器还没有可用地址', s.name, '等待集群分配地址，或联系管理员核对负载均衡组件。', 'network')
    for (const port of s.ports || []) {
      const known = app.containers.flatMap((ct) => ct.ports || [])
      if (known.length && Number(port.target) > 0 && !known.includes(Number(port.target)))
        add(
          '入口与声明的容器端口不一致',
          `${s.name} → ${port.target}，容器声明 ${known.join(', ')}`,
          '请核对程序实际监听的端口，然后调整入口。',
          'network',
        )
    }
  }
  if (app.access === 'domain' && app.domains?.length === 0)
    add('域名尚未绑定', '本次发布要求域名访问。', '检查域名控制器和证书，重新绑定。', 'network', 'error')
  for (const d of app.domains || [])
    if (!d.addresses.length)
      add('域名尚无入口地址', d.host, '检查控制器及域名解析，部分内网入口不会自动报告地址。', 'network')
  if (app.desired > 0 && app.ready === 0 && !items.length)
    add('应用尚未就绪', `0 / ${app.desired}`, '检查启动日志和实例状态。', 'logs')
  return items
}

export function related(app: Details) {
  if (!app.managed) return []
  return Array.from(
    new Set([
      ...(app.services || []).filter((v) => v.managed).map((v) => `services/${v.name}/${v.uid}`),
      ...(app.domains || []).filter((v) => v.managed).map((v) => `ingresses/${v.ingress}/${v.uid}`),
      ...(app.policies || []).filter((v) => v.managed).map((v) => `hpas/${v.name}/${v.uid}`),
    ]),
  )
}
export function contextPrompt(t: Target, name: string, question: string) {
  return `当前集群 ID ${t.cluster}，命名空间 ${t.ns || '待选择'}${name ? '，应用 Deployment/' + name : ''}。${question} 请先只读核实证据，用简明中文回答，涉及变更时先列出影响和回退范围，等我确认。`
}
export function normalize(v: Install, storage: boolean, scale: boolean): Install {
  const copy = { ...v }
  if (!storage) delete copy.storage
  if (!scale || storage) delete copy.scale
  if (copy.access !== 'domain') {
    delete copy.domain
    delete copy.ingressClass
    delete copy.tls
  }
  if (copy.storage?.existing) copy.storage = { mount: copy.storage.mount, existing: copy.storage.existing }
  return copy
}
