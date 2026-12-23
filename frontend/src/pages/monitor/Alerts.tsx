import { useCallback, useEffect, useState } from 'react'
import {
  Badge,
  Button,
  Card,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Statistic,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  message,
} from 'antd'
import {
  BellOutlined,
  DeleteOutlined,
  EditOutlined,
  HistoryOutlined,
  PlusOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import {
  AlertHistory,
  AlertRule,
  AlertSilence,
  AlertMaintenanceWindow,
  AlertEscalationPolicy,
  Incident,
  MetricDefinition,
  NotificationChannel,
  createAlertRule,
  createNotificationChannel,
  deleteAlertHistory,
  batchDeleteAlertHistory,
  deleteAlertRule,
  deleteNotificationChannel,
  getAlertHistory,
  getAlertRules,
  getNotificationChannels,
  parseChannelIDs,
  updateAlertRule,
  updateNotificationChannel,
  acknowledgeIncident,
  assignIncident,
  escalateIncident,
  createAlertSilence,
  createAlertMaintenanceWindow,
  deleteAlertSilence,
  deleteAlertMaintenanceWindow,
  generateIncidentAIReport,
  getAlertIncidents,
  getAlertOverview,
  getAlertAnalytics,
  getAlertSilences,
  getAlertMaintenanceWindows,
  getAlertEscalationPolicies,
  createAlertEscalationPolicy,
  deleteAlertEscalationPolicy,
  getMetricDefinitions,
  queryMetric,
} from '../../api/alert'
import { Cluster, getClusterList } from '../../api/cluster'
import { useQueryTab } from '../../hooks/useQueryTab'
import { useAuthStore } from '../../stores/auth'

const { Title, Text } = Typography

const ALERT_TABS = ['overview', 'analytics', 'rules', 'incidents', 'history', 'metrics', 'silences', 'escalation', 'channels'] as const

const parseChannelConfig = (raw?: string) => {
  if (!raw) return { webhook_url: '', secret: '' }
  try {
    const parsed = JSON.parse(raw)
    return {
      webhook_url: parsed.webhook_url || parsed.url || '',
      secret: parsed.secret || '',
    }
  } catch {
    return { webhook_url: '', secret: '' }
  }
}

const Alerts: React.FC = () => {
  const [activeTab, setActiveTab] = useQueryTab(ALERT_TABS, 'rules')
  const [loading, setLoading] = useState(false)
  const [rules, setRules] = useState<AlertRule[]>([])
  const [rulesTotal, setRulesTotal] = useState(0)
  const [rulesPage, setRulesPage] = useState(1)
  const [history, setHistory] = useState<AlertHistory[]>([])
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyPage, setHistoryPage] = useState(1)
  const [selectedHistoryKeys, setSelectedHistoryKeys] = useState<React.Key[]>([])
  const [deletingHistory, setDeletingHistory] = useState(false)
  const canDeleteHistory = useAuthStore((state) => state.hasPermission('alerts', 'delete'))
  const [channels, setChannels] = useState<NotificationChannel[]>([])
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [overview, setOverview] = useState<Record<string, number>>({})
  const [analytics, setAnalytics] = useState<Record<string, any>>({})
  const [incidents, setIncidents] = useState<Incident[]>([])
  const [incidentsTotal, setIncidentsTotal] = useState(0)
  const [incidentPage, setIncidentPage] = useState(1)
  const [metrics, setMetrics] = useState<MetricDefinition[]>([])
  const [silences, setSilences] = useState<AlertSilence[]>([])
  const [maintenanceWindows, setMaintenanceWindows] = useState<AlertMaintenanceWindow[]>([])
  const [escalationPolicies, setEscalationPolicies] = useState<AlertEscalationPolicy[]>([])
  const [metricQuery, setMetricQuery] = useState('')
  const [metricStart, setMetricStart] = useState('')
  const [metricEnd, setMetricEnd] = useState('')
  const [metricStep, setMetricStep] = useState('60s')
  const [metricResult, setMetricResult] = useState<unknown>(null)

  const [ruleModalOpen, setRuleModalOpen] = useState(false)
  const [editingRule, setEditingRule] = useState<AlertRule | null>(null)
  const [channelModalOpen, setChannelModalOpen] = useState(false)
  const [editingChannel, setEditingChannel] = useState<NotificationChannel | null>(null)
  const [policyModalOpen, setPolicyModalOpen] = useState(false)

  const [ruleForm] = Form.useForm()
  const [channelForm] = Form.useForm()
  const [policyForm] = Form.useForm()
  const channelType = Form.useWatch('type', channelForm)

  const fetchOverview = useCallback(async () => { try { const res = await getAlertOverview(); setOverview(res.data || {}) } catch { message.error('加载告警总览失败') } }, [])
  const fetchAnalytics = useCallback(async () => { try { const res = await getAlertAnalytics(24); setAnalytics(res.data || {}) } catch { message.error('加载告警分析失败') } }, [])
  const fetchIncidents = useCallback(async (page = 1) => { setLoading(true); try { const res = await getAlertIncidents(page, 20); setIncidents(res.data || []); setIncidentsTotal(res.total || 0); setIncidentPage(page) } catch { message.error('加载事件失败') } finally { setLoading(false) } }, [])
  const fetchMetrics = useCallback(async () => { setLoading(true); try { const res = await getMetricDefinitions(); setMetrics(res.data || []) } catch { message.error('加载指标目录失败') } finally { setLoading(false) } }, [])
  const fetchSilences = useCallback(async () => {
    setLoading(true)
    try {
      const [silenceRes, maintenanceRes] = await Promise.all([getAlertSilences(), getAlertMaintenanceWindows()])
      setSilences(silenceRes.data || [])
      setMaintenanceWindows(maintenanceRes.data || [])
    } catch { message.error('加载静默与维护窗口失败') } finally { setLoading(false) }
  }, [])
  const fetchEscalationPolicies = useCallback(async () => { setLoading(true); try { const res = await getAlertEscalationPolicies(); setEscalationPolicies(res.data || []) } catch { message.error('加载升级策略失败') } finally { setLoading(false) } }, [])

  const fetchClusters = useCallback(async () => {
    try {
      const res = await getClusterList(1, 100)
      setClusters(res.data || [])
    } catch (e) {
      console.error(e)
    }
  }, [])

  const fetchRules = useCallback(async (page = 1) => {
    setLoading(true)
    try {
      const res = await getAlertRules(page, 10)
      setRules(res.data || [])
      setRulesTotal(res.total || 0)
      setRulesPage(page)
    } catch (e) {
      message.error('加载告警规则失败')
    } finally {
      setLoading(false)
    }
  }, [])

  const fetchHistory = useCallback(async (page = 1) => {
    setLoading(true)
    try {
      const res = await getAlertHistory(page, 20)
      setHistory(res.data || [])
      setHistoryTotal(res.total || 0)
      setHistoryPage(page)
    } catch (e) {
      message.error('加载告警历史失败')
    } finally {
      setLoading(false)
    }
  }, [])

  const handleDeleteHistory = async (ids: number[]) => {
    if (ids.length === 0) return
    setDeletingHistory(true)
    try {
      if (ids.length === 1) await deleteAlertHistory(ids[0])
      else await batchDeleteAlertHistory(ids)
      message.success(`已删除 ${ids.length} 条告警历史`)
      setSelectedHistoryKeys([])
      await fetchHistory(1)
    } catch { message.error('删除告警历史失败') }
    finally { setDeletingHistory(false) }
  }

  const fetchChannels = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getNotificationChannels()
      setChannels(res.data || [])
    } catch (e) {
      message.error('加载通知渠道失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchClusters()
    fetchChannels()
  }, [fetchClusters, fetchChannels])

  useEffect(() => {
    if (activeTab === 'rules') fetchRules(1)
    else if (activeTab === 'overview') fetchOverview()
    else if (activeTab === 'analytics') fetchAnalytics()
    else if (activeTab === 'incidents') fetchIncidents(1)
    else if (activeTab === 'history') fetchHistory(1)
    else if (activeTab === 'metrics') fetchMetrics()
    else if (activeTab === 'silences') fetchSilences()
    else if (activeTab === 'escalation') fetchEscalationPolicies()
    else fetchChannels()
    // 仅在切换 Tab 时自动加载；分页由表格 onChange 触发
  }, [activeTab])

  const openCreateRule = () => {
    setEditingRule(null)
    ruleForm.resetFields()
    ruleForm.setFieldsValue({
      metric: 'cpu',
      metric_source: 'builtin',
      condition: '>',
      threshold: 80,
      severity: 'warning',
      no_data_state: 'keep',
      resource: 'node',
      enabled: true,
      channels: [],
    })
    setRuleModalOpen(true)
  }

  const openEditRule = (rule: AlertRule) => {
    setEditingRule(rule)
    ruleForm.setFieldsValue({
      name: rule.name,
      cluster_id: rule.cluster_id,
      namespace: rule.namespace,
      resource: rule.resource,
      metric: rule.metric,
      metric_source: rule.metric_source || 'builtin',
      query: rule.query,
      condition: rule.condition,
      threshold: rule.threshold,
      recovery_condition: rule.recovery_condition,
      recovery_threshold: rule.recovery_threshold,
      severity: rule.severity || 'warning',
      no_data_state: rule.no_data_state || 'keep',
      duration: rule.duration,
      channels: parseChannelIDs(rule.channels),
      enabled: rule.enabled,
    })
    setRuleModalOpen(true)
  }

  const submitRule = async () => {
    try {
      const values = await ruleForm.validateFields()
      if (editingRule) {
        await updateAlertRule(editingRule.id, values)
        message.success('规则已更新')
      } else {
        await createAlertRule(values)
        message.success('规则已创建')
      }
      setRuleModalOpen(false)
      fetchRules(rulesPage)
    } catch (e: any) {
      if (e?.errorFields) return
      message.error('保存规则失败')
    }
  }

  const removeRule = async (id: number) => {
    try {
      await deleteAlertRule(id)
      message.success('规则已删除')
      fetchRules(rulesPage)
    } catch {
      message.error('删除失败')
    }
  }

  const toggleRule = async (rule: AlertRule, enabled: boolean) => {
    try {
      await updateAlertRule(rule.id, { enabled })
      fetchRules(rulesPage)
    } catch {
      message.error('更新失败')
    }
  }

  const openCreateChannel = () => {
    setEditingChannel(null)
    channelForm.resetFields()
    channelForm.setFieldsValue({
      type: 'webhook',
      enabled: true,
      webhook_url: '',
      secret: '',
    })
    setChannelModalOpen(true)
  }

  const openEditChannel = (ch: NotificationChannel) => {
    setEditingChannel(ch)
    const cfg = parseChannelConfig(ch.config)
    channelForm.setFieldsValue({
      name: ch.name,
      type: ch.type,
      enabled: ch.enabled,
      webhook_url: cfg.webhook_url,
      secret: cfg.secret,
    })
    setChannelModalOpen(true)
  }

  const submitChannel = async () => {
    try {
      const values = await channelForm.validateFields()
      const config = JSON.stringify({
        webhook_url: values.webhook_url,
        secret: values.secret || '',
      })
      const payload = {
        name: values.name,
        type: values.type,
        config,
        enabled: values.enabled,
      }
      if (editingChannel) {
        await updateNotificationChannel(editingChannel.id, payload)
        message.success('渠道已更新')
      } else {
        await createNotificationChannel(payload)
        message.success('渠道已创建')
      }
      setChannelModalOpen(false)
      fetchChannels()
    } catch (e: any) {
      if (e?.errorFields) return
      message.error('保存渠道失败')
    }
  }

  const removeChannel = async (id: number) => {
    try {
      await deleteNotificationChannel(id)
      message.success('渠道已删除')
      fetchChannels()
    } catch {
      message.error('删除失败')
    }
  }

  const toggleChannel = async (ch: NotificationChannel, enabled: boolean) => {
    try {
      await updateNotificationChannel(ch.id, { enabled })
      fetchChannels()
    } catch {
      message.error('更新失败')
    }
  }

  const handleAcknowledgeIncident = async (id: number) => { try { await acknowledgeIncident(id); message.success('事件已确认'); fetchIncidents(incidentPage) } catch { message.error('确认事件失败') } }
  const handleAssignIncident = async (id: number) => { const raw = window.prompt('请输入分派用户 ID，留空表示取消分派'); if (raw === null) return; try { await assignIncident(id, raw.trim() ? Number(raw) : undefined); message.success('事件分派已更新'); fetchIncidents(incidentPage) } catch { message.error('事件分派失败') } }
  const handleEscalateIncident = async (id: number) => { try { await escalateIncident(id, { reason: '控制台人工升级' }); message.success('事件已升级'); fetchIncidents(incidentPage) } catch { message.error('事件升级失败') } }
  useEffect(()=>{
    if(activeTab!=='incidents'||!incidents.some(v=>v.ai_status==='pending'))return
    const timer=window.setTimeout(()=>void fetchIncidents(incidentPage),5000)
    return ()=>window.clearTimeout(timer)
  },[incidents,activeTab,incidentPage,fetchIncidents])
  const handleIncidentAI = async (id: number) => { try { await generateIncidentAIReport(id); void fetchIncidents(incidentPage); message.success('AI 事件分析已开始') } catch { message.error('启动 AI 分析失败') } }
  const handleCreateMaintenanceWindow = async () => {
    const starts = new Date()
    const ends = new Date(starts.getTime() + 60 * 60 * 1000)
    try { await createAlertMaintenanceWindow({ name: `临时维护-${starts.toLocaleTimeString()}`, matchers: {}, reason: '控制台临时维护窗口', starts_at: starts.toISOString(), ends_at: ends.toISOString() }); message.success('已创建 1 小时维护窗口'); fetchSilences() } catch { message.error('创建维护窗口失败') }
  }
  const handleCreateSilence = async () => {
    const starts = new Date()
    const ends = new Date(starts.getTime() + 60 * 60 * 1000)
    try { await createAlertSilence({ name: `临时静默-${starts.toLocaleTimeString()}`, matchers: {}, reason: '控制台临时静默', starts_at: starts.toISOString(), ends_at: ends.toISOString() }); message.success('已创建 1 小时静默'); fetchSilences() } catch { message.error('创建静默失败') }
  }
  const handleDeleteSilence = async (id: number) => { try { await deleteAlertSilence(id); message.success('已删除静默规则'); fetchSilences() } catch { message.error('删除静默规则失败') } }
  const handleDeleteMaintenanceWindow = async (id: number) => { try { await deleteAlertMaintenanceWindow(id); message.success('已删除维护窗口'); fetchSilences() } catch { message.error('删除维护窗口失败') } }
  const handleCreateEscalationPolicy = async () => { try { const values = await policyForm.validateFields(); await createAlertEscalationPolicy(values); message.success('升级策略已创建'); setPolicyModalOpen(false); policyForm.resetFields(); fetchEscalationPolicies() } catch (e: any) { if (!e?.errorFields) message.error('创建升级策略失败') } }
  const handleMetricQuery = async () => { if (!metricQuery.trim()) return; try { const result = await queryMetric(metricQuery, metricStart || metricEnd ? { start: metricStart || undefined, end: metricEnd || undefined, step: metricStep || undefined } : undefined); setMetricResult(result); } catch { message.error('PromQL 查询失败') } }

  const ruleColumns: ColumnsType<AlertRule> = [
    { title: '名称', dataIndex: 'name', key: 'name' },
    {
      title: '集群',
      key: 'cluster',
      render: (_, r) => r.cluster?.display_name || r.cluster?.name || r.cluster_id,
    },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace', render: (v) => v || '-' },
    { title: '资源', dataIndex: 'resource', key: 'resource' },
    {
      title: '条件',
      key: 'cond',
      render: (_, r) => (
        <Text code>
          {r.metric} {r.condition} {r.threshold}
        </Text>
      ),
    },
    {
      title: '渠道',
      key: 'channels',
      render: (_, r) => {
        const ids = parseChannelIDs(r.channels)
        if (!ids.length) return '-'
        return (
          <Space wrap size={[4, 4]}>
            {ids.map((id) => {
              const ch = channels.find((c) => c.id === id)
              return <Tag key={id}>{ch?.name || `#${id}`}</Tag>
            })}
          </Space>
        )
      },
    },
    {
      title: '持续',
      dataIndex: 'duration',
      key: 'duration',
      width: 80,
      render: (v) => v || '立即',
    },
    {
      title: '评估',
      key: 'eval',
      width: 160,
      render: (_, r) => {
        if (r.last_eval_error) {
          return <Tag color="error" title={r.last_eval_error}>失败</Tag>
        }
        if (r.last_eval_at) {
          return <Tag color="success" title={new Date(r.last_eval_at).toLocaleString()}>正常</Tag>
        }
        return <Tag>未评估</Tag>
      },
    },
    {
      title: '启用',
      dataIndex: 'enabled',
      key: 'enabled',
      render: (v, r) => <Switch checked={v} onChange={(checked) => toggleRule(r, checked)} />,
    },
    {
      title: '最近告警',
      dataIndex: 'last_alert',
      key: 'last_alert',
      render: (v) => (v ? new Date(v).toLocaleString() : '-'),
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, r) => (
        <Space>
          <Button type="link" icon={<EditOutlined />} onClick={() => openEditRule(r)}>
            编辑
          </Button>
          <Popconfirm title="确认删除该规则？" onConfirm={() => removeRule(r.id)}>
            <Button type="link" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  const historyColumns: ColumnsType<AlertHistory> = [
    {
      title: '时间',
      dataIndex: 'triggered_at',
      key: 'triggered_at',
      render: (v) => (v ? new Date(v).toLocaleString() : '-'),
    },
    {
      title: '规则',
      key: 'rule',
      render: (_, h) => h.rule?.name || (h.rule_id ? `#${h.rule_id}` : '外部'),
    },
    {
      title: '集群',
      key: 'cluster',
      render: (_, h) => h.cluster?.display_name || h.cluster?.name || h.cluster_id || '-',
    },
    { title: '资源', dataIndex: 'resource', key: 'resource', render: (v) => v || '-' },
    { title: '消息', dataIndex: 'message', key: 'message', ellipsis: true },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (v) => (
        <Badge status={v === 'firing' ? 'error' : 'success'} text={v || '-'} />
      ),
    },
    {
      title: '已通知',
      dataIndex: 'notified',
      key: 'notified',
      render: (v) => (v ? <Tag color="green">是</Tag> : <Tag>否</Tag>),
    },
    ...(canDeleteHistory ? [{
      title: '操作', key: 'action', width: 80,
      render: (_: unknown, row: AlertHistory) => <Popconfirm title="删除这条告警历史？" onConfirm={() => handleDeleteHistory([row.id])}><Button type="link" danger icon={<DeleteOutlined />} disabled={deletingHistory} /></Popconfirm>,
    }] : []),
  ]

  const channelColumns: ColumnsType<NotificationChannel> = [
    { title: '名称', dataIndex: 'name', key: 'name' },
    {
      title: '类型',
      dataIndex: 'type',
      key: 'type',
      render: (v) => <Tag color="blue">{v}</Tag>,
    },
    {
      title: 'Webhook',
      key: 'url',
      ellipsis: true,
      render: (_, ch) => parseChannelConfig(ch.config).webhook_url || '-',
    },
    {
      title: '启用',
      dataIndex: 'enabled',
      key: 'enabled',
      render: (v, ch) => <Switch checked={v} onChange={(checked) => toggleChannel(ch, checked)} />,
    },
    {
      title: '操作',
      key: 'actions',
      render: (_, ch) => (
        <Space>
          <Button type="link" icon={<EditOutlined />} onClick={() => openEditChannel(ch)}>
            编辑
          </Button>
          <Popconfirm title="确认删除该渠道？" onConfirm={() => removeChannel(ch.id)}>
            <Button type="link" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  const incidentColumns: ColumnsType<Incident> = [
    { title: '事件', dataIndex: 'title', key: 'title', ellipsis: true },
    { title: '集群', dataIndex: 'cluster_id', key: 'cluster_id' },
    { title: '级别', dataIndex: 'severity', key: 'severity', render: (v) => <Tag color={v === 'critical' ? 'red' : v === 'high' ? 'orange' : 'blue'}>{v}</Tag> },
    { title: '状态', dataIndex: 'status', key: 'status', render: (v) => <Tag>{v}</Tag> },
    { title: '告警数', dataIndex: 'alert_count', key: 'alert_count', render: (v) => v || 0 },
    { title: '升级级别', dataIndex: 'escalation_level', key: 'escalation_level', render: (v) => `L${v || 0}` },
    { title: '首次发现', dataIndex: 'first_seen_at', key: 'first_seen_at', render: (v) => new Date(v).toLocaleString() },
    { title: '最近发现', dataIndex: 'last_seen_at', key: 'last_seen_at', render: (v) => new Date(v).toLocaleString() },
    { title: '操作', key: 'actions', render: (_, row) => <Space><Button size="small" onClick={() => handleAcknowledgeIncident(row.id)} disabled={row.status !== 'open'}>确认</Button><Button size="small" onClick={() => handleAssignIncident(row.id)}>分派</Button><Button size="small" onClick={() => handleEscalateIncident(row.id)}>升级</Button>{row.ai_status==='completed'&&row.ai_report&&<Button size="small" onClick={()=>Modal.info({title:row.title,width:760,content:<div style={{whiteSpace:'pre-wrap',maxHeight:'65vh',overflow:'auto'}}>{row.ai_report}</div>})}>查看报告</Button>}
      {row.ai_status==='failed'&&<Tag color="error">分析失败，请检查模型配置</Tag>}
      {row.ai_status==='unavailable'&&<Tag color="warning">未启用 AI 模型</Tag>}
      <Button size="small" disabled={row.ai_status==='pending'} onClick={() => handleIncidentAI(row.id)}>{row.ai_status==='pending'?'分析中':'AI 分析'}</Button></Space> },
  ]

  const metricColumns: ColumnsType<MetricDefinition> = [
    { title: '指标', dataIndex: 'key', key: 'key' },
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '来源', dataIndex: 'source', key: 'source', render: (v) => <Tag>{v}</Tag> },
    { title: '单位', dataIndex: 'unit', key: 'unit' },
    { title: '聚合', dataIndex: 'aggregation', key: 'aggregation' },
    { title: '适用资源', dataIndex: 'resource_types', key: 'resource_types' },
    { title: '说明', dataIndex: 'description', key: 'description', ellipsis: true },
  ]

  const silenceColumns = [
    { title: '类型', dataIndex: 'kind', key: 'kind', render: (v: string) => <Tag color={v === '维护窗口' ? 'orange' : 'blue'}>{v}</Tag> },
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '原因', dataIndex: 'reason', key: 'reason' },
    { title: '开始', dataIndex: 'starts_at', key: 'starts_at', render: (v: string) => new Date(v).toLocaleString() },
    { title: '结束', dataIndex: 'ends_at', key: 'ends_at', render: (v: string) => new Date(v).toLocaleString() },
    { title: '操作', key: 'action', render: (_: unknown, row: AlertSilence & { kind: string }) => <Button danger size="small" onClick={() => row.kind === '维护窗口' ? handleDeleteMaintenanceWindow(row.id) : handleDeleteSilence(row.id)}>删除</Button> },
  ]

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4} style={{ margin: 0 }}>
          <BellOutlined style={{ marginRight: 8 }} />
          告警中心
        </Title>
        <Button
          icon={<ReloadOutlined />}
          onClick={() => {
            if (activeTab === 'rules') fetchRules(rulesPage)
            else if (activeTab === 'overview') fetchOverview()
            else if (activeTab === 'analytics') fetchAnalytics()
            else if (activeTab === 'incidents') fetchIncidents(incidentPage)
            else if (activeTab === 'history') fetchHistory(historyPage)
            else if (activeTab === 'metrics') fetchMetrics()
            else if (activeTab === 'silences') fetchSilences()
            else if (activeTab === 'escalation') fetchEscalationPolicies()
            else fetchChannels()
          }}
        >
          刷新
        </Button>
      </div>

      <Card>
        <Tabs
          activeKey={activeTab}
          onChange={(k) => setActiveTab(k as typeof ALERT_TABS[number])}
          items={[
            {
              key: 'overview',
              label: '总览',
              children: (
                <Space direction="vertical" size="large" style={{ width: '100%' }}>
                  <Space wrap size="large">
                    <Card><Statistic title="活跃事件" value={overview.active_incidents || 0} /></Card>
                    <Card><Statistic title="高优先级事件" value={overview.critical_incidents || 0} valueStyle={{ color: '#cf1322' }} /></Card>
                    <Card><Statistic title="待确认事件" value={overview.pending_incidents || 0} /></Card>
                    <Card><Statistic title="触发告警" value={overview.firing_alerts || 0} /></Card>
                    <Card><Statistic title="已恢复告警" value={overview.resolved_alerts || 0} /></Card>
                  </Space>
                  <Descriptions bordered size="small" column={2} title="运营说明">
                    <Descriptions.Item label="告警状态">告警事件支持确认、恢复、静默和 AI 分析</Descriptions.Item>
                    <Descriptions.Item label="指标来源">内置 Kubernetes 指标 + Prometheus/VictoriaMetrics</Descriptions.Item>
                  </Descriptions>
                </Space>
              ),
            },
            {
              key: 'analytics',
              label: '运营分析',
              children: (
                <Space wrap size="large">
                  <Card><Statistic title="MTTA（秒）" value={Math.round(analytics.mtta_seconds || 0)} /></Card>
                  <Card><Statistic title="MTTR（秒）" value={Math.round(analytics.mttr_seconds || 0)} /></Card>
                  <Card><Statistic title="噪声率" value={`${((analytics.noise_rate || 0) * 100).toFixed(1)}%`} /></Card>
                  <Card><Statistic title="窗口告警" value={analytics.total_alerts || 0} /></Card>
                  <Card><Statistic title="风暴抑制" value={analytics.suppressed_alerts || 0} /></Card>
                </Space>
              ),
            },
            {
              key: 'rules',
              label: '规则',
              children: (
                <>
                  <div style={{ marginBottom: 12 }}>
                    <Button type="primary" icon={<PlusOutlined />} onClick={openCreateRule}>
                      新建规则
                    </Button>
                  </div>
                  <Table
                    rowKey="id"
                    loading={loading}
                    columns={ruleColumns}
                    dataSource={rules}
                    pagination={{
                      current: rulesPage,
                      total: rulesTotal,
                      pageSize: 10,
                      onChange: (p) => fetchRules(p),
                    }}
                  />
                </>
              ),
            },
            {
              key: 'incidents',
              label: '事件',
              children: <Table rowKey="id" loading={loading} columns={incidentColumns} dataSource={incidents} pagination={{ current: incidentPage, total: incidentsTotal, pageSize: 20, onChange: (p) => fetchIncidents(p) }} />,
            },
            {
              key: 'history',
              label: (
                <span>
                  <HistoryOutlined /> 历史
                </span>
              ),
              children: (
                <>
                {canDeleteHistory && <div style={{ marginBottom: 12 }}><Popconfirm title={`删除选中的 ${selectedHistoryKeys.length} 条告警历史？`} onConfirm={() => handleDeleteHistory(selectedHistoryKeys.map(Number))} okText="删除" okButtonProps={{ danger: true }}><Button danger icon={<DeleteOutlined />} disabled={selectedHistoryKeys.length === 0 || deletingHistory}>删除所选{selectedHistoryKeys.length > 0 ? ` (${selectedHistoryKeys.length})` : ''}</Button></Popconfirm></div>}
                <Table
                  rowKey="id"
                  loading={loading}
                  columns={historyColumns}
                  dataSource={history}
                  rowSelection={canDeleteHistory ? { selectedRowKeys: selectedHistoryKeys, preserveSelectedRowKeys: true, onChange: (keys) => { if (keys.length > 100) message.warning('每次最多选择 100 条'); setSelectedHistoryKeys(keys.slice(0, 100)) } } : undefined}
                  pagination={{
                    current: historyPage,
                    total: historyTotal,
                    pageSize: 20,
                    onChange: (p) => fetchHistory(p),
                  }}
                />
                </>
              ),
            },
            {
              key: 'metrics',
              label: '指标目录',
              children: (
                <Space direction="vertical" style={{ width: '100%' }}>
                  <Space.Compact style={{ width: '100%' }}><Input value={metricQuery} onChange={(e) => setMetricQuery(e.target.value)} placeholder="输入 PromQL，例如 up" /><Input value={metricStart} onChange={(e) => setMetricStart(e.target.value)} placeholder="start（可选）" /><Input value={metricEnd} onChange={(e) => setMetricEnd(e.target.value)} placeholder="end（可选）" /><Input value={metricStep} onChange={(e) => setMetricStep(e.target.value)} placeholder="step" style={{ width: 90 }} /><Button type="primary" onClick={handleMetricQuery}>查询</Button></Space.Compact>
                  {metricResult != null && <pre style={{ maxHeight: 240, overflow: 'auto', background: '#f5f5f5', padding: 12 }}>{JSON.stringify(metricResult, null, 2)}</pre>}
                  <Table rowKey="key" loading={loading} columns={metricColumns} dataSource={metrics} pagination={false} />
                </Space>
              ),
            },
            {
              key: 'silences',
              label: '静默/维护',
              children: (
                <>
                  <div style={{ marginBottom: 12 }}><Space><Button type="primary" onClick={handleCreateMaintenanceWindow}>创建 1 小时维护窗口</Button><Button onClick={handleCreateSilence}>创建 1 小时静默</Button></Space></div>
                  <Table rowKey={(row) => `${row.kind}-${row.id}`} loading={loading} columns={silenceColumns} dataSource={[...silences.map((row) => ({ ...row, kind: '静默' })), ...maintenanceWindows.map((row) => ({ ...row, kind: '维护窗口' }))]} pagination={false} />
                </>
              ),
            },
            {
              key: 'escalation',
              label: '升级策略',
              children: (
                <>
                  <div style={{ marginBottom: 12 }}><Button type="primary" icon={<PlusOutlined />} onClick={() => { policyForm.resetFields(); policyForm.setFieldsValue({ severity: 'high', delay_seconds: 300, max_level: 3, enabled: true, channels: [] }); setPolicyModalOpen(true) }}>新建升级策略</Button></div>
                  <Table
                    rowKey="id"
                    loading={loading}
                    dataSource={escalationPolicies}
                    pagination={false}
                    columns={[
                    { title: '名称', dataIndex: 'name', key: 'name' },
                    { title: '级别', dataIndex: 'severity', key: 'severity', render: (v: string) => v || '全部' },
                    { title: '延迟（秒）', dataIndex: 'delay_seconds', key: 'delay_seconds' },
                    { title: '最大级别', dataIndex: 'max_level', key: 'max_level', render: (v: number) => `L${v}` },
                    { title: '状态', dataIndex: 'enabled', key: 'enabled', render: (v: boolean) => <Tag color={v ? 'green' : 'default'}>{v ? '启用' : '停用'}</Tag> },
                    { title: '操作', key: 'actions', render: (_: unknown, row: AlertEscalationPolicy) => <Button danger size="small" onClick={async () => { try { await deleteAlertEscalationPolicy(row.id); fetchEscalationPolicies() } catch { message.error('删除升级策略失败') } }}>删除</Button> },
                    ]}
                  />
                </>
              ),
            },
            {
              key: 'channels',
              label: '通知渠道',
              children: (
                <>
                  <div style={{ marginBottom: 12 }}>
                    <Button type="primary" icon={<PlusOutlined />} onClick={openCreateChannel}>
                      新建渠道
                    </Button>
                  </div>
                  <Table
                    rowKey="id"
                    loading={loading}
                    columns={channelColumns}
                    dataSource={channels}
                    pagination={false}
                  />
                </>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={editingRule ? '编辑规则' : '新建规则'}
        open={ruleModalOpen}
        onCancel={() => setRuleModalOpen(false)}
        onOk={submitRule}
        destroyOnClose
        width={640}
      >
        <Form form={ruleForm} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="例如：节点 CPU 过高" />
          </Form.Item>
          <Form.Item name="cluster_id" label="集群" rules={[{ required: true, message: '请选择集群' }]}>
            <Select
              options={clusters.map((c) => ({
                value: c.id,
                label: c.display_name || c.name,
              }))}
              placeholder="选择集群"
            />
          </Form.Item>
          <Space style={{ display: 'flex' }} size="middle">
            <Form.Item name="resource" label="资源类型" rules={[{ required: true }]} style={{ flex: 1 }}>
              <Select
                options={[
                  { value: 'node', label: 'Node' },
                  { value: 'pod', label: 'Pod' },
                  { value: 'deployment', label: 'Deployment' },
                ]}
              />
            </Form.Item>
            <Form.Item name="namespace" label="命名空间" style={{ flex: 1 }}>
              <Input placeholder="pod/deployment 必填" />
            </Form.Item>
          </Space>
          <Space style={{ display: 'flex' }} size="middle">
            <Form.Item name="metric_source" label="指标来源" style={{ flex: 1 }}>
              <Select options={[{ value: 'builtin', label: 'Kubernetes 内置指标' }, { value: 'prometheus', label: 'Prometheus / VictoriaMetrics' }]} />
            </Form.Item>
            <Form.Item name="severity" label="严重级别" style={{ flex: 1 }}>
              <Select options={['critical', 'high', 'warning', 'info'].map((v) => ({ value: v, label: v }))} />
            </Form.Item>
            <Form.Item name="no_data_state" label="无数据" style={{ flex: 1 }}>
              <Select options={[{ value: 'keep', label: '保持' }, { value: 'alert', label: '触发' }, { value: 'ok', label: '正常' }]} />
            </Form.Item>
          </Space>
          <Form.Item name="query" label="PromQL 查询" extra="Prometheus 来源必填；内置指标无需填写">
            <Input.TextArea rows={2} placeholder="例如 sum(rate(container_cpu_usage_seconds_total[5m])) by (namespace,pod)" />
          </Form.Item>
          <Space style={{ display: 'flex' }} size="middle">
            <Form.Item name="metric" label="指标" rules={[{ required: true }]} style={{ flex: 1 }}>
              <Select
                showSearch
                options={[
                  { value: 'cpu', label: 'CPU' },
                  { value: 'memory', label: 'Memory' },
                  { value: 'node.condition', label: 'Node 健康状态' },
                  { value: 'pod.restarts', label: 'Pod 重启次数' },
                  { value: 'pod.ready', label: 'Pod Ready' },
                  { value: 'deployment.availability', label: 'Deployment 可用率' },
                  { value: 'deployment.rollout', label: 'Deployment 发布状态' },
                  { value: 'service.backends', label: 'Service 后端数' },
                  { value: 'pvc.usage', label: 'PVC 使用率' },
                  { value: 'node.network.receive', label: '节点网络接收' },
                  { value: 'node.network.transmit', label: '节点网络发送' },
                  { value: 'pod.network.receive', label: 'Pod 网络接收' },
                  { value: 'pod.network.transmit', label: 'Pod 网络发送' },
                ]}
              />
            </Form.Item>
            <Form.Item name="condition" label="条件" rules={[{ required: true }]} style={{ width: 120 }}>
              <Select
                options={['>', '<', '>=', '<=', '=='].map((v) => ({ value: v, label: v }))}
              />
            </Form.Item>
            <Form.Item name="threshold" label="阈值" rules={[{ required: true }]} style={{ flex: 1 }}>
              <InputNumber style={{ width: '100%' }} placeholder="节点用百分比，Pod 用 m/Mi" />
            </Form.Item>
          </Space>
          <Form.Item
            name="duration"
            label="持续时间"
            extra="条件需持续满足该时长后才触发，如 5m / 10m / 1h；留空表示立即触发"
          >
            <Input placeholder="可选，如 5m" />
          </Form.Item>
          <Space style={{ display: 'flex' }} size="middle">
            <Form.Item name="recovery_condition" label="恢复条件" style={{ flex: 1 }}>
              <Select allowClear options={['<', '<=', '==', '>', '>='].map((v) => ({ value: v, label: v }))} placeholder="默认使用反向条件" />
            </Form.Item>
            <Form.Item name="recovery_threshold" label="恢复阈值" style={{ flex: 1 }}>
              <InputNumber style={{ width: '100%' }} />
            </Form.Item>
          </Space>
          <Form.Item name="channels" label="通知渠道">
            <Select
              mode="multiple"
              allowClear
              placeholder="选择通知渠道"
              options={channels.map((c) => ({
                value: c.id,
                label: `${c.name} (${c.type})`,
              }))}
            />
          </Form.Item>
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingChannel ? '编辑渠道' : '新建渠道'}
        open={channelModalOpen}
        onCancel={() => setChannelModalOpen(false)}
        onOk={submitChannel}
        destroyOnClose
      >
        <Form form={channelForm} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="type" label="类型" rules={[{ required: true }]}>
            <Select
              options={[
                { value: 'webhook', label: 'Webhook' },
                { value: 'dingtalk', label: '钉钉' },
                { value: 'feishu', label: '飞书' },
                { value: 'wechat', label: '企业微信' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="webhook_url"
            label="Webhook URL"
            rules={[{ required: true, message: '请输入 webhook_url' }]}
          >
            <Input placeholder="https://..." />
          </Form.Item>
          {(channelType === 'dingtalk' || channelType === 'webhook') && (
            <Form.Item name="secret" label="加签密钥（可选）">
              <Input.Password placeholder="钉钉 secret，可留空" />
            </Form.Item>
          )}
          <Form.Item name="enabled" label="启用" valuePropName="checked">
            <Switch />
          </Form.Item>
          <Text type="secondary">
            将保存为 JSON：{`{"webhook_url":"...","secret":""}`}
          </Text>
        </Form>
      </Modal>

      <Modal
        title="新建升级策略"
        open={policyModalOpen}
        onCancel={() => setPolicyModalOpen(false)}
        onOk={handleCreateEscalationPolicy}
        destroyOnClose
      >
        <Form form={policyForm} layout="vertical">
          <Form.Item name="name" label="名称" rules={[{ required: true }]}><Input placeholder="例如：高优先级 5 分钟升级" /></Form.Item>
          <Space style={{ display: 'flex' }} size="middle">
            <Form.Item name="severity" label="严重级别" style={{ flex: 1 }}><Select options={[{ value: '', label: '全部' }, 'critical', 'high', 'warning', 'info'].map((v) => typeof v === 'string' ? { value: v, label: v } : v)} /></Form.Item>
            <Form.Item name="delay_seconds" label="延迟（秒）" rules={[{ required: true, min: 1 }]} style={{ flex: 1 }}><InputNumber min={1} style={{ width: '100%' }} /></Form.Item>
            <Form.Item name="max_level" label="最大级别" style={{ flex: 1 }}><InputNumber min={1} max={10} style={{ width: '100%' }} /></Form.Item>
          </Space>
          <Form.Item name="enabled" label="启用" valuePropName="checked"><Switch /></Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default Alerts
