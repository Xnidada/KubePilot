import { useState, useEffect, useCallback } from 'react'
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
  Tabs,
  Badge,
  Tooltip,
  Switch,
  Popconfirm,
} from 'antd'
import {
  PlusOutlined,
  PlayCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ReloadOutlined,
  CheckCircleOutlined,
  CloseCircleOutlined,
  WarningOutlined,
  FileTextOutlined,
  ClearOutlined,
  DownloadOutlined,
} from '@ant-design/icons'
import { getClusterList, Cluster } from '../../api/cluster'
import {
  listInspectionRules,
  createInspectionRule,
  updateInspectionRule,
  updateInspectionRuleStatus,
  deleteInspectionRule,
  clearInspectionSchedule,
  runInspection,
  listInspectionReports,
  getInspectionResults,
  getInspectionReport,
  listInspectionChecks,
  generateInspectionAIReport,
  deleteInspectionReport,
  batchDeleteInspectionReports,
  InspectionRule,
  InspectionReport,
  InspectionResult,
  InspectionCheck,
} from '../../api/system'
import { useQueryTab } from '../../hooks/useQueryTab'
import { useInterval } from '../../hooks/useInterval'
import { ModuleHealthAlert } from '../../components/ModuleHealthAlert'
import { useAuthStore } from '../../stores/auth'
import MarkdownRenderer from '../../components/MarkdownRenderer'

const { Title, Text } = Typography

const INSPECTION_TABS = ['rules', 'reports'] as const
const REFRESH_MS = 10000
const RESOURCE_OPTIONS = [
  { label: '节点 (Node)', value: 'node' },
  { label: 'Pod', value: 'pod' },
  { label: 'Deployment', value: 'deployment' },
  { label: 'StatefulSet', value: 'statefulset' },
  { label: 'DaemonSet', value: 'daemonset' },
  { label: 'Service', value: 'service' },
  { label: 'Ingress', value: 'ingress' },
  { label: 'Namespace', value: 'namespace' },
  { label: 'PersistentVolumeClaim (PVC)', value: 'pvc' },
  { label: 'Job', value: 'job' },
  { label: 'CronJob', value: 'cronjob' },
  { label: 'ConfigMap', value: 'configmap' },
  { label: 'Secret', value: 'secret' },
]
const CHECK_TYPE_LABELS: Record<string, string> = {
  '': '按资源自动匹配',
  status: '状态（兼容旧规则）',
  health: '健康状态',
  capacity: '容量与资源',
  security: '安全基线',
  network: '网络连通性',
  storage: '存储状态',
  availability: '可用性与调度',
  configuration: '配置完整性',
  rollout: '发布与副本',
}

const parseRuleResources = (rule: Partial<InspectionRule> | undefined): string[] => {
  if (!rule) return []
  if (Array.isArray((rule as any).resources)) return (rule as any).resources
  if (typeof rule.resources === 'string' && rule.resources.trim()) {
    try {
      const parsed = JSON.parse(rule.resources)
      if (Array.isArray(parsed)) return parsed
    } catch {
      return rule.resources.split(',').map((item) => item.trim()).filter(Boolean)
    }
  }
  return rule.resource ? [rule.resource] : []
}

