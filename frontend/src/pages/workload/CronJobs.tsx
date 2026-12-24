import { useLayoutEffect, useRef, useState } from 'react'
import {
  Alert, Card, Table, Tag, Button, Space, Typography, Select, Input, message, Popconfirm,
  Modal, Form, InputNumber, Divider, Row, Col, Switch, Radio, Tooltip
} from 'antd'
import {
  SyncOutlined, DeleteOutlined, SearchOutlined, PlusOutlined, EditOutlined, CodeOutlined,
  PauseCircleOutlined, PlayCircleOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useAuthStore } from '../../stores/auth'
import { useScopedWorkloadList } from './useScopedWorkloadList'
import { useBatchSelection, workloadRowKey } from './useBatchSelection'
import { runJobBatch } from './jobBatch'
import { formResources } from './workloadForms'
import { get, post, put, del } from '../../api/request'

const { Title, Text } = Typography
const { TextArea } = Input

interface CronJob {
  uid: string
  generation: number
  name: string
  namespace: string
  schedule: string
  suspend: boolean
  active: number
  last_schedule: string
  age: string
  images: string[]
  command?: string[]
  args?: string[]
}

// 根据表单值生成 cron 表达式
const buildCronExpression = (values: any): string => {
  const { scheduleType, dayOfMonth,
    everyNMinutes, everyNHours, specificDays, specificTime } = values

  switch (scheduleType) {
    case 'every_minute':
      return `*/${everyNMinutes || 1} * * * *`
    case 'every_hour':
      return `0 */${everyNHours || 1} * * *`
    case 'daily':
      return `${specificTime?.minute || 0} ${specificTime?.hour || 0} * * *`
    case 'weekly':
      return `${specificTime?.minute || 0} ${specificTime?.hour || 0} * * ${specificDays || 0}`
    case 'monthly':
      return `${specificTime?.minute || 0} ${specificTime?.hour || 0} ${dayOfMonth || 1} * *`
    case 'custom':
      return (values.customSchedule ?? values.schedule ?? '').trim()
    default:
      return ''
  }
}

// 解析 cron 表达式为中文描述
const parseCronToText = (cron: string): string => {
  if (!cron) return ''
  const parts = cron.split(' ')
  if (parts.length !== 5) return cron

  const [min, hour, dom, month, dow] = parts
  const descriptions: string[] = []

  if (min === '*') descriptions.push('每分钟')
  else if (min.startsWith('*/')) descriptions.push(`每 ${min.slice(2)} 分钟`)
  else descriptions.push(`第 ${min} 分钟`)

  if (hour === '*') descriptions.push('每小时')
  else if (hour.startsWith('*/')) descriptions.push(`每 ${hour.slice(2)} 小时`)
  else descriptions.push(`${hour} 时`)

  if (dom !== '*') descriptions.push(`${dom} 日`)
  if (month !== '*') descriptions.push(`${month} 月`)

  if (dow !== '*') {
    const weekDays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    const dayIndex = parseInt(dow)
    if (!isNaN(dayIndex) && dayIndex >= 0 && dayIndex <= 6) {
      descriptions.push(weekDays[dayIndex])
    } else {
      descriptions.push(dow)
    }
  }

  return descriptions.join('，')
}

// 解析命令参数
const parseCommandArgs = (cmd: string, args: string) => {
  let command: string[] = []
  let parsedArgs: string[] = []

  if (cmd) {
    try {
      if (cmd.trim().startsWith('[')) {
        command = JSON.parse(cmd)
      } else {
        command = cmd.trim().split(/\s+/)
      }
    } catch {
      command = cmd.trim().split(/\s+/)
    }
  }

  if (args) {
    try {
      if (args.trim().startsWith('[')) {
        parsedArgs = JSON.parse(args)
      } else {
        parsedArgs = parseQuotedArgs(args.trim())
      }
    } catch {
      parsedArgs = parseQuotedArgs(args.trim())
    }
  }

  return { command, args: parsedArgs }
}

const parseQuotedArgs = (input: string): string[] => {
  const result: string[] = []
  let current = ''
  let inQuote = false
  let quoteChar = ''

  for (let i = 0; i < input.length; i++) {
    const char = input[i]
    if (inQuote) {
      if (char === quoteChar) {
        inQuote = false
      } else {
        current += char
      }
    } else {
      if (char === '"' || char === "'") {
        inQuote = true
        quoteChar = char
      } else if (char === ' ' || char === '\t') {
        if (current) {
          result.push(current)
          current = ''
        }
      } else {
        current += char
      }
    }
  }
  if (current) {
    result.push(current)
  }
  return result
}

