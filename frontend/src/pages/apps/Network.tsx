import { useState } from 'react'
import {
  Alert,
  Button,
  Form,
  InputNumber,
  Modal,
  Radio,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
  message,
} from 'antd'
import { ExportOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { addEntry, checkDNS, checkReach, type Domain, type Entry, type Target } from '../../api/apps'
import { useAuthStore } from '../../stores/auth'
import { Environment, errorText } from './scope'
import { browserPort, website, reachHint } from './logic'
import { DomainFields, required, useOptions } from './Shared'
import type { PanelProps } from './Actions'

export function Visit({
  address,
  link = false,
  managed,
}: {
  address: string
  link?: boolean
  managed?: { t: Target; name: string; uid: string; serviceUID: string }
}) {
  const [result, set] = useState('')
  const [busy, setBusy] = useState(false)
  const url = address.includes('://') ? address : 'http://' + address
  const probe = async () => {
    setBusy(true)
    const cancel = new AbortController()
    const timer = window.setTimeout(() => cancel.abort(), 6000)
    try {
      if (managed) {
        const { data } = await checkReach(managed.t, managed.name, managed.uid, managed.serviceUID)
        if (data.status === 'responded') {
          const message =
            data.code && data.code >= 200 && data.code < 400
              ? '入口已响应。请点击“打开”核实当前浏览器的访问效果。'
              : '已收到响应，请检查应用的首页路径、登录权限和状态码。'
          set('平台访问 ' + data.address + ' 收到 HTTP ' + data.code + '，' + message)
        } else set((data.reason || '未能自动核实') + '。请点击“打开”从当前浏览器核对。')
        return
      }
      // For external domains, only check from the operator's browser. Omit
      // platform credentials and do not follow redirects to another target.
      const res = await fetch(url, {
        method: 'HEAD',
        mode: 'no-cors',
        credentials: 'omit',
        redirect: 'manual',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: cancel.signal,
      })
      set(
        res.type === 'opaque' || res.type === 'opaqueredirect'
          ? '浏览器收到响应，跨域限制下无法核实状态码。请打开页面确认业务。'
          : `HTTP ${res.status}，请核对业务内容。`,
      )
    } catch (error) {
      if (managed) {
        set(errorText(error) + '。请点击“打开”手动确认。')
        return
      }
      set(
        '自动检查未能确认响应，可能受到浏览器跨域或网络策略限制。请点击“打开”手动核对，不要据此判断应用已中断。',
      )
    } finally {
      clearTimeout(timer)
      setBusy(false)
    }
  }
  return (
    <div>
      <Space wrap>
        <Typography.Text copyable>{address}</Typography.Text>
        {link && (
          <>
            <Button
              type="link"
              size="small"
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              icon={<ExportOutlined />}
            >
              打开
            </Button>
            <Button size="small" onClick={probe} loading={busy}>
              验证访问
            </Button>
          </>
        )}
      </Space>
      {result && (
        <p role="status" className="kp-muted">
          {result}
        </p>
      )}
    </div>
  )
}

function DNS({ domain, t, name }: { domain: Domain; t: Target; name: string }) {
  const [result, set] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div>
      {domain.backendValid === false && (
        <Alert type="error" message="域名的目标端口已失效，请重新选择对应服务的端口。" />
      )}
      <Visit address={`${domain.tls ? 'https' : 'http'}://${domain.host}`} link />
      <Space wrap>
        <span>入口地址 {domain.addresses.join('、') || '暂未报告'}</span>
        <span>{domain.tls ? '证书 ' + domain.tls : '未启用 HTTPS'}</span>
        <Button
          type="link"
          loading={busy}
          icon={<SafetyCertificateOutlined />}
          onClick={async () => {
            setBusy(true)
            try {
              const { data } = await checkDNS(t, name, domain)
              const hints: Record<string, string> = {
                matched: '已解析到入口地址',
                different: '解析结果与入口地址不同，请核对代理、CDN 或 DNS 配置',
                unresolved: '平台所在网络无法解析此域名，请检查 DNS',
                resolved: '域名已有解析记录，入口未报告可比较的 IP',
              }
              set(hints[data.status] + ' ' + data.ips.join('、'))
            } catch (e) {
              set(errorText(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          检测 DNS
        </Button>
      </Space>
      {!!result && <Alert message={result} type="info" />}
    </div>
  )
}

function EntryDialog({
  app: latest,
  t,
  cluster,
  refresh,
  close,
  service,
  domain,
  bind,
}: PanelProps & { close: () => void; service?: Entry; domain?: Domain; bind: boolean }) {
  const [app] = useState(latest)
  const { data, failure, reload } = useOptions(t)
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const [problem, fail] = useState('')
  const title = bind ? (domain ? '更新域名或证书' : '绑定网站域名') : service ? '调整访问范围' : '添加访问入口'
  const options = (app.services || []).flatMap((s) =>
    (s.ports || [])
      .filter(browserPort)
      .map((p) => ({ label: `${s.name} · ${p.port}`, value: s.name + '/' + p.port })),
  )
  const submit = async (v: Record<string, string>) => {
    setBusy(true)
    fail('')
    const [svc, port] = (v.backend || '').split('/')
    const selected = app.services?.find((entry) => entry.name === svc)
    try {
      await addEntry(
        t,
        app.name,
        bind
          ? {
              uid: app.uid,
              generation: app.generation,
              serviceUID: selected?.uid,
              serviceVersion: selected?.resourceVersion,
              ingressVersion: domain?.resourceVersion,
              service: svc,
              port: Number(port),
              domain: v.domain,
              ingressClass: v.ingressClass,
              tls: v.tls,
              replace: domain?.uid,
            }
          : {
              uid: app.uid,
              generation: app.generation,
              serviceVersion: service?.resourceVersion,
              access: v.access,
              port: Number(v.port),
              switchUID: service?.uid,
            },
      )
      message.info('已提交入口配置，请核对地址和就绪状态')
      close()
      refresh()
    } catch (e) {
      fail(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={title}
      open
      onCancel={close}
      onOk={() => form.submit()}
      okText="确认提交"
      confirmLoading={busy}
      okButtonProps={{ disabled: !data }}
    >
      <div className="kp-summary">
        <Environment cluster={cluster} ns={t.ns} /> / {app.name}
      </div>
      {failure && <Alert message={failure} type="error" action={<Button onClick={reload}>重试</Button>} />}
      {!data ? (
        <Spin />
      ) : (
        <Form
          layout="vertical"
          form={form}
          onFinish={submit}
          initialValues={{
            domain: domain?.host,
            tls: domain?.tls || undefined,
            ingressClass: domain?.class || data.ingresses[0],
            backend: options.length === 1 ? options[0].value : undefined,
            access:
              service?.type === 'NodePort'
                ? 'node'
                : service?.type === 'LoadBalancer'
                  ? 'external'
                  : 'internal',
            port: Number(service?.ports[0]?.target) || app.containers[0]?.ports?.[0] || 80,
          }}
        >
          {bind ? (
            <>
              <Form.Item name="backend" label="目标服务和端口" rules={required}>
                <Select options={options} />
              </Form.Item>
              <DomainFields t={t} data={data} reload={reload} />
              {domain && (
                <Alert
                  type="warning"
                  message="提交将替换当前入口的根路径和证书设置。请确认原域名的流量切换。"
                />
              )}
            </>
          ) : (
            <>
              <Form.Item name="access" label="访问范围" rules={required}>
                <Radio.Group
                  options={[
                    { label: '集群内部', value: 'internal' },
                    { label: '节点地址', value: 'node' },
                    { label: '负载均衡', value: 'external' },
                  ]}
                />
              </Form.Item>
              <Form.Item name="port" label="程序监听端口" rules={required}>
                <InputNumber min={1} max={65535} precision={0} />
              </Form.Item>
              <Alert
                type="warning"
                message="更改访问范围可能导致旧地址失效、产生云费用或向公网开放端口。请先检查网络和防火墙。"
              />
            </>
          )}
        </Form>
      )}
      {problem && <Alert type="error" message={problem} />}
    </Modal>
  )
}

export function NetworkPanel(props: PanelProps) {
  const { app } = props
  const can = useAuthStore((s) => s.hasPermission)
  const [dialog, show] = useState<{ bind: boolean; service?: Entry; domain?: Domain }>()
  const internal =
    ['redis', 'prometheus', 'minio', 'postgres', 'mysql', 'mongo'].includes(app.template || '') ||
    (!!app.services?.length && !app.services.some((s) => s.ports?.some(browserPort)))
  const owned = app.domains?.find((d) => d.managed)
  return (
    <>
      <section className="kp-panel">
        <div className="kp-row">
          <h3>访问入口</h3>
          {can('services', 'create') && app.services?.length === 0 && (
            <Button onClick={() => show({ bind: false })}>添加访问入口</Button>
          )}
        </div>
        <Alert type="info" showIcon message={reachHint(app, true)} />
        {!app.services?.length && (
          <p>
            {!app.services
              ? '无法核实入口，请检查读取权限。'
              : can('services', 'create')
                ? '没有匹配的服务，检查访问入口或创建新的服务。'
                : '没有匹配的服务。如需访问，请联系有权限的人员添加服务。'}
          </p>
        )}
        {app.services?.map((s) => (
          <div className="kp-panel" key={s.uid}>
            <div className="kp-row">
              <Space wrap>
                <strong>{s.name}</strong>
                <Tag>{s.type}</Tag>
                <Tag
                  color={
                    s.endpoints === undefined
                      ? 'default'
                      : s.endpoints
                        ? 'success'
                        : app.status === 'Updating'
                          ? 'processing'
                          : 'error'
                  }
                >
                  就绪后端 {s.endpoints ?? '未知'}
                </Tag>
              </Space>
              {s.managed && s.ports?.length === 1 && !internal && can('services', 'edit') && (
                <Button onClick={() => show({ bind: false, service: s })}>调整访问范围</Button>
              )}
            </div>
            {s.ports?.map((p) => (
              <div style={{ marginTop: 10 }} key={p.port + '/' + p.protocol}>
                <p className="kp-muted">
                  内部地址 · {p.protocol} · 指向容器端口 {p.target}
                </p>
                <Visit address={p.internal} />
                {p.external ? (
                  <>
                    <p className="kp-muted">集群外地址（访问范围取决于网络设置）</p>
                    <Visit
                      key={p.external}
                      address={browserPort(p) ? website(p) : p.external}
                      link={!internal && browserPort(p)}
                      managed={
                        s.managed && s.type === 'NodePort' && !website(p).startsWith('https:')
                          ? { t: props.t, name: app.name, uid: app.uid, serviceUID: s.uid }
                          : undefined
                      }
                    />
                  </>
                ) : p.nodePort > 0 ? (
                  <p>节点端口 {p.nodePort}，请联系管理员获取可用节点地址。</p>
                ) : s.type === 'LoadBalancer' ? (
                  <p>等待负载均衡地址</p>
                ) : null}
              </div>
            ))}
          </div>
        ))}
      </section>
      {!internal && (
        <section className="kp-panel">
          <div className="kp-row">
            <h3>域名与证书</h3>
            {!!app.services?.length && can('ingresses', owned ? 'edit' : 'create') && (
              <Button onClick={() => show({ bind: true, domain: owned })}>
                {owned ? '更新域名或证书' : '绑定域名'}
              </Button>
            )}
          </div>
          {app.domains?.map((d) => (
            <DNS domain={d} t={props.t} name={app.name} key={d.ingress + d.host} />
          ))}
          {!app.domains?.length && (
            <p className="kp-muted">绑定后，请将域名解析到控制器的入口地址。应用中心只会调整自己创建的入口。</p>
          )}
        </section>
      )}
      {dialog && <EntryDialog {...props} {...dialog} close={() => show(undefined)} />}
    </>
  )
}
