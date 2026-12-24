import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useOutletContext } from 'react-router-dom'
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Tag, Switch, message } from 'antd'
import { DeleteOutlined, PlusOutlined, RobotOutlined } from '@ant-design/icons'
import { options, saveCredential, type Target, type Options, type CatalogItem } from '../../api/apps'
import { useAuthStore } from '../../stores/auth'
import { errorText, paramsFor } from './scope'
import { capacityPresets, contextPrompt, states } from './logic'

export function State({ status }: { status: string }) {
  const [name, color] = states[status] || [status || '待确认', 'warning']
  return <Tag color={color}>{name}</Tag>
}
export function useOptions(t: Target) {
  const [data, set] = useState<Options>()
  const [failure, fail] = useState('')
  const [revision, refresh] = useState(0)
  const { cluster, ns } = t
  useEffect(() => {
    let alive = true
    fail('')
    options({ cluster, ns })
      .then((res) => {
        if (alive) set(res.data)
      })
      .catch((e) => {
        if (alive) fail(errorText(e))
      })
    return () => {
      alive = false
    }
  }, [cluster, ns, revision])
  return { data, failure, reload: useCallback(() => refresh((i) => i + 1), []) }
}
export function useFeature(name: string, resource = name, action = 'view') {
  const ctx = useOutletContext<{ enabledModules: Set<string> | null } | null>()
  const allowed = useAuthStore((s) => s.hasPermission(resource, action))
  return allowed && !!ctx?.enabledModules?.has(name)
}
export function Ask({
  t,
  name = '',
  question,
  label = '询问 AI',
}: {
  t: Target
  name?: string
  question: string
  label?: string
}) {
  const nav = useNavigate()
  const enabled = useFeature('aiops', 'aiops', 'execute')
  if (!enabled) return null
  return (
    <Button
      icon={<RobotOutlined />}
      onClick={() =>
        nav('/aiops/agent?' + paramsFor(t), { state: { question: contextPrompt(t, name, question) } })
      }
    >
      {label}
    </Button>
  )
}
export const required = [{ required: true, message: '请填写此项' }]
export const choices = (items: string[]) => items.map((value) => ({ label: value, value }))

