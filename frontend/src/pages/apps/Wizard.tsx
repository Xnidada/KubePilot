import { useEffect, useState } from 'react'
import {
  Alert,
  Button,
  Checkbox,
  Collapse,
  Form,
  Input,
  InputNumber,
  Radio,
  Result,
  Select,
  Space,
  Spin,
  Steps,
  Switch,
  Tag,
} from 'antd'
import { ArrowRightOutlined, CheckCircleOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { catalog, deploy, preview, type CatalogItem, type Check, type Install } from '../../api/apps'
import { Environment, appPath, envName, errorText, paramsFor, type Scope } from './scope'
import ComposeDraft from './ComposeDraft'
import { accessNames, normalize } from './logic'
import {
  Ask,
  CapacityFields,
  ClaimNotice,
  Credential,
  DomainFields,
  ScaleFields,
  Variables,
  choices,
  required,
  useFeature,
  useOptions,
} from './Shared'

export default function Wizard(scope: Scope) {
  const [params] = useSearchParams()
  const id = params.get('template')
  const [template, setTemplate] = useState<CatalogItem>()
  const [error, setError] = useState('')
  useEffect(() => {
    setError('')
    if (!id) return
    let active = true
    catalog()
      .then((res) => {
        if (!active) return
        const entry = res.data.find((v) => v.id === id)
        if (entry) setTemplate(entry)
        else setError('未找到此模板，请回到应用商店选择。')
      })
      .catch((e) => {
        if (active) setError(errorText(e))
      })
    return () => {
      active = false
    }
  }, [id])
  if (error) return <Alert type="error" message={error} />
  if (id && template?.id !== id) return <Spin />
  return (
    <InstallForm
      key={JSON.stringify([id, params.get('registry')])}
      {...scope}
      template={id ? template : undefined}
      registry={params.get('registry') || undefined}
    />
  )
}

function InstallForm({
  t,
  cluster,
  template,
  registry,
}: Scope & { template?: CatalogItem; registry?: string }) {
  const nav = useNavigate()
  const fromStore = useLocation().state?.source === 'appstore'
  const { data, failure, reload } = useOptions(t)
  const store = useFeature('appstore')
  const [form] = Form.useForm<Install>()
  const [storage, setStorage] = useState(!!template?.mount)
  const [scale, setScale] = useState(false)
  const [busy, setBusy] = useState<'preview' | 'deploy'>()
  const [plan, setPlan] = useState<{ request: Install; check: Check }>()
  const [ack, setAck] = useState(false)
  const [problem, fail] = useState('')
  const [partial, setPartial] = useState<{
    name: string
    uid?: string
    done: string[]
    remaining: string[]
    resume?: Record<string, unknown>
  }>()
  const access = Form.useWatch('access', form)
  const existing = Form.useWatch(['storage', 'existing'], form)
  const storageClass = Form.useWatch(['storage', 'class'], form)
  const defaults: Install = {
    name: template?.id || '',
    image: template?.image || '',
    port: template?.port || 80,
    access: 'internal',
    replicas: 1,
    resources: { cpu: template && template.memory >= 1024 ? 1000 : 500, memory: template?.memory || 512 },
    pullSecret: registry && data?.registries?.includes(registry) ? registry : undefined,
    env: template?.inputs?.map((v) => ({ name: v.name, secret: v.secret, value: v.value || '' })) || [],
    storage: { mount: template?.mount || '/data', size: 5 },
    scale: { min: 1, max: 3, cpu: 70 },
  }
  if (failure) return <Alert type="warning" message={failure} action={<Button onClick={reload}>重试</Button>} />
  if (!data) return <Spin />
  const back = () => fromStore ? nav(-1) : nav('/apps?' + paramsFor(t))
  const backLabel = fromStore ? '返回应用商店' : '返回我的应用'
  const advanced = () => nav('/workloads/deployments/create?' + paramsFor(t))
  if (data.grants.deployments && !data.grants.services)
    return (
      <Result
        status="info"
        title="可单独创建 Deployment"
        subTitle="当前空间允许创建工作负载，暂未授权创建 Service。可通过高级部署运行容器，需要网络入口时请联系管理员。"
        extra={<Space wrap>
          <Button type="primary" onClick={advanced}>高级部署</Button>
          <Button onClick={back}>{backLabel}</Button>
        </Space>}
      />
    )
  if (!data.grants.deployments || !data.grants.services || (template && !data.grants.appstore))
    return (
      <Result
        status="403"
        title="此空间没有所需的发布权限"
        subTitle="请联系管理员开通应用和服务创建权限。使用模板还需要商店安装权限。"
        extra={<Button onClick={back}>{backLabel}</Button>}
      />
    )
  const createVolume = data.grants.pvcs && data.grants.view_hpas
  const reuseVolume = data.grants.reuse_claim && data.claims.length > 0
  const storageAvailable = createVolume || reuseVolume
  const scalingAvailable = data.grants.hpas && data.grants.view_hpas
  if (template?.mount && !storageAvailable)
    return (
      <Result
        status="info"
        title="此模板需要持久化存储"
        subTitle="当前空间无法创建或复用数据卷。请核对数据卷和自动扩容策略的查看权限，或选择无需数据卷的模板。"
        extra={<Button onClick={back}>{backLabel}</Button>}
      />
    )
  const selectedClass = data.classes.find((v) => (storageClass ? v.name === storageClass : v.default))
  const check = async (v: Install) => {
    fail('')
    setBusy('preview')
    try {
      const request = normalize({ ...v, template: template?.id }, storage, scale)
      if (request.pullSecret && !data.registries.includes(request.pullSecret)) {
        fail('所选仓库凭据在当前空间不可用，请重新选择。')
        return
      }
      if (request.storage && !request.storage.existing && !createVolume) {
        fail('当前空间不能新建数据卷，请选择已有数据卷。')
        return
      }
      if (request.storage?.existing) {
        const volume = data.claims.find((claim) => claim.name === request.storage?.existing)
        if (!volume) {
          fail('所选数据卷已变化，请刷新后重新选择')
          return
        }
        request.storage.uid = volume.uid
      }
      const res = await preview(t, request)
      setAck(false)
      setPlan({ request, check: res.data })
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      fail(errorText(e))
    } finally {
      setBusy(undefined)
    }
  }
  const submit = async () => {
    if (!plan || busy) return
    setBusy('deploy')
    fail('')
    try {
      const res = await deploy(t, { ...plan.request, resume: partial?.resume })
      const { name } = plan.request
      if (res.data.partial) {
        setPartial({
          name,
          uid: res.data.uid,
          done: res.data.completed,
          remaining: res.data.remaining || [],
          resume: res.data.resume,
        })
        fail(res.message)
      } else {
        nav(appPath(t, name), {
          replace: true,
          state: { deployed: true, steps: res.data.completed, uid: res.data.uid },
        })
      }
    } catch (e) {
      fail(errorText(e))
      if (!partial) setPlan(undefined)
    } finally {
      setBusy(undefined)
    }
  }
  if (partial)
    return (
      <Result
        status="warning"
        title="仅部分资源创建成功"
        subTitle={problem}
        extra={
          <Space wrap>
            {partial.resume && (
              <Button type="primary" loading={!!busy} onClick={submit}>
                只重试未完成的步骤
              </Button>
            )}
            {partial.uid && partial.remaining.some((step) => step.includes('自动扩容')) && (
              <Button onClick={() => nav(appPath(t, partial.name, 'capacity'))}>检查自动扩容</Button>
            )}
            {partial.uid && partial.remaining.some((step) => /域名|入口/.test(step)) && (
              <Button onClick={() => nav(appPath(t, partial.name, 'network'))}>检查并补齐入口</Button>
            )}
            <Button onClick={() => nav('/apps?' + paramsFor(t))}>查看应用列表</Button>
            {!partial.uid && (
              <Button
                onClick={() => {
                  setPartial(undefined)
                  setPlan(undefined)
                  reload()
                }}
              >
                返回配置
              </Button>
            )}
          </Space>
        }
      >
        <p>已创建 {partial.done.join('、') || '无'}</p>
        <p>未完成 {partial.remaining.join('、')}</p>
        <p>
          已创建的资源会保留。当前页面可在 15 分钟内重试未完成步骤，重启或过期后请检查已有资源，按需选用已有卷。
        </p>
      </Result>
    )
  return (
    <div className="kp-wizard">
      <Steps
        size="small"
        current={busy === 'deploy' ? 2 : plan ? 1 : 0}
        items={[{ title: '配置应用' }, { title: '预检与确认' }, { title: '提交发布' }]}
      />
      <div hidden={!!plan}>
        <div className="kp-row">
          <strong>{template ? '从模板安装 · ' + template.name : '使用容器镜像'}</strong>
          <div className="kp-wizard-tools">
            {store && <Button onClick={() => fromStore ? nav(-1) : nav('/appstore?' + paramsFor(t))}>选择商店模板</Button>}
            <Button onClick={advanced}>高级部署</Button>
            {!template && (
              <ComposeDraft
                apply={(draft) => {
                  if (draft.storage && !createVolume) {
                    fail('此草稿要求新建数据卷，当前空间缺少相应权限。请核对后再填写。')
                    return
                  }
                  setStorage(!!draft.storage)
                  setScale(false)
                  form.setFieldValue('storage', draft.storage || { mount: '/data', size: 5 })
                  form.setFieldsValue(draft)
                  form.setFieldsValue({
                    domain: undefined,
                    tls: undefined,
                    ingressClass: undefined,
                    healthPath: undefined,
                  })
                  fail('')
                }}
              />
            )}
          </div>
        </div>
        {template && <Alert style={{ marginTop: 14 }} type="info" showIcon message={template.description} />}
        {registry && !defaults.pullSecret && (
          <Alert type="warning" showIcon message="原仓库凭据在当前空间不可用，已取消选择。请确认镜像拉取方式。" />
        )}
        {data.warnings?.map((v, i) => (
          <Alert key={i} type="warning" message={v} />
        ))}
        <Form
          layout="vertical"
          form={form}
          initialValues={defaults}
          onFinish={check}
          disabled={!!busy}
          autoComplete="off"
          scrollToFirstError
        >
          <section className="kp-panel">
            <h3>运行什么应用</h3>
            <div className="kp-form-grid">
              <Form.Item
                name="name"
                label="应用名称"
                rules={[
                  ...required,
                  {
                    pattern: /^[a-z]([a-z0-9-]{0,48}[a-z0-9])?$/,
                    message: '用小写字母开头，最多 50 位，可含数字和短横线',
                  },
                ]}
              >
                <Input placeholder="my-website" />
              </Form.Item>
              <Form.Item name="image" label="镜像地址与版本" rules={required}>
                <Input placeholder="nginx:stable-alpine" />
              </Form.Item>
              <Form.Item
                name="port"
                label="程序监听端口"
                rules={required}
                tooltip="容器内应用实际监听的端口，外部端口由系统分配。"
              >
                <InputNumber
                  disabled={!!template}
                  min={1}
                  max={65535}
                  precision={0}
                  style={{ width: '100%' }}
                />
              </Form.Item>
            </div>
            {data.grants.view_secrets && (
              <Form.Item className="kp-registry-field" label="私有仓库凭据（可选）" htmlFor="pullSecret">
                <div className="kp-field-action">
                  <Form.Item name="pullSecret" noStyle>
                    <Select allowClear placeholder="公共镜像无需填写" options={choices(data.registries)} />
                  </Form.Item>
                  {data.grants.secrets && (
                    <Credential
                      t={t}
                      kind="registry"
                      after={(name) => {
                        reload()
                        form.setFieldValue('pullSecret', name)
                      }}
                    />
                  )}
                </div>
              </Form.Item>
            )}
          </section>
          <section className="kp-panel">
            <h3>谁需要访问</h3>
            <Form.Item name="access" rules={required}>
              <Radio.Group>
                <Space wrap>
                  <Radio value="internal">仅集群内的其他应用</Radio>
                  {!template?.internal && (
                    <>
                      <Radio value="node">通过节点地址访问</Radio>
                      <Radio value="domain" disabled={!data.grants.ingresses}>
                        通过域名访问
                      </Radio>
                      <Radio value="external">申请负载均衡地址</Radio>
                    </>
                  )}
                </Space>
              </Radio.Group>
            </Form.Item>
            {access === 'internal' && (
              <p className="kp-muted">仅生成内部服务地址，个人电脑通常无法直接打开。</p>
            )}
            {access === 'node' && (
              <Alert
                showIcon
                type="warning"
                message="系统自动分配节点端口。适合局域网测试，若节点有公网地址请先确认防火墙，仅放行所需网络。"
              />
            )}
            {access === 'domain' && <DomainFields t={t} data={data} reload={reload} />}
            {access === 'external' && (
              <Alert
                type="warning"
                message="需要集群提供负载均衡器，可能产生云资源费用。实际是否可从公网访问由提供商配置决定。"
              />
            )}
          </section>
          <section className="kp-panel">
            <div className="kp-row">
              <h3>永久保存文件</h3>
              <Switch
                aria-label="永久保存文件"
                checked={storage}
                disabled={!!template?.mount || !storageAvailable}
                onChange={(checked) => {
                  setStorage(checked)
                  if (checked) {
                    setScale(false)
                    form.setFieldValue('replicas', 1)
                  }
                }}
              />
            </div>
            {!storageAvailable ? (
              <p className="kp-muted">当前空间无法新建或复用数据卷。持久化还需要查看自动扩容策略的权限。</p>
            ) : !storage ? (
              <p className="kp-muted">未挂载数据卷。容器重建或更新后，写入容器的文件可能丢失。</p>
            ) : (
              <>
                <div className="kp-form-grid">
                  <Form.Item label="保存目录" name={['storage', 'mount']} rules={required}>
                    <Input readOnly={!!template?.mount} placeholder="/data" />
                  </Form.Item>
                  {reuseVolume && <Form.Item label="选用已有数据卷" name={['storage', 'existing']}
                    rules={createVolume ? [] : [{ required: true, message: '请选择可复用的数据卷' }]}>
                    <Select
                      allowClear={createVolume}
                      placeholder={createVolume ? '新建独占数据卷' : '请选择已有数据卷'}
                      options={data.claims.map((v) => ({
                        value: v.name,
                        label: `${v.name} · ${v.size} · ${v.status}`,
                      }))}
                    />
                  </Form.Item>}
                  {!existing && createVolume && (
                    <>
                      <Form.Item label="新建容量" name={['storage', 'size']} rules={required}>
                        <InputNumber min={1} max={16384} precision={0} addonAfter="GiB" />
                      </Form.Item>
                      <Form.Item label="存储类型" name={['storage', 'class']}>
                        <Select
                          allowClear
                          placeholder="使用集群默认存储"
                          options={data.classes.map((v) => ({
                            value: v.name,
                            label: v.name + (v.default ? '（默认）' : ''),
                          }))}
                        />
                      </Form.Item>
                    </>
                  )}
                </div>
                {existing && <ClaimNotice data={data} selected={existing} />}
                <Alert
                  type="warning"
                  showIcon
                  message="卸载时保留数据卷。挂载目录会遮盖镜像中的同名文件，已有文件不会自动迁移到新卷。"
                  description={`${selectedClass?.local ? '当前为节点本地存储，节点损坏时可能无法恢复。' : ''}${selectedClass?.reclaim === 'Delete' ? '手动删卷可能同时删除底层文件。' : ''}独占卷采用单实例，更新会短暂中断服务。请单独备份重要数据。`}
                />
              </>
            )}
          </section>
          <section className="kp-panel">
            <div className="kp-row">
              <h3>性能与成本</h3>
              <Ask
                t={t}
                label="推荐规格"
                question="请结合当前空间的资源余量，给出部署新应用的初始规格和调整依据。"
              />
            </div>
            <CapacityFields />
            <div className="kp-replica-controls">
              <Form.Item name="replicas" label="初始实例数" rules={required}>
                <InputNumber disabled={storage} min={1} max={100} precision={0} />
              </Form.Item>
              {!storage && scalingAvailable && (
                <Form.Item label="自动扩容" htmlFor="kp-autoscale">
                  <Switch id="kp-autoscale" aria-label="自动扩容" checked={scale} onChange={setScale} />
                </Form.Item>
              )}
            </div>
            {scale && <ScaleFields checkInitial />}
          </section>
          <section className="kp-panel">
            <h3>环境变量</h3>
            <Variables template={template} />
          </section>
          <Collapse
            items={[
              {
                key: 'check',
                label: '健康检查（默认检查端口是否可连接）',
                children: (
                  <Form.Item
                    name="healthPath"
                    label="HTTP 就绪检查路径"
                    extra="留空检查 TCP 端口。网站或接口可填写一个不需要登录的健康检查路径。"
                  >
                    <Input placeholder="/health" />
                  </Form.Item>
                ),
              },
            ]}
          />
          {problem && <Alert style={{ marginTop: 16 }} message={problem} type="error" showIcon />}
          <div className="kp-toolbar kp-wizard-footer">
            <Button
              type="primary"
              htmlType="submit"
              icon={<SafetyCertificateOutlined />}
              loading={busy === 'preview'}
            >
              检查配置并预览
            </Button>
            <Button onClick={back}>取消</Button>
            <span className="kp-muted">预检不会创建应用。</span>
          </div>
        </Form>
      </div>
      {plan && (
        <>
          <div className="kp-summary">
            <Environment cluster={cluster} ns={t.ns} />
          </div>
          <section className="kp-panel">
            <h3>即将发布 {plan.request.name}</h3>
            <p>
              镜像 {plan.request.image} · 端口 {plan.request.port} · {accessNames[plan.request.access]}
            </p>
            <p>
              {plan.request.replicas} 个实例，每个上限 {plan.request.resources.cpu} 毫核 /{' '}
              {plan.request.resources.memory} MiB
            </p>
            {plan.request.domain && (
              <p>
                域名 {plan.request.domain} · {plan.request.tls ? 'HTTPS' : 'HTTP'}
              </p>
            )}
            {plan.request.storage && (
              <p>
                数据卷 {plan.request.storage.existing || plan.request.storage.size + ' GiB'} →{' '}
                {plan.request.storage.mount}
              </p>
            )}
            {!!plan.request.env?.length && (
              <p>环境变量 {plan.request.env.map((v) => v.name).join('、')}（值已隐藏）</p>
            )}
            <div className="kp-toolbar">
              {plan.check.steps.map((v) => (
                <Tag key={v} color="success" icon={<CheckCircleOutlined />}>
                  {v.startsWith('敏感变量') ? '敏感变量' : v}
                </Tag>
              ))}
            </div>
            <p className="kp-muted">集群已接受预检，实际镜像下载和启动状态将在发布后核实。</p>
          </section>
          {plan.check.warnings?.map((v) => (
            <Alert key={v} type="warning" showIcon message={v} />
          ))}
          <Checkbox checked={ack} onChange={(e) => setAck(e.target.checked)}>
            我已核对{envName(cluster)}环境、项目空间、访问范围和存储方式
          </Checkbox>
          <div className="kp-toolbar">
            <Button onClick={() => setPlan(undefined)} disabled={!!busy}>
              返回修改
            </Button>
            <Button
              type="primary"
              icon={<ArrowRightOutlined />}
              loading={busy === 'deploy'}
              disabled={!ack}
              onClick={submit}
            >
              确认发布
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
