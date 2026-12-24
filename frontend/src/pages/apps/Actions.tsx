import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Spin, Tag, message } from 'antd'
import { useAuthStore } from '../../stores/auth'
import {
  addScale,
  remove,
  update,
  type Details,
  type Update,
  type Variable,
  type ScalePolicy,
} from '../../api/apps'
import { scaleDeployment } from '../../api/workload'
import { Environment, paramsFor, errorText, type Scope } from './scope'
import { canUninstall, related } from './logic'
import {
  ClaimNotice,
  Ask,
  CapacityFields,
  Variables,
  ScaleFields,
  choices,
  required,
  useOptions,
} from './Shared'

export type Action =
  | 'update'
  | 'restart'
  | 'scale'
  | 'capacity'
  | 'config'
  | 'autoscale'
  | 'storage'
  | 'uninstall'
export interface PanelProps extends Scope {
  app: Details
  refresh: () => void
}
const titles: Record<Action, string> = {
  update: '更新版本',
  restart: '重启应用',
  scale: '调整实例数',
  capacity: '调整资源规格',
  config: '修改环境变量',
  autoscale: '启用自动扩容',
  storage: '挂载数据卷',
  uninstall: '卸载应用',
}

export function ChangeDialog({
  action,
  t,
  cluster,
  app: latest,
  refresh,
  close,
}: PanelProps & { action: Action; close: () => void }) {
  // Freeze the target while a confirmation dialog is open. Background
  // polling must not silently approve a newer generation or a replacement.
  const [app] = useState(latest)
  const nav = useNavigate()
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const [problem, fail] = useState('')
  const target = Form.useWatch('container', form) || app.containers[0].name
  const ct = app.containers.find((v) => v.name === target) || app.containers[0]
  const chosenClaim = Form.useWatch(['storage', 'existing'], form)
  const count = Form.useWatch('replicas', form)
  const [confirm, setConfirm] = useState('')
  const { data, failure, reload } = useOptions(t)
  const uninstall = action === 'uninstall'
  const pause = action === 'scale' && count === 0
  const scope = t.ns + '/' + app.name
  const version = { uid: app.uid, generation: app.generation }
  const changes = ['update', 'restart', 'config', 'capacity', 'storage'].includes(action)
  const protectedVolume = app.managed && app.volumes.some((v) => v.type === 'PVC')
  const perform = async (values: Update & { replicas: number; scale: ScalePolicy; removeVars?: string[] }) => {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      if (uninstall) {
        const res = await remove(t, app.name, { ...version, confirm, related: related(app) })
        if (res.data.partial) {
          fail(res.message + '。已移除 ' + (res.data.completed.join('、') || '无') + '。请刷新后重新确认。')
          refresh()
          return
        }
        message.info('已提交卸载，数据卷和凭据已保留。')
        nav('/apps?' + paramsFor(t), { replace: true })
        return
      }
      if (action === 'scale') {
        if (values.replicas === 0 && confirm !== app.name) return
        await scaleDeployment(
          t.cluster,
          t.ns,
          app.name,
          values.replicas,
          app.generation,
          values.replicas === 0,
          app.uid,
        )
      } else if (action === 'autoscale') {
        await addScale(t, app.name, { ...values.scale, ...version })
      } else {
        const req: Update = { ...version, container: target }
        if (action === 'restart') req.restart = true
        if (action === 'capacity') req.resources = values.resources
        if (action === 'storage' && values.storage) {
          const selected = data?.claims.find((v) => v.name === values.storage?.existing)
          if (!selected) {
            fail('请选择有效的数据卷')
            return
          }
          req.storage = { ...values.storage, uid: selected.uid }
        }
        if (action === 'update') {
          if (values.image === ct.image && !values.pullSecret) {
            fail('请填写新的镜像版本。若只需重新启动，请使用重启操作。')
            return
          }
          req.image = values.image
          req.pullSecret = values.pullSecret
        }
        if (action === 'config') {
          const drop: Variable[] = (values.removeVars || []).map((name) => ({ name, remove: true, value: '' }))
          req.env = [...(values.env || []), ...drop]
          if (!req.env.length) {
            fail('请先添加、替换或选择要移除的变量')
            return
          }
        }
        await update(t, app.name, req)
      }
      message.info('请求已提交，正在核对应用当前状态。')
      refresh()
      close()
    } catch (e) {
      fail(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const defaults = {
    container: app.containers[0].name,
    replicas: app.desired || 1,
    resources: { cpu: ct.cpu || 500, memory: ct.memory || 512 },
    image: ct.image,
    scale: { min: Math.max(1, app.desired), max: Math.max(3, app.desired + 2), cpu: 70 },
    env: [],
  }
  const needsOptions = action === 'update' || action === 'storage'
  return (
    <Modal
      title={titles[action] + ' · ' + app.name}
      open
      onCancel={close}
      width={700}
      closable={!busy}
      maskClosable={false}
      confirmLoading={busy}
      onOk={() => form.submit()}
      okText={uninstall ? '确认卸载' : pause ? '确认暂停' : '确认' + titles[action]}
      cancelText="取消"
      okButtonProps={{
        danger: uninstall || pause,
        disabled:
          (uninstall && confirm !== scope) || (pause && confirm !== app.name) || (needsOptions && !data),
      }}
    >
      <div className="kp-summary">
        <Environment cluster={cluster} ns={t.ns} />
      </div>
      {needsOptions && failure && (
        <Alert type="error" message={failure} action={<Button onClick={reload}>重试</Button>} />
      )}
      {needsOptions && !data && !failure && <Spin />}
      <Form
        form={form}
        layout="vertical"
        initialValues={defaults}
        onFinish={perform}
        disabled={busy}
        autoComplete="off"
      >
        {changes && action !== 'restart' && app.containers.length > 1 && (
          <Form.Item name="container" label="要修改的容器" rules={required}>
            <Select
              options={choices(app.containers.map((v) => v.name))}
              onChange={(v) => {
                const selected = app.containers.find((c) => c.name === v)!
                form.setFieldsValue({
                  image: selected.image,
                  resources: { cpu: selected.cpu || 500, memory: selected.memory || 512 },
                  env: [],
                  removeVars: [],
                })
              }}
            />
          </Form.Item>
        )}
        {action === 'update' && (
          <>
            <p>
              当前镜像 <strong>{ct.image}</strong>
            </p>
            <Form.Item label="目标镜像（含版本）" name="image" rules={required}>
              <Input />
            </Form.Item>
            {data?.grants.view_secrets && (
              <Form.Item label="追加镜像仓库凭据（可选）" name="pullSecret">
                <Select allowClear options={choices(data.registries)} />
              </Form.Item>
            )}
            <Alert
              type="warning"
              message="更新前请确认数据库迁移、镜像版本和持久卷兼容性。版本回退不会撤销应用写入的数据。"
            />
          </>
        )}
        {action === 'restart' && <p>将重建全部 {app.desired} 个运行实例。未持久化的本地文件会丢失。</p>}
        {action === 'capacity' && (
          <>
            <p>
              当前上限 {ct.cpu ? ct.cpu + ' 毫核' : '未设置 CPU'} /{' '}
              {ct.memory ? ct.memory + ' MiB' : '未设置内存'}，保存将同步更新预留量。
            </p>
            <CapacityFields />
          </>
        )}
        {action === 'config' && (
          <>
            <p>现有变量（值已隐藏）</p>
            <Space wrap style={{ marginBottom: 12 }}>
              {ct.env.length
                ? ct.env.map((e) => (
                    <Tag key={e.name}>
                      {e.name} · {e.source}
                    </Tag>
                  ))
                : '暂无环境变量'}
            </Space>
            <Variables edit />
            <Form.Item label="移除已配置变量" name="removeVars">
              <Select mode="multiple" allowClear options={choices(ct.env.map((e) => e.name))} />
            </Form.Item>
            <Alert
              type="warning"
              message="同名变量会被替换，外部引用也会被替换。修改数据库的初始化密码变量不会自动修改已有数据库账号，请先在数据库中完成改密。"
            />
          </>
        )}
        {action === 'storage' && (
          <>
            <Form.Item label="项目空间中的数据卷" name={['storage', 'existing']} rules={required}>
              <Select
                options={
                  data?.claims.map((v) => ({
                    value: v.name,
                    label: v.name + ' · ' + v.size + ' · ' + (v.status === 'Bound' ? '存储已绑定' : v.status),
                  })) || []
                }
              />
            </Form.Item>
            <ClaimNotice selected={chosenClaim} data={data} />
            <Form.Item label="容器内目录" name={['storage', 'mount']} rules={required}>
              <Input placeholder="/data" />
            </Form.Item>
            <Alert
              type="warning"
              message="原文件不会自动迁移，挂载后同名目录将被遮盖。更新会改为先停后启，请先完成备份。"
            />
          </>
        )}
        {action === 'scale' && (
          <>
            <p>
              当前目标 {app.desired} 个实例，已就绪 {app.ready} 个。
            </p>
            <Form.Item label="期望实例数" name="replicas" rules={required}>
              <InputNumber precision={0} min={0} max={protectedVolume ? 1 : 100} />
            </Form.Item>
            {protectedVolume && <Alert type="info" message="独占数据卷只允许单实例。" />}
            {pause && (
              <div className="kp-danger">
                暂停后将没有实例提供服务，临时数据可能丢失。输入应用名 {app.name} 确认暂停。
                <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </div>
            )}
          </>
        )}
        {action === 'autoscale' && (
          <>
            <ScaleFields />
            <Alert
              type="info"
              message="需要可用的资源指标和 CPU 预留量。启用后实例数由控制器管理，策略可在专业模式查看或移除。"
            />
          </>
        )}
        {uninstall && (
          <>
            <Alert
              type="error"
              showIcon
              message="应用将停止服务，容器内的临时文件将丢失。请先检查依赖和备份。"
            />
            <div className="kp-panel">
              <p>
                将移除应用 {app.name}，当前 {app.ready} 个就绪实例。
              </p>
              {related(app).map((k) => (
                <p key={k}>同时移除 {k.split('/').slice(0, 2).join(' / ')}</p>
              ))}
              {!app.managed && <p>已有应用只移除其 Deployment，服务和域名均保留。</p>}
              <p>保留全部数据卷、凭据和其他配置。</p>
              {app.volumes
                .filter((v) => v.type === 'PVC')
                .map((v) => (
                  <Tag color="green" key={v.name}>
                    保留 {v.name}
                  </Tag>
                ))}
              {app.services
                ?.filter((v) => !v.managed)
                .map((s) => (
                  <Tag key={s.name}>保留入口 {s.name}</Tag>
                ))}
            </div>
            <label>
              输入 {scope} 确认卸载
              <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </label>
          </>
        )}
        {changes && (
          <Alert
            style={{ marginTop: 12 }}
            type="warning"
            showIcon
            message={
              app.strategy === 'Recreate' || action === 'storage'
                ? '此次变更可能短暂停服。'
                : '提交后检查新实例就绪和访问状态。'
            }
          />
        )}
        {problem && <Alert style={{ marginTop: 12 }} type="error" message={problem} />}
      </Form>
    </Modal>
  )
}

export function QuickActions({
  app,
  t,
  action,
}: Pick<PanelProps, 'app' | 't'> & { action: (a: Action) => void }) {
  const can = useAuthStore((s) => s.hasPermission)
  const running = app.desired > 0
  return (
    <Space wrap>
      {can('deployments', 'edit') && (
        <>
          <Button type="primary" onClick={() => action('update')}>
            更新版本
          </Button>
          <Button disabled={!running} onClick={() => action('restart')}>
            重启
          </Button>
        </>
      )}
      {can('deployments', 'execute') && !app.policies?.length && (
        <Button onClick={() => action('scale')}>{running ? '扩缩容 / 暂停' : '启动'}</Button>
      )}
      <Ask
        t={t}
        name={app.name}
        label="分析变更风险"
        question="请检查依赖、容量、存储和当前版本，评估近期更新的风险。"
      />
      {canUninstall(app, can) && (
        <Button danger onClick={() => action('uninstall')}>
          卸载
        </Button>
      )}
    </Space>
  )
}