const Inspection: React.FC = () => {
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [rules, setRules] = useState<InspectionRule[]>([])
  const [reports, setReports] = useState<InspectionReport[]>([])
  const [results, setResults] = useState<InspectionResult[]>([])
  const [checks, setChecks] = useState<InspectionCheck[]>([])
  const [loading, setLoading] = useState(false)
  const [deletingReports, setDeletingReports] = useState(false)
  const [selectedReportKeys, setSelectedReportKeys] = useState<React.Key[]>([])
  const canDeleteReports = useAuthStore((state) => state.hasPermission('inspection', 'delete'))
  const [selectedCluster, setSelectedCluster] = useState<number>(0)
  const [showRuleModal, setShowRuleModal] = useState(false)
  const [showResultsModal, setShowResultsModal] = useState(false)
  const [editingRule, setEditingRule] = useState<InspectionRule | null>(null)
  const [selectedReport, setSelectedReport] = useState<InspectionReport | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [aiLoading, setAiLoading] = useState(false)
  const [togglingRuleId, setTogglingRuleId] = useState<number | null>(null)
  const [activeTab, setActiveTab] = useQueryTab(INSPECTION_TABS, 'rules')
  const [form] = Form.useForm()

  const fetchRules = useCallback(async () => {
    if (!selectedCluster) return
    setLoading(true)
    try {
      const res = await listInspectionRules(selectedCluster)
      setRules(res.data || [])
    } catch (error) {
      console.error('Failed to fetch rules:', error)
    } finally {
      setLoading(false)
    }
  }, [selectedCluster])

  const fetchReports = useCallback(async () => {
    if (!selectedCluster) return
    try {
      const res = await listInspectionReports(selectedCluster)
      const items = res.data || []
      setReports(items)
      const selectableIDs = new Set(items.filter((report) => report.status !== 'running').map((report) => report.id))
      setSelectedReportKeys((keys) => keys.filter((key) => selectableIDs.has(Number(key))))
    } catch (error) {
      console.error('Failed to fetch reports:', error)
    }
  }, [selectedCluster])

  useEffect(() => {
    fetchClusters()
    listInspectionChecks().then((res) => setChecks(res.data || [])).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (selectedCluster) {
      fetchRules()
      fetchReports()
    }
  }, [selectedCluster, fetchRules, fetchReports])

  useInterval(() => {
    if (selectedCluster && !deletingReports) fetchReports()
  }, REFRESH_MS, autoRefresh && !!selectedCluster)

  const fetchClusters = async () => {
    try {
      const res = await getClusterList(1, 100)
      setClusters(res.data || [])
      if (res.data && res.data.length > 0) {
        setSelectedCluster(res.data[0].id)
      }
    } catch (error) {
      console.error('Failed to fetch clusters:', error)
    }
  }

  const handleCreate = () => {
    setEditingRule(null)
    form.resetFields()
    form.setFieldsValue({ cluster_id: selectedCluster, resources: ['node'], check_type: 'health' })
    setShowRuleModal(true)
  }

  const handleEdit = (rule: InspectionRule) => {
    setEditingRule(rule)
    form.setFieldsValue({ ...rule, resources: parseRuleResources(rule) })
    setShowRuleModal(true)
  }

  const handleSave = async () => {
    try {
      const values = await form.validateFields()
      const selectedResources = Array.isArray(values.resources) ? values.resources : []
      if (selectedResources.length === 0) {
        message.error('至少选择一个检查资源')
        return
      }
      const payload = {
        ...values,
        resource: selectedResources[0],
        resources: JSON.stringify(selectedResources),
        ...(selectedResources.length > 1 ? { check_id: '', check_type: '' } : {}),
      }
      if (editingRule) {
        await updateInspectionRule(editingRule.id, payload)
        message.success('规则已更新')
      } else {
        await createInspectionRule(payload)
        message.success('规则已创建')
      }
      setShowRuleModal(false)
      fetchRules()
    } catch {
      // Form validation and the API interceptor already show the specific reason.
    }
  }

  const handleDelete = async (id: number) => {
    Modal.confirm({
      title: '确认删除',
      content: '确定要删除此巡检规则吗？',
      onOk: async () => {
        await deleteInspectionRule(id)
        message.success('规则已删除')
        fetchRules()
      },
    })
  }

  const handleRun = async (ruleId: number) => {
    try {
      await runInspection(ruleId)
      message.success('巡检已启动')
      // 等待一下再刷新报告
      setTimeout(fetchReports, 2000)
    } catch (error) {
      message.error('启动巡检失败')
    }
  }

  const handleClearSchedule = async (id: number) => {
    try {
      await clearInspectionSchedule(id)
      message.success('已清空调度')
      fetchRules()
    } catch (error) {
      message.error('清空调度失败')
    }
  }

  const handleToggleRule = async (rule: InspectionRule, enabled: boolean) => {
    setTogglingRuleId(rule.id)
    try {
      await updateInspectionRuleStatus(rule.id, enabled)
      message.success(enabled ? '规则已启用' : '规则已禁用')
      await fetchRules()
    } catch (error) {
      message.error('调整规则状态失败')
    } finally {
      setTogglingRuleId(null)
    }
  }

  const handleViewResults = async (report: InspectionReport) => {
    setSelectedReport(report)
    try {
      const [resultsRes, reportRes] = await Promise.all([
        getInspectionResults(report.id),
        getInspectionReport(report.id),
      ])
      setResults(resultsRes.data || [])
      setSelectedReport(reportRes.data)
      setShowResultsModal(true)
    } catch (error) {
      message.error('获取结果失败')
    }
  }

  const handleGenerateAI = async (report: InspectionReport) => {
    setAiLoading(true)
    try {
      await generateInspectionAIReport(report.id)
      message.success('AI 巡检报告已开始生成')
      const timer = window.setInterval(async () => {
        try {
          const latest = await getInspectionReport(report.id)
          setSelectedReport(latest.data)
          if (latest.data.ai_status === 'completed' || latest.data.ai_status === 'failed' || latest.data.ai_status === 'unavailable') {
            window.clearInterval(timer)
            setAiLoading(false)
          }
        } catch {
          window.clearInterval(timer)
          setAiLoading(false)
        }
      }, 2000)
    } catch (error: any) {
      setAiLoading(false)
      message.error(error?.message || 'AI 报告生成失败')
    }
  }

  const handleDeleteReports = async (ids: number[]) => {
    if (ids.length === 0) return
    setDeletingReports(true)
    try {
      const res = ids.length === 1 ? await deleteInspectionReport(ids[0]) : await batchDeleteInspectionReports(ids)
      message.success(`已删除 ${res.data.deleted} 份巡检报告`)
      setSelectedReportKeys([])
      if (selectedReport && ids.includes(selectedReport.id)) {
        setShowResultsModal(false)
        setSelectedReport(null)
        setResults([])
      }
      await fetchReports()
    } catch (error) {
      console.error('Failed to delete inspection reports:', error)
    } finally {
      setDeletingReports(false)
    }
  }

  const getStatusTag = (status: string) => {
    switch (status) {
      case 'pass':
        return <Tag color="success" icon={<CheckCircleOutlined />}>通过</Tag>
      case 'fail':
      case 'failed':
        return <Tag color="error" icon={<CloseCircleOutlined />}>失败</Tag>
      case 'warn':
        return <Tag color="warning" icon={<WarningOutlined />}>警告</Tag>
      case 'running':
        return <Tag color="processing">运行中</Tag>
      case 'completed':
        return <Tag color="success">完成</Tag>
      default:
        return <Tag>{status}</Tag>
    }
  }

  const getReportStatusTag = (report: InspectionReport) => {
    if (report.status === 'completed') {
      if (report.failed > 0 || report.total_checks === 0) return <Tag color="error">需复核</Tag>
      if (report.warnings > 0) return <Tag color="warning">有告警</Tag>
    }
    return getStatusTag(report.status)
  }

  const ruleColumns = [
    { title: '规则名称', dataIndex: 'name', key: 'name' },
    {
      title: '检查资源',
      dataIndex: 'resource',
      key: 'resource',
      render: (_resource: string, record: InspectionRule) => parseRuleResources(record).join('、') || '未配置',
    },
    {
      title: '检查类型',
      dataIndex: 'check_type',
      key: 'check_type',
      render: (checkType: string, record: InspectionRule) => parseRuleResources(record).length > 1 ? '按资源自动匹配' : (CHECK_TYPE_LABELS[checkType] || checkType || '按资源自动匹配'),
    },
    { title: '调度', dataIndex: 'schedule', key: 'schedule', render: (s: string) => s || '手动' },
    {
      title: '状态',
      dataIndex: 'enabled',
      key: 'enabled',
      render: (enabled: boolean, record: InspectionRule) => (
        <Space size={6}>
          <Switch
            size="small"
            checked={enabled}
            loading={togglingRuleId === record.id}
            onChange={(checked) => handleToggleRule(record, checked)}
          />
          <Tag color={enabled ? 'success' : 'default'}>{enabled ? '启用' : '禁用'}</Tag>
        </Space>
      ),
    },
    {
      title: '操作',
      key: 'action',
      render: (_: any, record: InspectionRule) => (
        <Space>
          <Tooltip title="执行巡检">
            <Button
              type="link"
              icon={<PlayCircleOutlined />}
              onClick={() => handleRun(record.id)}
            />
          </Tooltip>
          <Tooltip title="编辑">
            <Button
              type="link"
              icon={<EditOutlined />}
              onClick={() => handleEdit(record)}
            />
          </Tooltip>
          {record.schedule ? (
            <Tooltip title="清空调度">
              <Button
                type="link"
                icon={<ClearOutlined />}
                onClick={() => {
                  Modal.confirm({
                    title: '清空调度',
                    content: '清空后该规则仅可手动执行，确定继续？',
                    onOk: () => handleClearSchedule(record.id),
                  })
                }}
              />
            </Tooltip>
          ) : null}
          <Tooltip title="删除">
            <Button
              type="link"
              danger
              icon={<DeleteOutlined />}
              onClick={() => handleDelete(record.id)}
            />
          </Tooltip>
        </Space>
      ),
    },
  ]

  const reportColumns = [
    { title: 'ID', dataIndex: 'id', key: 'id' },
    {
      title: '状态',
      key: 'status',
      render: (_: unknown, report: InspectionReport) => getReportStatusTag(report),
    },
    { title: '总检查', dataIndex: 'total_checks', key: 'total_checks' },
    { title: '风险分', dataIndex: 'risk_score', key: 'risk_score', render: (v?: number) => v == null ? '-' : v.toFixed(1) },
    { title: 'AI报告', dataIndex: 'ai_status', key: 'ai_status', render: (s?: string) => s === 'completed' ? <Tag color="success">已生成</Tag> : s === 'running' || s === 'pending' ? <Tag color="processing">生成中</Tag> : s === 'unavailable' ? <Tag>未配置</Tag> : s === 'failed' ? <Tag color="error">失败</Tag> : <Tag>待生成</Tag> },
    {
      title: '通过',
      dataIndex: 'passed',
      key: 'passed',
      render: (v: number) => <Text type="success">{v}</Text>,
    },
    {
      title: '失败',
      dataIndex: 'failed',
      key: 'failed',
      render: (v: number) => <Text type="danger">{v}</Text>,
    },
    {
      title: '警告',
      dataIndex: 'warnings',
      key: 'warnings',
      render: (v: number) => <Text type="warning">{v}</Text>,
    },
    {
      title: '开始时间',
      dataIndex: 'started_at',
      key: 'started_at',
      render: (t: string) => new Date(t).toLocaleString(),
    },
    {
      title: '操作',
      key: 'action',
      render: (_: any, record: InspectionReport) => (
        <Space size={0}>
          <Button
            type="link"
            icon={<FileTextOutlined />}
            onClick={() => handleViewResults(record)}
          >
            查看详情
          </Button>
          <Button type="link" loading={aiLoading} onClick={() => handleGenerateAI(record)} disabled={record.status === 'running'}>
            {record.ai_status === 'completed' ? '重新生成 AI 报告' : '生成 AI 报告'}
          </Button>
          {canDeleteReports && (
            <Tooltip title={record.status === 'running' ? '运行中的报告不能删除' : '删除报告及巡检结果'}>
              <span>
                <Popconfirm
                  title={`确定删除巡检报告 #${record.id}？`}
                  description="报告及其巡检结果将一并删除，无法恢复。"
                  okText="删除"
                  okButtonProps={{ danger: true, loading: deletingReports }}
                  cancelText="取消"
                  onConfirm={() => handleDeleteReports([record.id])}
                >
                  <Button type="link" danger icon={<DeleteOutlined />} disabled={record.status === 'running' || deletingReports} />
                </Popconfirm>
              </span>
            </Tooltip>
          )}
        </Space>
      ),
    },
  ]

  const resultColumns = [
    { title: '资源类型', dataIndex: 'resource_type', key: 'resource_type' },
    { title: '资源名称', dataIndex: 'resource_name', key: 'resource_name' },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (status: string) => getStatusTag(status),
    },
    { title: '信息', dataIndex: 'message', key: 'message' },
  ]

  const downloadAIReport = (report: InspectionReport) => {
    if (!report.ai_report) {
      message.warning('暂无可下载的 AI 报告')
      return
    }
    const blob = new Blob([report.ai_report], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `kubepilot-inspection-report-${report.id}.md`
    document.body.appendChild(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4}>集群巡检</Title>
        <Space>
          <Select
            value={selectedCluster}
            onChange={(clusterID) => { setSelectedCluster(clusterID); setSelectedReportKeys([]) }}
            style={{ width: 200 }}
            placeholder="选择集群"
            options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))}
          />
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>报告自动刷新</Text>
            <Switch size="small" checked={autoRefresh} onChange={setAutoRefresh} />
          </Space>
          <Button icon={<ReloadOutlined />} onClick={() => { fetchRules(); fetchReports() }}>
            刷新
          </Button>
        </Space>
      </div>

      <ModuleHealthAlert
        module="inspection"
        title="巡检模块异常"
        fixPath="/system/modules"
        fixLabel="查看模块详情"
      />

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'rules',
            label: '巡检规则',
            children: (
              <Card
                title="巡检规则"
                extra={
                  <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}>
                    新建规则
                  </Button>
                }
              >
                <Table
                  columns={ruleColumns}
                  dataSource={rules}
                  rowKey="id"
                  loading={loading}
                />
              </Card>
            ),
          },
          {
            key: 'reports',
            label: (
              <span>
                巡检报告
                {reports.some(r => r.status === 'running') ? <Badge status="processing" style={{ marginLeft: 6 }} /> : null}
              </span>
            ),
            children: (
              <Card
                title="巡检报告"
                extra={canDeleteReports && (
                  <Popconfirm
                    title={`确定删除选中的 ${selectedReportKeys.length} 份巡检报告？`}
                    description="报告及其巡检结果将一并删除，无法恢复；运行中的报告不能删除。"
                    okText="删除"
                    okButtonProps={{ danger: true, loading: deletingReports }}
                    cancelText="取消"
                    onConfirm={() => handleDeleteReports(selectedReportKeys.map(Number))}
                  >
                    <Button danger icon={<DeleteOutlined />} disabled={selectedReportKeys.length === 0 || deletingReports}>
                      删除所选{selectedReportKeys.length > 0 ? ` (${selectedReportKeys.length})` : ''}
                    </Button>
                  </Popconfirm>
                )}
              >
                <Table
                  columns={reportColumns}
                  dataSource={reports}
                  rowKey="id"
                  rowSelection={canDeleteReports ? {
                    selectedRowKeys: selectedReportKeys,
                    preserveSelectedRowKeys: true,
                    onChange: (keys) => {
                      if (keys.length > 100) {
                        message.warning('每次最多选择 100 份报告')
                        return
                      }
                      setSelectedReportKeys(keys)
                    },
                    getCheckboxProps: (record: InspectionReport) => ({ disabled: record.status === 'running' }),
                  } : undefined}
                />
              </Card>
            ),
          },
        ]}
      />

      {/* 规则编辑弹窗 */}
      <Modal
        title={editingRule ? '编辑规则' : '新建规则'}
        open={showRuleModal}
        onOk={handleSave}
        onCancel={() => setShowRuleModal(false)}
        width={600}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="cluster_id" hidden>
            <Input />
          </Form.Item>
          <Form.Item name="name" label="规则名称" rules={[{ required: true }]}>
            <Input placeholder="输入规则名称" />
          </Form.Item>
          <Form.Item name="description" label="描述">
            <Input.TextArea placeholder="输入规则描述" />
          </Form.Item>
          <Form.Item name="resources" label="检查资源（可多选）" rules={[{ required: true, type: 'array', min: 1, message: '至少选择一个检查资源' }]}>
            <Select
              mode="multiple"
              options={RESOURCE_OPTIONS}
              showSearch
              optionFilterProp="label"
              placeholder="选择一个或多个资源类型"
              onChange={(selected: string[]) => {
                form.setFieldsValue({ check_id: undefined, check_type: selected.length === 1 ? undefined : '' })
              }}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(previous, current) => previous.resources !== current.resources}>
            {({ getFieldValue }) => {
              const selectedResources = Array.isArray(getFieldValue('resources')) ? getFieldValue('resources') : []
              const singleResource = selectedResources.length === 1 ? selectedResources[0] : ''
              const resourceChecks = checks.filter((check) => !singleResource || check.resource === singleResource)
              const typeValues = Array.from(new Set(resourceChecks.map((check) => check.check_type).filter(Boolean)))
              const typeOptions = (selectedResources.length > 1 ? [''] : (typeValues.length > 0 ? typeValues : Object.keys(CHECK_TYPE_LABELS)))
                .map((value) => ({ label: CHECK_TYPE_LABELS[value] || value, value }))
              return <>
                <Form.Item name="check_id" label="检查控制项">
                  <Select
                    allowClear
                    showSearch
                    optionFilterProp="label"
                    disabled={selectedResources.length !== 1}
                    placeholder={selectedResources.length > 1 ? '多资源将按各资源默认控制项执行' : '选择控制项'}
                    options={resourceChecks.map((check) => ({ label: `${check.name} (${check.id})`, value: check.id }))}
                    onChange={(checkID) => {
                      const selected = resourceChecks.find((check) => check.id === checkID)
                      if (selected?.check_type) form.setFieldValue('check_type', selected.check_type)
                    }}
                  />
                </Form.Item>
                <Form.Item name="check_type" label="检查类型" rules={selectedResources.length === 1 ? [{ required: true }] : undefined} help={selectedResources.length > 1 ? '多资源规则会为每类资源自动选择对应检查类型' : undefined}>
                  <Select disabled={selectedResources.length > 1} options={typeOptions} />
                </Form.Item>
              </>
            }}
          </Form.Item>
          <Form.Item name="severity" label="严重级别">
            <Select options={[{ label: '严重', value: 'critical' }, { label: '高', value: 'high' }, { label: '中', value: 'medium' }, { label: '低', value: 'low' }, { label: '信息', value: 'info' }]} />
          </Form.Item>
          <Form.Item name="namespaces" label="命名空间范围">
            <Input placeholder="多个命名空间用逗号分隔，留空表示全部" />
          </Form.Item>
          <Form.Item name="labels" label="标签选择器">
            <Input placeholder="例如 app=my-service" />
          </Form.Item>
          <Form.Item name="schedule" label="调度（Cron 表达式，留空为手动）">
            <Input placeholder="例如: 0 */6 * * * (每6小时)" />
          </Form.Item>
          {editingRule?.script && (
            <Form.Item name="script" label="旧版自定义脚本（请清空后保存）">
              <Input.TextArea rows={4} />
            </Form.Item>
          )}
          {editingRule?.condition && <Form.Item name="condition" label="旧版条件（请清空后保存）"><Input /></Form.Item>}
          {editingRule?.threshold && <Form.Item name="threshold" label="旧版阈值（请清空后保存）"><Input /></Form.Item>}
        </Form>
      </Modal>

      {/* 结果详情弹窗 */}
      <Modal
        title={`巡检结果 - 报告 #${selectedReport?.id}`}
        open={showResultsModal}
        onCancel={() => setShowResultsModal(false)}
        footer={null}
        width={800}
      >
        {selectedReport && (
          <div style={{ marginBottom: 16 }}>
            <Space>
              {getReportStatusTag(selectedReport)}
              <Text>总检查: {selectedReport.total_checks}</Text>
              <Text type="success">通过: {selectedReport.passed}</Text>
              <Text type="danger">失败: {selectedReport.failed}</Text>
              <Text type="warning">警告: {selectedReport.warnings}</Text>
            </Space>
            {selectedReport.error && <div><Text type="danger">失败原因：{selectedReport.error}</Text></div>}
            {selectedReport.ai_status === 'completed' && selectedReport.ai_report && (
              <Card
                size="small"
                title={`AI 巡检报告（${selectedReport.ai_model || '当前模型'}）`}
                style={{ marginTop: 12 }}
                extra={<Button size="small" icon={<DownloadOutlined />} onClick={() => downloadAIReport(selectedReport)}>下载 Markdown</Button>}
              >
                <div style={{ maxHeight: 520, overflow: 'auto' }}>
                  <MarkdownRenderer content={selectedReport.ai_report} />
                </div>
              </Card>
            )}
            {selectedReport.ai_error && <div><Text type="danger">AI 报告：{selectedReport.ai_error}</Text></div>}
          </div>
        )}
        <Table
          columns={resultColumns}
          dataSource={results}
          rowKey="id"
          size="small"
        />
      </Modal>
    </div>
  )
}

export default Inspection