export function CapacityFields() {
  const form = Form.useFormInstance()
  const cpu = Form.useWatch(['resources', 'cpu'], form)
  const memory = Form.useWatch(['resources', 'memory'], form)
  return (
    <>
      <div className="kp-presets">
        {capacityPresets.map((p) => (
          <Button
            key={p.cpu}
            aria-pressed={cpu === p.cpu && memory === p.memory}
            type={cpu === p.cpu && memory === p.memory ? 'primary' : 'default'}
            onClick={() => form.setFieldsValue({ resources: { cpu: p.cpu, memory: p.memory } })}
          >
            {p.label}
          </Button>
        ))}
      </div>
      <div className="kp-form-grid">
        <Form.Item name={['resources', 'cpu']} label="每个实例 CPU 上限" rules={required}>
          <InputNumber min={10} max={256000} precision={0} addonAfter="毫核" />
        </Form.Item>
        <Form.Item name={['resources', 'memory']} label="每个实例内存上限" rules={required}>
          <InputNumber min={32} max={1048576} precision={0} addonAfter="MiB" />
        </Form.Item>
      </div>
      <span className="kp-muted">
        1000 毫核 = 1 核。每个实例预留 {Math.max(10, Math.floor((cpu || 0) / 4))} 毫核与{' '}
        {Math.max(32, Math.floor((memory || 0) / 2))} MiB。超过内存上限可能导致实例重启。
      </span>
    </>
  )
}
export function ScaleFields({ checkInitial = false }: { checkInitial?: boolean }) {
  return (
    <div className="kp-form-grid">
      <Form.Item name={['scale', 'min']} label="最少实例" rules={required}>
        <InputNumber min={1} max={99} precision={0} />
      </Form.Item>
      <Form.Item
        name={['scale', 'max']}
        label="最多实例"
        dependencies={checkInitial ? [['scale', 'min'], 'replicas'] : [['scale', 'min']]}
        rules={[...required, ({ getFieldValue }) => ({
          validator: async (_, max) => {
            const min = getFieldValue(['scale', 'min'])
            const initial = getFieldValue('replicas')
            if (min == null || max == null) return
            if (max <= min) throw new Error('最多实例数须大于最少实例数')
            if (checkInitial && initial != null && (initial < min || initial > max))
              throw new Error('初始实例数应在最少与最多实例数之间')
          },
        })]}
      >
        <InputNumber min={2} max={100} precision={0} />
      </Form.Item>
      <Form.Item name={['scale', 'cpu']} label="目标 CPU（相对预留量）" rules={required}>
        <InputNumber min={10} max={100} precision={0} addonAfter="%" />
      </Form.Item>
    </div>
  )
}
export function Variables({ template, edit = false }: { template?: CatalogItem; edit?: boolean }) {
  const form = Form.useFormInstance()
  const entries = Form.useWatch('env', form)
  return (
    <Form.List name="env">
      {(fields, { add, remove }) => (
        <>
          {fields.map(({ name, key }) => {
            const preset = template?.inputs?.[name]
            const hidden = entries?.[name]?.secret || preset?.secret
            return (
              <div key={key} className="kp-env">
                <Form.Item
                  label={preset?.label || '变量名'}
                  name={[name, 'name']}
                  rules={[
                    ...required,
                    { pattern: /^[A-Za-z_][\w.-]*$/, message: '以字母或下划线开头，后续可含数字、短横线和点' },
                  ]}
                >
                  <Input readOnly={!!preset} placeholder="例如 APP_MODE" />
                </Form.Item>
                <Form.Item label="值" name={[name, 'value']} rules={preset || hidden ? required : []}>
                  {hidden ? (
                    <Input.Password autoComplete="new-password" placeholder={preset ? '至少 8 位' : '敏感值'} />
                  ) : (
                    <Input placeholder="变量值" />
                  )}
                </Form.Item>
                <Form.Item className="kp-env-actions" label="敏感" htmlFor={`env_${name}_secret`}>
                  <div className="kp-control-row">
                    <Form.Item noStyle name={[name, 'secret']} valuePropName="checked">
                      <Switch aria-label={`变量 ${name + 1} 敏感`} disabled={!!preset?.secret} />
                    </Form.Item>
                    {!preset && (
                      <Button
                        aria-label="移除变量"
                        danger
                        type="text"
                        icon={<DeleteOutlined />}
                        onClick={() => remove(name)}
                      />
                    )}
                  </div>
                </Form.Item>
              </div>
            )
          })}
          <Button type="dashed" icon={<PlusOutlined />} onClick={() => add({ secret: true })}>
            {edit ? '新增或替换变量' : '添加变量'}
          </Button>
          <p className="kp-muted" style={{ marginTop: 8 }}>
            密码和令牌请开启“敏感”。系统将新值写入独立凭据，更新后会重新启动实例。
          </p>
        </>
      )}
    </Form.List>
  )
}
export function Credential({
  t,
  kind,
  after,
}: {
  t: Target
  kind: 'registry' | 'tls'
  after: (name: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [form] = Form.useForm()
  const tls = kind === 'tls'
  const has = useAuthStore((s) => s.hasPermission('secrets', 'create'))
  if (!has) return null
  const title = tls ? '添加 TLS 证书' : '添加镜像仓库凭据'
  return (
    <>
      <Button onClick={() => setOpen(true)} icon={<PlusOutlined />}>
        {title}
      </Button>
      <Modal
        title={title}
        open={open}
        onCancel={() => {
          setOpen(false)
          form.resetFields()
        }}
        onOk={() => form.submit()}
        confirmLoading={busy}
        okText="保存"
        destroyOnHidden
      >
        <Alert
          type="info"
          message={`保存到集群 ${t.cluster} / ${t.ns}。敏感内容只提交到该空间，不会在列表中返回。`}
        />
        <Form
          form={form}
          layout="vertical"
          autoComplete="off"
          onFinish={async (data) => {
            setBusy(true)
            try {
              await saveCredential(t, { ...data, kind })
              message.success('凭据已创建')
              form.resetFields()
              setOpen(false)
              after(data.name)
            } catch (e) {
              message.error(errorText(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          <Form.Item label="名称" name="name" rules={required}>
            <Input placeholder={tls ? 'site-cert' : 'registry-read'} />
          </Form.Item>
          {tls ? (
            <>
              <Form.Item label="证书链 PEM" name="cert" rules={required}>
                <Input.TextArea rows={4} />
              </Form.Item>
              <Form.Item label="私钥 PEM" name="key" rules={required}>
                <Input.TextArea rows={4} />
              </Form.Item>
            </>
          ) : (
            <>
              <Form.Item label="仓库地址" name="registry" rules={required}>
                <Input placeholder="registry.example.com:5000" />
              </Form.Item>
              <Form.Item label="用户名" name="username" rules={required}>
                <Input />
              </Form.Item>
              <Form.Item label="密码或只读令牌" name="password" rules={required}>
                <Input.Password autoComplete="new-password" />
              </Form.Item>
            </>
          )}
        </Form>
      </Modal>
    </>
  )
}
export function DomainFields({ t, data, reload }: { t: Target; data: Options; reload: () => void }) {
  const form = Form.useFormInstance()
  return (
    <>
      {!data.ingresses.length && (
        <Alert
          type="warning"
          showIcon
          message="当前没有可选的域名入口控制器。请管理员检查 IngressClass 及读取权限，或改用节点地址。"
        />
      )}
      <div className="kp-form-grid kp-domain-grid">
        <Form.Item label="网站域名" name="domain" rules={required}>
          <Input placeholder="shop.example.com" />
        </Form.Item>
        <Form.Item label="域名入口控制器" name="ingressClass" rules={required}>
          <Select placeholder="选择已安装的入口" options={choices(data.ingresses)} />
        </Form.Item>
        <Form.Item label="HTTPS 证书" htmlFor="tls">
          <div className="kp-field-action">
            <Form.Item name="tls" noStyle>
              <Select
                allowClear
                disabled={!data.grants.view_secrets}
                placeholder={data.grants.view_secrets ? '不选则使用 HTTP' : '缺少查看证书权限'}
                options={choices(data.certs)}
              />
            </Form.Item>
            {data.grants.view_secrets && data.grants.secrets && (
              <Credential
                kind="tls"
                t={t}
                after={(name) => {
                  reload()
                  form.setFieldValue('tls', name)
                }}
              />
            )}
          </div>
        </Form.Item>
      </div>
      <p className="kp-muted">绑定后请到域名提供商设置 DNS 指向入口地址。</p>
    </>
  )
}
export function ClaimNotice({ data, selected }: { data?: Options; selected?: string }) {
  const claim = data?.claims.find((v) => v.name === selected)
  if (!claim) return null
  return (
    <Alert
      type="warning"
      showIcon
      message={`${claim.name} · ${claim.size} · ${claim.class || '未指定存储类型'} · 来源 ${claim.sourceApp || '未记录'}`}
      description={`${claim.status === 'Bound' ? '已绑定底层存储。' : '待核实存储绑定状态。'}绑定状态不代表卷为空。新应用将能读取和改写原数据，请先核对来源及备份。提交时会检查是否仍有其他负载引用此卷。`}
    />
  )
}