const loadCronJobs = (id: number, ns?: string) =>
  get<{ data: CronJob[] }>(`/clusters/${id}/workloads/cronjobs`, { params: { ns } })

const CronJobManagement: React.FC = () => {
  const {
    rows, loading, tableLocale, refresh, isCurrent, canView, scopeKey, canSelectNamespace, acceptsNamespace, label,
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace,
  } = useScopedWorkloadList('cronjobs', loadCronJobs)
  const canCreate = useAuthStore(s => s.hasPermission('cronjobs', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('cronjobs', 'edit'))
  const canDelete = useAuthStore(s => s.hasPermission('cronjobs', 'delete'))
  const canReadYAML = useAuthStore(s => s.hasPermission('deployments', 'view'))
  const canBatch = canDelete || canEdit
  const {
    searchText, setSearchText, selectedRowKeys, setSelectedRowKeys, dataSource, pagination, isSelectionCurrent,
  } = useBatchSelection(rows, selectedCluster, selectedNamespace, loading || !canBatch)
  const selected = rows.filter(row => selectedRowKeys.includes(workloadRowKey(row)))
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [editingJob, setEditingJob] = useState<CronJob | null>(null)
  const [yaml, setYaml] = useState<{ target: string; content: string }>()
  const [saving, setSaving] = useState(false)
  const yamlRequest = useRef(0)
  const [form] = Form.useForm()
  const [editForm] = Form.useForm()
  const scheduleType = Form.useWatch('scheduleType', form)
  const editScheduleType = Form.useWatch('scheduleType', editForm)
  const base = `/clusters/${selectedCluster}/workloads/cronjobs`

  useLayoutEffect(() => {
    yamlRequest.current++
    setCreateModalVisible(false)
    setEditingJob(null)
    setYaml(undefined)
    setSaving(false)
  }, [scopeKey])

  const handleCreate = async (values: any) => {
    if (!canCreate || saving || !acceptsNamespace(values.namespace)) return
    const schedule = buildCronExpression(values)
    if (!schedule) {
      message.warning('请填写调度规则')
      return
    }
    const { command, args } = parseCommandArgs(values.command || '', values.args || '')
    setSaving(true)
    try {
      await post(base, {
        namespace: values.namespace, name: values.name, schedule, image: values.image,
        command, args, suspend: !!values.suspend, resources: formResources(values),
        successful_history: values.successfulHistory, failed_history: values.failedHistory,
      }, { params: { ns: values.namespace } })
      if (!isCurrent()) return
      message.success('CronJob 创建成功')
      setCreateModalVisible(false)
      form.resetFields()
      await refresh()
    } catch {
      // Preserve the draft when submission fails.
    } finally {
      if (isCurrent()) setSaving(false)
    }
  }

  const handleEdit = (record: CronJob) => {
    if (!canEdit || !isCurrent()) return
    yamlRequest.current++
    editForm.resetFields()
    editForm.setFieldsValue({
      namespace: record.namespace, name: record.name, image: record.images?.[0] || '',
      command: record.command?.length ? JSON.stringify(record.command) : '',
      args: record.args?.length ? JSON.stringify(record.args) : '',
      suspend: record.suspend, scheduleType: 'custom', customSchedule: record.schedule,
    })
    setEditingJob(record)
  }

  const update = (job: CronJob, patch: object) =>
    put(`${base}/${workloadRowKey(job)}`, { uid: job.uid, generation: job.generation, ...patch })
  const remove = (job: CronJob) =>
    del(`${base}/${workloadRowKey(job)}`, { params: { uid: job.uid } })

  const handleUpdate = async (values: any) => {
    if (!canEdit || !editingJob || !isCurrent() || saving) return
    const schedule = buildCronExpression(values)
    if (!schedule) {
      message.warning('请填写调度规则')
      return
    }
    const { command, args } = parseCommandArgs(values.command || '', values.args || '')
    setSaving(true)
    try {
      await update(editingJob, { schedule, image: values.image, command, args, suspend: !!values.suspend })
      if (!isCurrent()) return
      message.success('CronJob 更新成功')
      setEditingJob(null)
      await refresh()
    } catch {
      // Preserve the draft after a conflict.
    } finally {
      if (isCurrent()) setSaving(false)
    }
  }

  const handleViewYAML = async (record: CronJob) => {
    if (!canReadYAML || !canView || !isCurrent()) return
    const request = ++yamlRequest.current
    const target = workloadRowKey(record)
    try {
      const { data } = await get<{ data: { yaml: string } }>(
        `/clusters/${selectedCluster}/workloads/yaml/cronjobs/${target}`
      )
      if (isCurrent() && request === yamlRequest.current) setYaml({ target, content: data.yaml })
    } catch {
      if (isCurrent() && request === yamlRequest.current) message.error('获取 YAML 失败')
    }
  }

  const handleToggleSuspend = async (record: CronJob) => {
    if (!canEdit || !isCurrent()) return
    try {
      await update(record, { suspend: !record.suspend })
      if (!isCurrent()) return
      message.success(record.suspend ? '已恢复调度' : '已暂停调度')
      await refresh()
    } catch { message.error('操作失败') }
  }

  const handleBatch = (action: '删除' | '暂停' | '恢复') => {
    if (!(action === '删除' ? canDelete : canEdit) || !isSelectionCurrent()) return
    const targets = selected.filter(row => action === '删除' || row.suspend === (action === '恢复'))
    if (!targets.length) return
    Modal.confirm({
      title: `批量${action} CronJob`,
      content: <div>{label}{targets.map(row => <p key={workloadRowKey(row)}>{workloadRowKey(row)}</p>)}</div>,
      okText: action,
      okType: action === '删除' ? 'danger' : 'primary',
      onOk: async () => {
        const current = () => isCurrent() && isSelectionCurrent()
        if (!current()) {
          message.warning('列表或选择已变化，请重新确认')
          return
        }
        const { succeeded, failed, skipped } = await runJobBatch(targets, current,
          row => action === '删除' ? remove(row) : update(row, { suspend: action === '暂停' }))
        if (failed.length || skipped) {
          Modal.warning({
            title: `已提交${action} ${succeeded} 项，失败 ${failed.length} 项，未操作 ${skipped} 项`,
            content: failed.map(key => <p key={key}>{key}</p>),
          })
        } else message.success(`已提交${action} ${succeeded} 个 CronJob`)
        if (current()) {
          setSelectedRowKeys([])
          await refresh()
        }
      },
    })
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看 CronJob 的权限。" />

  const columns: ColumnsType<CronJob> = [
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    {
      title: '调度规则', dataIndex: 'schedule', key: 'schedule',
      render: (s) => (
        <div>
          <Tag>{s}</Tag>
          <br />
          <Text type="secondary" style={{ fontSize: 12 }}>{parseCronToText(s)}</Text>
        </div>
      )
    },
    { title: '状态', dataIndex: 'suspend', key: 'suspend', render: (v) => v ? <Tag color="warning">暂停</Tag> : <Tag color="success">运行中</Tag> },
    { title: 'Active', dataIndex: 'active', key: 'active' },
    { title: '最后调度', dataIndex: 'last_schedule', key: 'last_schedule', render: (v) => v || '-' },
    { title: '镜像', dataIndex: 'images', key: 'images', render: (imgs: string[]) => imgs?.map(i => <Tag key={i}>{i}</Tag>) },
    { title: '年龄', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action', width: 200,
      render: (_, record) => (
        <Space size="small">
          {canEdit && <Tooltip title={record.suspend ? '恢复调度' : '暂停调度'}>
            <Button
              type="link"
              icon={record.suspend ? <PlayCircleOutlined /> : <PauseCircleOutlined />}
              onClick={() => handleToggleSuspend(record)}
            />
          </Tooltip>}
          {canEdit && <Tooltip title="图形编辑">
            <Button type="link" icon={<EditOutlined />} onClick={() => handleEdit(record)} />
          </Tooltip>}
          {canReadYAML && <Tooltip title="查看 YAML">
            <Button type="link" icon={<CodeOutlined />} onClick={() => handleViewYAML(record)} />
          </Tooltip>}
          {canDelete && <Popconfirm title="确定删除 CronJob？" description={`${label} / ${workloadRowKey(record)}`} onConfirm={() => handleDelete(record)}>
            <Button type="link" danger icon={<DeleteOutlined />} />
          </Popconfirm>}
        </Space>
      ),
    },
  ]

  const handleDelete = async (record: CronJob) => {
    if (!canDelete || !isCurrent()) return
    try {
      await remove(record)
      if (!isCurrent()) return
      message.success('删除请求已提交')
      await refresh()
    } catch (e) { console.error(e) }
  }

  // 渲染调度规则表单
  const renderScheduleForm = (prefix: string = '') => {
    const type = prefix ? editScheduleType : scheduleType
    return (
      <>
        <Form.Item name="scheduleType" label="调度频率" initialValue="daily">
          <Radio.Group>
            <Radio.Button value="every_minute">每N分钟</Radio.Button>
            <Radio.Button value="every_hour">每N小时</Radio.Button>
            <Radio.Button value="daily">每天</Radio.Button>
            <Radio.Button value="weekly">每周</Radio.Button>
            <Radio.Button value="monthly">每月</Radio.Button>
            <Radio.Button value="custom">自定义</Radio.Button>
          </Radio.Group>
        </Form.Item>

        {type === 'every_minute' && (
          <Form.Item name="everyNMinutes" label="间隔分钟数" initialValue={5}>
            <InputNumber min={1} max={59} style={{ width: 200 }} addonAfter="分钟" />
          </Form.Item>
        )}

        {type === 'every_hour' && (
          <Form.Item name="everyNHours" label="间隔小时数" initialValue={1}>
            <InputNumber min={1} max={23} style={{ width: 200 }} addonAfter="小时" />
          </Form.Item>
        )}

        {type === 'daily' && (
          <Space>
            <Form.Item name={['specificTime', 'hour']} label="小时" initialValue={0}>
              <InputNumber min={0} max={23} style={{ width: 100 }} addonAfter="时" />
            </Form.Item>
            <Form.Item name={['specificTime', 'minute']} label="分钟" initialValue={0}>
              <InputNumber min={0} max={59} style={{ width: 100 }} addonAfter="分" />
            </Form.Item>
          </Space>
        )}

        {type === 'weekly' && (
          <>
            <Form.Item name="specificDays" label="星期几" initialValue="1">
              <Select style={{ width: 200 }} options={[
                { label: '周日', value: '0' },
                { label: '周一', value: '1' },
                { label: '周二', value: '2' },
                { label: '周三', value: '3' },
                { label: '周四', value: '4' },
                { label: '周五', value: '5' },
                { label: '周六', value: '6' },
              ]} />
            </Form.Item>
            <Space>
              <Form.Item name={['specificTime', 'hour']} label="小时" initialValue={0}>
                <InputNumber min={0} max={23} style={{ width: 100 }} addonAfter="时" />
              </Form.Item>
              <Form.Item name={['specificTime', 'minute']} label="分钟" initialValue={0}>
                <InputNumber min={0} max={59} style={{ width: 100 }} addonAfter="分" />
              </Form.Item>
            </Space>
          </>
        )}

        {type === 'monthly' && (
          <>
            <Form.Item name="dayOfMonth" label="几号" initialValue={1}>
              <InputNumber min={1} max={31} style={{ width: 200 }} addonAfter="号" />
            </Form.Item>
            <Space>
              <Form.Item name={['specificTime', 'hour']} label="小时" initialValue={0}>
                <InputNumber min={0} max={23} style={{ width: 100 }} addonAfter="时" />
              </Form.Item>
              <Form.Item name={['specificTime', 'minute']} label="分钟" initialValue={0}>
                <InputNumber min={0} max={59} style={{ width: 100 }} addonAfter="分" />
              </Form.Item>
            </Space>
          </>
        )}

        {type === 'custom' && (
          <Form.Item name={prefix ? 'customSchedule' : 'schedule'} label="Cron 表达式" rules={[{ required: true, whitespace: true, message: '请输入 Cron 表达式' }]}>
            <Input placeholder="0 2 * * *" addonAfter={<Text type="secondary">分 时 日 月 周</Text>} />
          </Form.Item>
        )}
      </>
    )
  }

  // 渲染容器配置表单
  const renderContainerForm = (showResources: boolean = true) => (
    <>
      <Form.Item name="image" label="镜像" rules={[{ required: true }]}>
        <Input placeholder="例如: busybox:latest" />
      </Form.Item>
      <Form.Item name="command" label="入口命令 (Command)" help="例如: /bin/sh 或 /bin/bash">
        <Input placeholder="/bin/sh" />
      </Form.Item>
      <Form.Item name="args" label="参数 (Args)" help="支持 JSON 数组: [&quot;-c&quot;, &quot;echo hello&quot;] 或带引号: -c &quot;for i in ...&quot;">
        <TextArea rows={3} placeholder={'例如: -c "for i in 9 8 7 6 5 4 3 2 1; do echo $i; sleep 3; done"'} />
      </Form.Item>
      {showResources && (
        <>
          <Divider>资源配额</Divider>
          <Row gutter={16}>
            <Col span={6}>
              <Form.Item name="cpuRequest" label="CPU 请求" initialValue="100m">
                <Input placeholder="100m" />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="cpuLimit" label="CPU 限制" initialValue="200m">
                <Input placeholder="200m" />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="memoryRequest" label="内存请求" initialValue="128Mi">
                <Input placeholder="128Mi" />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="memoryLimit" label="内存限制" initialValue="256Mi">
                <Input placeholder="256Mi" />
              </Form.Item>
            </Col>
          </Row>
        </>
      )}
    </>
  )

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>CronJob</Title>
        <Space wrap>
          <Select value={selectedCluster || undefined} onChange={setSelectedCluster} style={{ width: 200 }}
            placeholder="选择集群" options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))} />
          <Select value={selectedNamespace || undefined} onChange={setSelectedNamespace} style={{ width: 150 }}
            placeholder="所有命名空间" allowClear options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          <Input placeholder="搜索..." prefix={<SearchOutlined />} value={searchText} onChange={(e) => setSearchText(e.target.value)} style={{ width: 200 }} />
          <Button disabled={!selectedCluster || !canView} icon={<SyncOutlined />} onClick={refresh}>刷新</Button>
          {canCreate && <Button type="primary" icon={<PlusOutlined />} disabled={!canSelectNamespace}
            onClick={() => { yamlRequest.current++; setCreateModalVisible(true) }}>创建</Button>}
        </Space>
      </div>

      {/* 批量操作栏 */}
      {canBatch && selectedRowKeys.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <Space wrap>
            <Text strong>已选择 {selectedRowKeys.length} 项</Text>
            {canEdit && <Button icon={<PauseCircleOutlined />} disabled={loading || !selected.some(row => !row.suspend)}
              onClick={() => handleBatch('暂停')}>批量暂停</Button>}
            {canEdit && <Button icon={<PlayCircleOutlined />} disabled={loading || !selected.some(row => row.suspend)}
              onClick={() => handleBatch('恢复')}>批量恢复</Button>}
            {canDelete && <Button danger disabled={loading} icon={<DeleteOutlined />} onClick={() => handleBatch('删除')}>批量删除</Button>}
            <Button type="link" onClick={() => setSelectedRowKeys([])}>取消选择</Button>
          </Space>
        </Card>
      )}

      <Card>
        <Table
          scroll={{ x: 'max-content' }}
          columns={canBatch || canReadYAML ? columns : columns.filter(c => c.key !== 'action')}
          dataSource={dataSource}
          pagination={pagination}
          rowKey={workloadRowKey}
          loading={loading}
          locale={tableLocale}
          rowSelection={canBatch ? { selectedRowKeys, onChange: setSelectedRowKeys } : undefined}
        />
      </Card>

      {/* 创建 Modal */}
      <Modal title="创建 CronJob" open={canCreate && createModalVisible} confirmLoading={saving} onCancel={() => { setCreateModalVisible(false); form.resetFields() }} onOk={() => form.submit()} width={700}>
        <Form key={scopeKey} form={form} clearOnDestroy layout="vertical" initialValues={{ namespace: selectedNamespace || undefined }} onFinish={handleCreate}>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="namespace" label="命名空间" rules={[{ required: true }]}>
                <Select disabled={!!selectedNamespace} options={namespaces.map(ns => ({ label: ns, value: ns }))} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="name" label="名称" rules={[{ required: true }]}>
                <Input placeholder="例如: daily-backup" />
              </Form.Item>
            </Col>
          </Row>

          <Divider>调度规则</Divider>
          {renderScheduleForm()}

          <Divider>容器配置</Divider>
          {renderContainerForm()}

          <Row gutter={16}>
            <Col span={8}>
              <Form.Item name="suspend" label="暂停" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="successfulHistory" label="成功历史数" initialValue={3}>
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item name="failedHistory" label="失败历史数" initialValue={1}>
                <InputNumber min={0} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Modal>

      {/* 编辑 Modal (图形化) */}
      <Modal title="编辑 CronJob" open={canEdit && !!editingJob} confirmLoading={saving} forceRender onCancel={() => { setEditingJob(null); editForm.resetFields() }} onOk={() => editForm.submit()} width={700}>
        <Form form={editForm} layout="vertical" onFinish={handleUpdate}>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="namespace" label="命名空间">
                <Input disabled />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="name" label="名称">
                <Input disabled />
              </Form.Item>
            </Col>
          </Row>

          <Divider>调度规则</Divider>
          {renderScheduleForm('edit')}

          <Divider>容器配置</Divider>
          {renderContainerForm(false)}

          <Form.Item name="suspend" label="暂停" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal title={`CronJob YAML · ${yaml?.target ?? ''}`} open={!!yaml && canReadYAML && canView}
        onCancel={() => setYaml(undefined)} footer={null} width={800}>
        <TextArea value={yaml?.content} readOnly rows={20} style={{ fontFamily: 'monospace', fontSize: 12 }} />
      </Modal>
    </div>
  )
}

export default CronJobManagement
