import { useState, useEffect, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import {
  Card,
  Table,
  Button,
  Space,
  Typography,
  message,
  Tag,
  Modal,
  Form,
  Input,
  Select,
  InputNumber,
  Tooltip,
  Descriptions,
  List,
  Alert,
  Segmented,
  Switch,
} from 'antd'
import {
  PlusOutlined,
  SyncOutlined,
  StopOutlined,
  ReloadOutlined,
  EyeOutlined,
  FileTextOutlined,
  FormOutlined,
  CodeOutlined,
  CopyOutlined,
  DeleteOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import type { Cluster } from '../../api/cluster'
import { getNamespaceNames } from '../../api/workload'
import { useAuthStore } from '../../stores/auth'
import { allClusters, clusterName } from '../apps/scope'
import {
  listTasks,
  createTask,
  cancelTask,
  retryTask,
  deleteTask,
  getTask,
  listQueues,
  Task,
  TaskQueue,
  TaskLog,
} from '../../api/scheduler'
import { useInterval } from '../../hooks/useInterval'
import { ModuleHealthAlert } from '../../components/ModuleHealthAlert'

const { Title, Text } = Typography
const { TextArea } = Input
const TASK_REFRESH_MS = 10000

// YAML 示例模板
const YAML_TEMPLATES = {
  job: `# KubePilot 任务调度 - Job 模板
name: my-task
priority: 100
image: nginx:latest
command: ["/bin/sh", "-c"]
args: ["echo hello && sleep 10"]
cpu: "100m"
memory: "128Mi"
gpu: 0
replicas: 1
timeout: 3600
max_retry: 3`,
  gpu: `# KubePilot 任务调度 - GPU 训练任务模板
name: training-task
priority: 200
image: nvidia/cuda:11.8-base
command: ["/bin/sh", "-c"]
args: ["nvidia-smi && python train.py"]
cpu: "2"
memory: "4Gi"
gpu: 1
gpu_type: "nvidia.com/gpu"
replicas: 1
timeout: 7200
max_retry: 1`,
}

// 简单 YAML 解析器（将 YAML 转换为 JSON）
const parseYAML = (yamlStr: string): any => {
  const result: any = {}
  const lines = yamlStr.split('\n')

  for (const line of lines) {
    // 跳过注释和空行
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    // 解析 key: value
    const colonIndex = trimmed.indexOf(':')
    if (colonIndex === -1) continue

    const key = trimmed.substring(0, colonIndex).trim()
    let value: any = trimmed.substring(colonIndex + 1).trim()

    // 处理特殊值
    if (value === 'true') value = true
    else if (value === 'false') value = false
    else if (value === 'null' || value === '') value = null
    else if (/^\d+$/.test(value)) value = parseInt(value)
    else if (/^\d+\.\d+$/.test(value)) value = parseFloat(value)
    // 处理数组格式 [item1, item2]
    else if (value.startsWith('[') && value.endsWith(']')) {
      try {
        value = JSON.parse(value)
      } catch {
        // 保持原样
      }
    }
    // 去除引号
    else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }

    result[key] = value
  }

  return result
}

// Kubernetes passes argv verbatim. A shell's -c consumes one script argument.
function taskCommand(rawCommand?: string | string[], rawArgs?: string | string[]) {
  const words = (text?: string) => text?.trim() ? text.trim().split(/\s+/) : []
  const command = Array.isArray(rawCommand) ? rawCommand : words(rawCommand)
  const shellScript = command.length === 2 && command[1] === '-c' &&
    /(^|\/)(sh|bash|dash|ash|ksh|zsh)$/.test(command[0])
  const args = Array.isArray(rawArgs) ? rawArgs : shellScript && rawArgs?.trim() ? [rawArgs] : words(rawArgs)
  return { command, args }
}

const Tasks: React.FC = () => {
  const account = useAuthStore(s => s.user?.id)
  const canCreate = useAuthStore(s => s.hasPermission('scheduler', 'create'))
  const canExecute = useAuthStore(s => s.hasPermission('scheduler', 'execute'))
  const canDelete = useAuthStore(s => s.hasPermission('scheduler', 'delete'))
  const canReadSpaces = useAuthStore(s => s.hasPermission('namespaces', 'view'))
  const canViewJobs = useAuthStore(s => s.hasPermission('jobs', 'view'))
  const [tasks, setTasks] = useState<Task[]>([])
  const [queues, setQueues] = useState<TaskQueue[]>([])
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [loading, setLoading] = useState(false)
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [statusFilter, setStatusFilter] = useState<string>()
  const [queueFilter, setQueueFilter] = useState<number | undefined>()
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [detailModalVisible, setDetailModalVisible] = useState(false)
  const [selectedTask, setSelectedTask] = useState<Task | null>(null)
  const [taskLogs, setTaskLogs] = useState<TaskLog[]>([])
  const [selectedTasks, setSelectedTasks] = useState<Task[]>([])
  const selection = useRef<Task[] | null>(null)
  const sequence = useRef(0)
  const [form] = Form.useForm()
  const clusterId: number | undefined = Form.useWatch('cluster_id', form)
  const queueId: number | undefined = Form.useWatch('queue_id', form)
  const namespace: string | undefined = Form.useWatch('namespace', form)
  const [spaces, setSpaces] = useState<{ id: number; names: string[] }>()
  const names = spaces?.id === clusterId ? spaces?.names : undefined
  const activeQueues = queues.filter(q => q.status === 'active')

  // YAML 模式状态
  const [createMode, setCreateMode] = useState<'form' | 'yaml'>('form')
  const [yamlDraft, setYamlDraft] = useState<string>()
  const [yamlError, setYamlError] = useState<string>('')
  const [selectedTemplate, setSelectedTemplate] = useState<keyof typeof YAML_TEMPLATES>('job')
  const yamlContent = yamlDraft ?? [
    `queue_id: ${queueId ?? ''}`,
    `cluster_id: ${clusterId ?? ''}`,
    `namespace: ${namespace ? JSON.stringify(namespace) : ''}`,
    YAML_TEMPLATES[selectedTemplate],
  ].join('\n')
  const [autoRefresh, setAutoRefresh] = useState(true)

  const query = useMemo(() => ({ page, size: pageSize, queue_id: queueFilter, status: statusFilter }),
    [page, pageSize, queueFilter, statusFilter])
  const currentQuery = useRef<typeof query | null>(null)
  useLayoutEffect(() => {
    currentQuery.current = query
    setSelectedTasks([])
    setTasks([])
    return () => {
      currentQuery.current = null
      sequence.current++
    }
  }, [query, account])
  useLayoutEffect(() => {
    selection.current = canDelete && !loading ? selectedTasks : null
    return () => { selection.current = null }
  }, [selectedTasks, canDelete, loading])

  const fetchTasks = useCallback(async () => {
    if (currentQuery.current !== query) return
    const request = ++sequence.current
    setLoading(true)
    try {
      const res = await listTasks(query)
      if (request !== sequence.current) return
      const rows = res.data || []
      setTasks(rows)
      setTotal(res.total || 0)
      const lastPage = Math.max(1, Math.ceil((res.total || 0) / query.size))
      if (query.page > lastPage) setPage(lastPage)
      setSelectedTasks(previous => previous.filter(chosen =>
        rows.some(row => row.id === chosen.id && row.task_id === chosen.task_id)))
    } catch (error) {
      if (request !== sequence.current) return
      setTasks([])
      setTotal(0)
      setSelectedTasks([])
      console.error('Failed to fetch tasks:', error)
    } finally {
      if (request === sequence.current) setLoading(false)
    }
  }, [query])

  useEffect(() => {
    fetchQueues()
  }, [account])

  useEffect(() => {
    fetchTasks()
  }, [fetchTasks, account])

  useInterval(() => { fetchTasks() }, TASK_REFRESH_MS, autoRefresh)

  useEffect(() => {
    if (!canCreate || !createModalVisible) return
    let active = true
    setClusters([])
    allClusters().then(list => {
      if (!active) return
      setClusters(list)
      if (list.length === 1) form.setFieldValue('cluster_id', list[0].id)
    }).catch(() => { if (active) message.error('无法读取可用集群') })
    return () => { active = false }
  }, [account, form, canCreate, createModalVisible])

  useEffect(() => {
    setSpaces(undefined)
    if (!createModalVisible || !canCreate || !canReadSpaces || !clusterId) return
    let active = true
    getNamespaceNames(clusterId).then(res => {
      if (!active) return
      const names = res.data || []
      setSpaces({ id: clusterId, names })
      if (names.length === 1) form.setFieldValue('namespace', names[0])
    }).catch(() => {
      if (!active) return
      setSpaces({ id: clusterId, names: [] })
      message.error('无法读取命名空间')
    })
    return () => { active = false }
  }, [account, form, clusterId, canReadSpaces, canCreate, createModalVisible])

  const fetchQueues = async () => {
    try {
      const res = await listQueues()
      setQueues(res.data || [])
    } catch (error) {
      console.error('Failed to fetch queues:', error)
    }
  }

  const closeCreate = () => {
    setCreateModalVisible(false)
    form.resetFields()
    setYamlDraft(undefined)
    setSelectedTemplate('job')
    setYamlError('')
    setCreateMode('form')
  }

  // Both editors must send an explicit target. The scheduler defaults an
  // omitted namespace to "default", which may not be one of this user's spaces.
  const targetError = async (target: { cluster_id: number; queue_id: number; namespace?: string }) => {
    if (!activeQueues.some(q => q.id === target.queue_id)) return '请选择可用队列'
    if (!clusters.some(c => c.id === target.cluster_id)) return '请选择可用集群'
    const ns = target.namespace
    if (typeof ns !== 'string' || !ns.trim() || ns.trim() !== ns) return '请明确填写命名空间 namespace'
    if (canReadSpaces) {
      const available = target.cluster_id === clusterId ? names : (await getNamespaceNames(target.cluster_id)).data
      if (!available?.includes(ns)) return '请选择当前集群已授权的命名空间'
    }
  }

  // 表单模式提交
  const handleFormSubmit = async (values: any) => {
    if (!canCreate) return
    try {
      const error = await targetError(values)
      if (error) return message.warning(error)
      await createTask({
        ...values,
        task_type: 'job', // 默认为 Job 类型
        ...taskCommand(values.command, values.args),
      })
      message.success('任务已提交')
      closeCreate()
      fetchTasks()
    } catch (error) {
      message.error('提交失败')
    }
  }

  // YAML 模式提交
  const handleYamlSubmit = async () => {
    if (!canCreate) return
    setYamlError('')

    try {
      // 解析 YAML
      const parsed = parseYAML(yamlContent)

      // 验证必填字段
      if (!parsed.name) {
        setYamlError('缺少必填字段: name')
        return
      }
      if (!parsed.queue_id) {
        setYamlError('缺少必填字段: queue_id')
        return
      }
      if (!parsed.cluster_id) {
        setYamlError('缺少必填字段: cluster_id')
        return
      }
      if (!parsed.image) {
        setYamlError('缺少必填字段: image')
        return
      }
      const error = await targetError(parsed)
      if (error) {
        setYamlError(error)
        return
      }

      await createTask({
        name: parsed.name,
        queue_id: parsed.queue_id,
        cluster_id: parsed.cluster_id,
        task_type: 'job', // 默认为 Job 类型
        priority: parsed.priority || 0,
        image: parsed.image,
        ...taskCommand(parsed.command, parsed.args),
        cpu: parsed.cpu || '100m',
        memory: parsed.memory || '128Mi',
        gpu: parsed.gpu || 0,
        gpu_type: parsed.gpu_type || '',
        replicas: parsed.replicas || 1,
        min_replicas: parsed.min_replicas || 1,
        namespace: parsed.namespace,
        timeout: parsed.timeout || 3600,
        max_retry: parsed.max_retry || 3,
        env_vars: parsed.env_vars,
      })

      message.success('任务已提交')
      closeCreate()
      fetchTasks()
    } catch (error: any) {
      setYamlError(error.message || '提交失败')
    }
  }

  // 复制 YAML
  const handleCopyYaml = () => {
    navigator.clipboard.writeText(yamlContent)
    message.success('已复制到剪贴板')
  }

  // 切换模板
  const handleTemplateChange = (template: keyof typeof YAML_TEMPLATES) => {
    setSelectedTemplate(template)
    setYamlDraft(undefined)
    setYamlError('')
  }

  const handleCancel = async (id: number) => {
    Modal.confirm({
      title: '确认取消',
      content: '确定要取消此任务吗？',
      onOk: async () => {
        try {
          await cancelTask(id)
          message.success('任务已取消')
          fetchTasks()
        } catch (error) {
          message.error('取消失败')
        }
      },
    })
  }

  const handleRetry = async (id: number) => {
    try {
      await retryTask(id)
      message.success('任务已重新提交')
      fetchTasks()
    } catch (error) {
      message.error('重试失败')
    }
  }

  const handleDelete = async (id: number) => {
    Modal.confirm({
      title: '确认删除',
      content: '确定要删除此任务吗？',
      onOk: async () => {
        try {
          await deleteTask(id)
          message.success('任务已删除')
          fetchTasks()
        } catch (error) {
          message.error('删除失败')
        }
      },
    })
  }

  const handleBatchDelete = () => {
    const current = () => selection.current === selectedTasks
    if (!current() || !selectedTasks.length) return
    Modal.confirm({
      title: '批量删除',
      content: <div>
        确定要删除当前页选中的 {selectedTasks.length} 个任务吗？
        {selectedTasks.map(task => <p key={task.id}>{task.namespace} / {task.name} · {task.task_id}</p>)}
      </div>,
      okText: '删除',
      okType: 'danger',
      onOk: async () => {
        if (!current()) {
          message.warning('任务列表或选择已变化，请重新确认')
          return
        }
        let success = 0
        let failed = 0
        for (const task of selectedTasks) {
          if (!current()) break
          try {
            await deleteTask(task.id)
            success++
          } catch { failed++ }
        }
        const skipped = selectedTasks.length - success - failed
        if (failed || skipped) message.warning(`已删除 ${success} 项，失败 ${failed} 项，未操作 ${skipped} 项`)
        else message.success(`成功删除 ${success} 个任务`)
        if (current()) {
          setSelectedTasks([])
          void fetchTasks()
        }
      },
    })
  }

  const handleViewDetail = async (task: Task) => {
    setSelectedTask(task)
    try {
      const res = await getTask(task.id)
      setSelectedTask(res.data.task)
      setTaskLogs(res.data.logs || [])
    } catch (error) {
      console.error('Failed to fetch task detail:', error)
    }
    setDetailModalVisible(true)
  }

  const getStatusTag = (status: string) => {
    const statusMap: Record<string, { color: string; text: string }> = {
      pending: { color: 'default', text: '等待中' },
      queued: { color: 'processing', text: '队列中' },
      running: { color: 'processing', text: '运行中' },
      succeeded: { color: 'success', text: '成功' },
      failed: { color: 'error', text: '失败' },
      cancelled: { color: 'warning', text: '已取消' },
    }
    const config = statusMap[status] || { color: 'default', text: status }
    return <Tag color={config.color}>{config.text}</Tag>
  }

  const columns: ColumnsType<Task> = [
    {
      title: '任务名称',
      dataIndex: 'name',
      key: 'name',
      render: (name, record) => (
        <a onClick={() => handleViewDetail(record)}>{name}</a>
      ),
    },
    {
      title: '队列',
      dataIndex: ['queue', 'display_name'],
      key: 'queue',
      render: (_, record) => record.queue?.display_name || record.queue?.name || '-',
    },
    {
      title: '类型',
      dataIndex: 'task_type',
      key: 'task_type',
      render: (type) => <Tag>{type}</Tag>,
    },
    {
      title: '优先级',
      dataIndex: 'priority',
      key: 'priority',
      sorter: (a, b) => a.priority - b.priority,
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (status) => getStatusTag(status),
    },
    {
      title: '资源',
      key: 'resources',
      render: (_, record) => (
        <Space>
          <Text type="secondary">{record.cpu}</Text>
          <Text type="secondary">{record.memory}</Text>
          {record.gpu > 0 && <Text type="secondary">{record.gpu} GPU</Text>}
        </Space>
      ),
    },
    {
      title: 'K8S Job',
      dataIndex: 'k8s_job_name',
      key: 'k8s_job_name',
      render: (name) => name ? <Tag color="blue">{name}</Tag> : '-',
    },
    {
      title: '提交时间',
      dataIndex: 'submitted_at',
      key: 'submitted_at',
      render: (time) => time ? new Date(time).toLocaleString() : '-',
    },
    {
      title: '操作',
      key: 'action',
      width: 180,
      render: (_, record) => (
        <Space size="small">
          <Tooltip title="查看详情">
            <Button
              type="link"
              icon={<EyeOutlined />}
              onClick={() => handleViewDetail(record)}
            />
          </Tooltip>
          {canExecute && (record.status === 'pending' || record.status === 'queued' || record.status === 'running') && (
            <Tooltip title="取消">
              <Button
                type="link"
                danger
                icon={<StopOutlined />}
                onClick={() => handleCancel(record.id)}
              />
            </Tooltip>
          )}
          {canExecute && record.retry_count < record.max_retry && (record.status === 'failed' || record.status === 'cancelled') && (
            <Tooltip title="重试">
              <Button
                type="link"
                icon={<ReloadOutlined />}
                onClick={() => handleRetry(record.id)}
              />
            </Tooltip>
          )}
          {canDelete && <Tooltip title="删除">
            <Button
              type="link"
              danger
              icon={<DeleteOutlined />}
              onClick={() => handleDelete(record.id)}
            />
          </Tooltip>}
        </Space>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>任务管理</Title>
        <Space wrap>
          <Select
            placeholder="队列筛选"
            allowClear
            style={{ width: 150 }}
            value={queueFilter}
            onChange={value => { setQueueFilter(value); setPage(1) }}
            options={queues.map(q => ({ label: q.display_name || q.name, value: q.id }))}
          />
          <Select
            placeholder="状态筛选"
            allowClear
            style={{ width: 120 }}
            value={statusFilter}
            onChange={value => { setStatusFilter(value); setPage(1) }}
            options={[
              { label: '等待中', value: 'pending' },
              { label: '队列中', value: 'queued' },
              { label: '运行中', value: 'running' },
              { label: '成功', value: 'succeeded' },
              { label: '失败', value: 'failed' },
              { label: '已取消', value: 'cancelled' },
            ]}
          />
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>自动刷新</Text>
            <Switch size="small" checked={autoRefresh} onChange={setAutoRefresh} />
          </Space>
          <Button icon={<SyncOutlined />} onClick={fetchTasks}>
            刷新
          </Button>
          {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateModalVisible(true)}>
            提交任务
          </Button>}
        </Space>
      </div>

      <ModuleHealthAlert module="scheduler" title="调度模块异常" />

      {/* 批量操作栏 */}
      {canDelete && selectedTasks.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <Space wrap>
            <Text strong>已选择 {selectedTasks.length} 项</Text>
            <Button disabled={loading} danger icon={<DeleteOutlined />} onClick={handleBatchDelete}>批量删除</Button>
            <Button type="link" onClick={() => setSelectedTasks([])}>取消选择</Button>
          </Space>
        </Card>
      )}

      <Card>
        <Table
          columns={columns}
          dataSource={tasks}
          rowKey="id"
          loading={loading}
          scroll={{ x: 'max-content' }}
          rowSelection={canDelete ? {
            selectedRowKeys: selectedTasks.map(task => task.id),
            onChange: keys => setSelectedTasks(tasks.filter(task => keys.includes(task.id))),
          } : undefined}
          pagination={{
            current: page,
            pageSize: pageSize,
            total: total,
            showSizeChanger: true,
            showTotal: (total) => `共 ${total} 条`,
            onChange: (page, pageSize) => {
              setPage(page)
              setPageSize(pageSize)
            },
          }}
        />
      </Card>

      {/* 创建任务弹窗 */}
      <Modal
        title={
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingRight: 32 }}>
            <span>提交任务</span>
            <Segmented
              value={createMode}
              onChange={(val) => setCreateMode(val as 'form' | 'yaml')}
              options={[
                {
                  label: (
                    <Space>
                      <FormOutlined />
                      基础模式
                    </Space>
                  ),
                  value: 'form',
                },
                {
                  label: (
                    <Space>
                      <CodeOutlined />
                      YAML模式
                    </Space>
                  ),
                  value: 'yaml',
                },
              ]}
            />
          </div>
        }
        open={canCreate && createModalVisible}
        onCancel={closeCreate}
        onOk={() => createMode === 'form' ? form.submit() : handleYamlSubmit()}
        width={800}
        okText={createMode === 'form' ? '提交' : '解析并提交'}
      >
        {/* 基础模式 */}
        <div hidden={createMode !== 'form'}>
          <Form form={form} layout="vertical" onFinish={handleFormSubmit}
            initialValues={{ queue_id: activeQueues.length === 1 ? activeQueues[0].id : undefined }}>
            <Form.Item name="name" label="任务名称" rules={[{ required: true }]}>
              <Input placeholder="输入任务名称" />
            </Form.Item>
            <Form.Item name="queue_id" label="队列" rules={[{ required: true }]}>
              <Select
                placeholder="选择队列"
                options={activeQueues.map(q => ({
                  label: `${q.display_name || q.name} (${q.policy})`,
                  value: q.id,
                }))}
              />
            </Form.Item>
            <Form.Item name="cluster_id" label="集群" rules={[{ required: true }]}>
              <Select
                placeholder="选择集群"
                onChange={() => form.setFieldValue('namespace', undefined)}
                options={clusters.map(c => ({ label: clusterName(c), value: c.id }))}
              />
            </Form.Item>
            <Form.Item name="namespace" label="命名空间" rules={[{ required: true, message: '请选择命名空间' }]}>
              {canReadSpaces ? (
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder={!clusterId ? '请先选择集群' : names?.length === 0 ? '没有可用的命名空间' : '选择命名空间'}
                  disabled={!clusterId || !names?.length}
                  loading={!!clusterId && !names}
                  options={names?.map(value => ({ label: value, value }))}
                />
              ) : <Input disabled={!clusterId} placeholder="输入已授权的命名空间" />}
            </Form.Item>
            <Form.Item name="image" label="镜像" rules={[{ required: true }]}>
              <Input placeholder="例如: nginx:latest" />
            </Form.Item>
            <Form.Item name="command" label="命令">
              <Input placeholder="例如: /bin/sh -c" />
            </Form.Item>
            <Form.Item name="args" label="参数" extra="使用 /bin/sh -c 时整段作为脚本传入。其他命令按空白分隔参数，含空格的参数可在 YAML 模式使用数组。">
              <TextArea rows={2} placeholder="例如: echo hello" />
            </Form.Item>
            <Space wrap style={{ width: '100%' }}>
              <Form.Item name="cpu" label="CPU" initialValue="100m">
                <Input placeholder="100m" style={{ width: 120 }} />
              </Form.Item>
              <Form.Item name="memory" label="内存" initialValue="128Mi">
                <Input placeholder="128Mi" style={{ width: 120 }} />
              </Form.Item>
              <Form.Item name="gpu" label="GPU" initialValue={0}>
                <InputNumber min={0} style={{ width: 100 }} />
              </Form.Item>
              <Form.Item name="priority" label="优先级" initialValue={0}>
                <InputNumber min={0} max={1000} style={{ width: 100 }} />
              </Form.Item>
            </Space>
          </Form>
        </div>

        {/* YAML 模式 */}
        {createMode === 'yaml' && (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
              <Space wrap>
                <Text strong>模板:</Text>
                <Select
                  value={selectedTemplate}
                  onChange={handleTemplateChange}
                  style={{ width: 160 }}
                  options={[
                    { label: 'Job 模板', value: 'job' },
                    { label: 'GPU 训练模板', value: 'gpu' },
                  ]}
                />
                <Button size="small" icon={<CopyOutlined />} onClick={handleCopyYaml}>
                  复制
                </Button>
              </Space>
            </div>

            <div style={{ position: 'relative' }}>
              <TextArea
                value={yamlContent}
                onChange={(e) => {
                  setYamlDraft(e.target.value)
                  setYamlError('')
                }}
                rows={20}
                style={{
                  fontFamily: 'Monaco, Menlo, "Courier New", monospace',
                  fontSize: 13,
                  lineHeight: 1.5,
                  backgroundColor: '#1e1e1e',
                  color: '#d4d4d4',
                  padding: '16px',
                  borderRadius: '8px',
                  border: yamlError ? '1px solid #ff4d4f' : '1px solid #303030',
                }}
                spellCheck={false}
              />
            </div>

            {yamlError && (
              <Alert
                message="YAML 解析错误"
                description={yamlError}
                type="error"
                showIcon
                style={{ marginTop: 12 }}
              />
            )}

            <Alert
              message="YAML 模式说明"
              description={
                <ul style={{ margin: 0, paddingLeft: 20 }}>
                  <li>必填字段: name, queue_id, cluster_id, namespace, image</li>
                  <li>可先在基础模式选择队列、集群和命名空间，再切到 YAML 模式填写模板。</li>
                  <li>command 和 args 支持数组格式: ["/bin/sh", "-c"]</li>
                  <li>支持注释（以 # 开头）</li>
                  <li>可使用模板快速开始</li>
                </ul>
              }
              type="info"
              showIcon
              style={{ marginTop: 12 }}
            />
          </div>
        )}
      </Modal>

      {/* 任务详情弹窗 */}
      <Modal
        title="任务详情"
        open={detailModalVisible}
        onCancel={() => setDetailModalVisible(false)}
        footer={null}
        width={800}
      >
        {selectedTask && (
          <>
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label="任务ID">{selectedTask.task_id}</Descriptions.Item>
              <Descriptions.Item label="名称">{selectedTask.name}</Descriptions.Item>
              <Descriptions.Item label="状态">{getStatusTag(selectedTask.status)}</Descriptions.Item>
              <Descriptions.Item label="队列">{selectedTask.queue?.display_name || '-'}</Descriptions.Item>
              <Descriptions.Item label="类型">{selectedTask.task_type}</Descriptions.Item>
              <Descriptions.Item label="优先级">{selectedTask.priority}</Descriptions.Item>
              <Descriptions.Item label="镜像">{selectedTask.image}</Descriptions.Item>
              <Descriptions.Item label="命名空间">{selectedTask.namespace}</Descriptions.Item>
              <Descriptions.Item label="CPU">{selectedTask.cpu}</Descriptions.Item>
              <Descriptions.Item label="内存">{selectedTask.memory}</Descriptions.Item>
              <Descriptions.Item label="提交时间">{selectedTask.submitted_at ? new Date(selectedTask.submitted_at).toLocaleString() : '-'}</Descriptions.Item>
              <Descriptions.Item label="开始时间">{selectedTask.started_at ? new Date(selectedTask.started_at).toLocaleString() : '-'}</Descriptions.Item>
              <Descriptions.Item label="完成时间">{selectedTask.completed_at ? new Date(selectedTask.completed_at).toLocaleString() : '-'}</Descriptions.Item>
              <Descriptions.Item label="K8S Job" span={2}>
                {selectedTask.k8s_job_name ? (
                  <Space>
                    <Tag color="blue">{selectedTask.k8s_job_name}</Tag>
                    {canViewJobs && <Button
                      type="link"
                      size="small"
                      icon={<EyeOutlined />}
                      onClick={() => window.open('/workloads/jobs?' + new URLSearchParams({
                        cluster: String(selectedTask.cluster_id), ns: selectedTask.namespace, name: selectedTask.k8s_job_name,
                      }), '_blank')}
                    >
                      查看 K8S Job
                    </Button>}
                  </Space>
                ) : '-'}
              </Descriptions.Item>
            </Descriptions>
            {selectedTask.message && (
              <Alert message={selectedTask.message} type="info" style={{ marginTop: 16 }} />
            )}
            <Title level={5} style={{ marginTop: 16 }}>
              <FileTextOutlined /> 任务日志
            </Title>
            <List
              size="small"
              dataSource={taskLogs}
              renderItem={(log) => (
                <List.Item>
                  <Space>
                    <Tag color={log.level === 'error' ? 'error' : log.level === 'warn' ? 'warning' : 'default'}>
                      {log.level}
                    </Tag>
                    <Text>{log.message}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {new Date(log.created_at).toLocaleString()}
                    </Text>
                  </Space>
                </List.Item>
              )}
            />
          </>
        )}
      </Modal>
    </div>
  )
}

export default Tasks
