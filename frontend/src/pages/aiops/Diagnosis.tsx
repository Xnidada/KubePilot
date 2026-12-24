import { useLocation } from 'react-router-dom'
import { allClusters } from '../apps/scope'
import { useState, useEffect, useMemo } from 'react'
import {
  Card,
  Form,
  Input,
  Select,
  Button,
  Space,
  Typography,
  message,
  Spin,
  Divider,
  List,
  Tag,
  Segmented,
  Row,
  Col,
  Badge,
  Alert,
} from 'antd'
import {
  SearchOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  CodeOutlined,
  BugOutlined,
  FileTextOutlined,
  SafetyOutlined,
  InfoCircleOutlined,
} from '@ant-design/icons'
import { diagnoseResource, DiagnosisResponse, analyzeLogs, AnalyzeLogsResponse } from '../../api/aiops'
import { Cluster } from '../../api/cluster'
import { getNamespaceNames } from '../../api/workload'
import { diagnosisTarget, loadDiagnosisNames, resourceTypes } from './diagnosisResources'
import MarkdownRenderer from '../../components/MarkdownRenderer'
import { AIReadOnlyBanner } from '../../components/AIReadOnlyBanner'
import { useAuthStore } from '../../stores/auth'

const { Title, Text } = Typography
const { TextArea } = Input

const AIDiagnosis: React.FC = () => {
  const { hasPermission } = useAuthStore()
  const canExecute = hasPermission('aiops', 'execute')
  const [form] = Form.useForm()
  const [loading, setLoading] = useState(false)
  const location = useLocation()
  const requested = location.state as { type?: string; name?: string; container?: string; mode?: string } | null
  const [mode, setMode] = useState(requested?.mode === 'logs' ? 'logs' : 'problem')
  const [result, setResult] = useState<DiagnosisResponse | null>(null)
  const [logResult, setLogResult] = useState<AnalyzeLogsResponse | null>(null)
  const [reviewLogs, setReviewLogs] = useState(false)
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [spaces, setSpaces] = useState<{ id: number; names: string[] }>()
  const clusterId: number | undefined = Form.useWatch('cluster_id', form)
  const namespace: string | undefined = Form.useWatch('namespace', form)
  const resourceType: string | undefined = Form.useWatch('resource_type', { form, preserve: true })
  const isNode = mode === 'problem' && resourceType === 'node'
  const namespaces = spaces?.id === clusterId ? spaces?.names : undefined
  const target = useMemo(
    () => diagnosisTarget(
      mode, resourceType, clusterId, namespace && namespaces?.includes(namespace) ? namespace : undefined,
    ),
    [mode, resourceType, clusterId, namespace, namespaces],
  )
  const [candidates, setCandidates] = useState<{ target: typeof target; names: string[] }>()
  const names = candidates?.target === target ? candidates?.names : undefined

  useEffect(() => {
    let active = true
    allClusters().then((list) => {
      if (!active) return
      setClusters(list)
      const params = new URLSearchParams(location.search)
      const id = Number(params.get('cluster'))
      const ns = params.get('ns')
      if (!requested?.name || !ns || !list.some((c) => c.id === id)) return
      form.setFieldsValue({
        cluster_id: id, namespace: ns, resource_type: requested.type || 'pod',
        resource_name: requested.name, container: requested.container,
      })
    }).catch(() => {
      if (active) message.error('读取集群失败，请刷新重试')
    })
    return () => { active = false }
  }, [form, location.search, requested])

  useEffect(() => {
    if (!clusterId) return
    let active = true
    setSpaces(undefined)
    getNamespaceNames(clusterId).then((res) => {
      if (active) setSpaces({ id: clusterId, names: res.data || [] })
    }).catch(() => {
      if (active) setSpaces({ id: clusterId, names: [] })
    })
    return () => { active = false }
  }, [clusterId])

  useEffect(() => {
    if (!target) return
    let active = true
    loadDiagnosisNames(target).then((list) => {
      if (active) setCandidates({ target, names: list })
    }).catch(() => {
      if (active) setCandidates({ target, names: [] })
    })
    return () => { active = false }
  }, [target])

  const clearResource = () => {
    setReviewLogs(!!form.getFieldValue('logs'))
    form.setFieldsValue({ resource_name: undefined, container: '' })
    setResult(null)
    setLogResult(null)
  }

  const handleChange = (changed: Record<string, unknown>) => {
    if ('logs' in changed) setReviewLogs(false)
    if ('cluster_id' in changed) form.setFieldValue('namespace', undefined)
    if ('cluster_id' in changed || 'resource_type' in changed || 'namespace' in changed) {
      clearResource()
    } else if ('resource_name' in changed || 'container' in changed) {
      setReviewLogs(!!form.getFieldValue('logs'))
      if ('resource_name' in changed) form.setFieldValue('container', '')
      setResult(null)
      setLogResult(null)
    }
  }

  // 问题诊断
  const handleSubmit = async (values: any) => {
    if (!canExecute) {
      message.warning('当前为只读权限，无法执行诊断')
      return
    }
    setLoading(true)
    setResult(null)
    setLogResult(null)

    try {
      const res = await diagnoseResource({
        cluster_id: values.cluster_id,
        resource_type: values.resource_type,
        resource_name: values.resource_name,
        namespace: target?.namespace,
        problem: values.problem || '', // 问题描述可选
      })

      if (res.code === 0) {
        setResult(res.data)
      } else {
        message.error('诊断失败')
      }
    } catch (error) {
      console.error('Diagnosis error:', error)
      message.error('诊断服务不可用，请检查 LLM 配置')
    } finally {
      setLoading(false)
    }
  }

  // 日志问诊
  const handleLogSubmit = async (values: any) => {
    if (reviewLogs) return
    if (!canExecute) {
      message.warning('当前为只读权限，无法执行日志问诊')
      return
    }
    setLoading(true)
    setResult(null)
    setLogResult(null)

    try {
      const res = await analyzeLogs({
        cluster_id: values.cluster_id,
        resource_name: values.resource_name,
        namespace: values.namespace,
        container: values.container,
        lines: values.lines || 100,
        logs: values.logs,
      })

      if (res.code === 0) {
        setLogResult(res.data)
      } else {
        message.error('分析失败')
      }
    } catch (error) {
      console.error('Log analysis error:', error)
      message.error('日志分析服务不可用，请检查 LLM 配置')
    } finally {
      setLoading(false)
    }
  }

  // 问题诊断结果
  const renderProblemResult = () => {
    if (!result) return null

    return (
      <Card title="🔍 诊断结果" style={{ marginTop: 24 }}>
        <div style={{ marginBottom: 24 }}>
          <Title level={5}>📋 原因分析</Title>
          <div style={{ background: '#f6f8fa', padding: 16, borderRadius: 8 }}>
            <MarkdownRenderer content={result.analysis} />
          </div>
        </div>

        {result.steps && result.steps.length > 0 && (
          <>
            <Divider />
            <div style={{ marginBottom: 24 }}>
              <Title level={5}>🔎 排查步骤</Title>
              <List
                dataSource={result.steps}
                renderItem={(step, index) => (
                  <List.Item>
                    <Space>
                      <Tag color="blue">{index + 1}</Tag>
                      <Text>{step}</Text>
                    </Space>
                  </List.Item>
                )}
              />
            </div>
          </>
        )}

        {result.solutions && result.solutions.length > 0 && (
          <>
            <Divider />
            <div style={{ marginBottom: 24 }}>
              <Title level={5}>✅ 解决方案</Title>
              <List
                dataSource={result.solutions}
                renderItem={(solution) => (
                  <List.Item>
                    <Space>
                      <CheckCircleOutlined style={{ color: '#52c41a' }} />
                      <Text>{solution}</Text>
                    </Space>
                  </List.Item>
                )}
              />
            </div>
          </>
        )}

        {result.commands && result.commands.length > 0 && (
          <>
            <Divider />
            <div style={{ marginBottom: 24 }}>
              <Title level={5}>💻 相关命令</Title>
              <List
                dataSource={result.commands}
                renderItem={(cmd) => (
                  <List.Item>
                    <Space>
                      <CodeOutlined />
                      <Text code copyable>{cmd}</Text>
                    </Space>
                  </List.Item>
                )}
              />
            </div>
          </>
        )}

        {result.prevention && result.prevention.length > 0 && (
          <>
            <Divider />
            <div>
              <Title level={5}>🛡️ 预防措施</Title>
              <List
                dataSource={result.prevention}
                renderItem={(item) => (
                  <List.Item>
                    <Space>
                      <ExclamationCircleOutlined style={{ color: '#faad14' }} />
                      <Text>{item}</Text>
                    </Space>
                  </List.Item>
                )}
              />
            </div>
          </>
        )}
      </Card>
    )
  }

  // 日志问诊结果
  const renderLogResult = () => {
    if (!logResult) return null

    const getSeverityColor = (severity: string) => {
      switch (severity) {
        case 'critical': return '#ff4d4f'
        case 'high': return '#ff7a45'
        case 'medium': return '#faad14'
        case 'low': return '#52c41a'
        default: return '#1890ff'
      }
    }

    const getSeverityText = (severity: string) => {
      switch (severity) {
        case 'critical': return '严重'
        case 'high': return '高'
        case 'medium': return '中'
        case 'low': return '低'
        default: return '未知'
      }
    }

    return (
      <div style={{ marginTop: 24 }}>
        <Card style={{ marginBottom: 16 }}>
          <Row gutter={16} align="middle">
            <Col span={18}>
              <Title level={4} style={{ margin: 0 }}>
                🔍 日志诊断结果
              </Title>
            </Col>
            <Col span={6} style={{ textAlign: 'right' }}>
              <Badge
                count={getSeverityText(logResult.severity)}
                style={{
                  backgroundColor: getSeverityColor(logResult.severity),
                  fontSize: 14,
                  padding: '0 12px',
                  height: 28,
                  lineHeight: '28px',
                }}
              />
            </Col>
          </Row>
        </Card>

        <Card title="📋 日志摘要" style={{ marginBottom: 16 }}>
          <Text>{logResult.summary}</Text>
        </Card>

        <Row gutter={16}>
          <Col span={12}>
            <Card title="🎯 根因分析" style={{ marginBottom: 16 }}>
              <Alert
                message={logResult.root_cause}
                type="warning"
                showIcon
              />
            </Card>
          </Col>
          <Col span={12}>
            <Card title="📊 发现的模式" style={{ marginBottom: 16 }}>
              <List
                size="small"
                dataSource={logResult.patterns}
                renderItem={(item) => (
                  <List.Item>
                    <Tag color="purple">{item}</Tag>
                  </List.Item>
                )}
              />
            </Card>
          </Col>
        </Row>

        <Row gutter={16}>
          <Col span={8}>
            <Card title="❌ 错误信息" size="small">
              <List
                size="small"
                dataSource={logResult.errors}
                renderItem={(item) => (
                  <List.Item>
                    <Space>
                      <ExclamationCircleOutlined style={{ color: '#ff4d4f' }} />
                      <Text type="danger">{item}</Text>
                    </Space>
                  </List.Item>
                )}
              />
            </Card>
          </Col>
          <Col span={8}>
            <Card title="✅ 解决方案" size="small">
              <List
                size="small"
                dataSource={logResult.solutions}
                renderItem={(item) => (
                  <List.Item>
                    <Space>
                      <SafetyOutlined style={{ color: '#52c41a' }} />
                      {item}
                    </Space>
                  </List.Item>
                )}
              />
            </Card>
          </Col>
          <Col span={8}>
            <Card title="💻 排查命令" size="small">
              <List
                size="small"
                dataSource={logResult.commands}
                renderItem={(item) => (
                  <List.Item>
                    <Text code copyable>{item}</Text>
                  </List.Item>
                )}
              />
            </Card>
          </Col>
        </Row>
      </div>
    )
  }

  return (
    <div>
      <AIReadOnlyBanner />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
        <Title level={4} style={{ margin: 0 }}>🔍 AI 智能诊断</Title>
        <Segmented
          value={mode}
          disabled={loading}
          onChange={(val) => {
            setMode(val as string)
            clearResource()
          }}
          options={[
            {
              label: <span><FileTextOutlined /> 问题诊断</span>,
              value: 'problem',
            },
            {
              label: <span><BugOutlined /> 日志问诊</span>,
              value: 'logs',
            },
          ]}
        />
      </div>

      <Card>
        <Form
          form={form}
          layout="vertical"
          initialValues={{ resource_type: 'pod' }}
          disabled={loading}
          onValuesChange={handleChange}
          onFinish={mode === 'logs' ? handleLogSubmit : handleSubmit}
        >
          <Row gutter={16}>
            <Col xs={24} md={mode === 'logs' ? 12 : 8}>
              <Form.Item name="cluster_id" label="集群" rules={[{ required: true, message: '请选择集群' }]}>
                <Select
                  placeholder="选择集群"
                  options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))}
                />
              </Form.Item>
            </Col>
            {mode === 'problem' && (
              <Col xs={24} md={8}>
                <Form.Item name="resource_type" label="资源类型" rules={[{ required: true, message: '请选择资源类型' }]}>
                  <Select placeholder="选择资源类型" options={resourceTypes} />
                </Form.Item>
              </Col>
            )}
            {!isNode && (
              <Col xs={24} md={mode === 'logs' ? 12 : 8}>
                <Form.Item name="namespace" label="命名空间" rules={[{ required: true, message: '请选择命名空间' }]}>
                  <Select
                    placeholder="选择命名空间"
                    allowClear
                    showSearch
                    disabled={loading || !clusterId}
                    loading={!!clusterId && !namespaces}
                    notFoundContent="没有可选的命名空间"
                    options={(namespaces || []).map(ns => ({ label: ns, value: ns }))}
                  />
                </Form.Item>
              </Col>
            )}
          </Row>
          <Form.Item
            name="resource_name"
            label={mode === 'logs' ? 'Pod 名称' : '资源名称'}
            rules={[
              { required: true, message: '请选择资源名称' },
              { validator: async (_, name) => {
                if (name && !names?.includes(name)) throw new Error('请核对当前环境，重新选择可用资源')
              } },
            ]}
          >
            <Select
              placeholder={mode === 'logs' ? '搜索或选择 Pod 名称' : '搜索或选择资源名称'}
              showSearch
              allowClear
              disabled={loading || !target}
              loading={!!target && !names}
              notFoundContent={names ? '没有符合条件的资源' : '正在读取资源'}
              options={(names || []).map(name => ({ label: name, value: name }))}
            />
          </Form.Item>

          {mode === 'problem' ? (
            <>
              <Alert
                message="提示"
                description="问题描述为可选项。如果不填写，AI 将自动获取资源的 describe 信息进行全面分析。"
                type="info"
                showIcon
                icon={<InfoCircleOutlined />}
                style={{ marginBottom: 16 }}
              />

              <Form.Item
                name="problem"
                label="问题描述（可选）"
              >
                <TextArea
                  rows={4}
                  placeholder="请详细描述遇到的问题，例如：&#10;- Pod 一直 CrashLoopBackOff&#10;- Deployment 部署失败&#10;- 节点 NotReady&#10;&#10;留空则 AI 自动分析资源状态"
                />
              </Form.Item>

              <Form.Item>
                <Button
                  type="primary"
                  htmlType="submit"
                  icon={<SearchOutlined />}
                  loading={loading}
                  size="large"
                  disabled={!canExecute}
                >
                  开始诊断
                </Button>
              </Form.Item>
            </>
          ) : (
            <>
              <Row gutter={16}>
                <Col span={8}>
                  <Form.Item
                    name="container"
                    label="容器名称（可选）"
                  >
                    <Input placeholder="留空使用第一个容器" />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item
                    name="lines"
                    label="日志行数"
                    initialValue={100}
                  >
                    <Select
                      options={[
                        { label: '50 行', value: 50 },
                        { label: '100 行', value: 100 },
                        { label: '200 行', value: 200 },
                        { label: '500 行', value: 500 },
                      ]}
                    />
                  </Form.Item>
                </Col>
                <Col span={8}>
                  <Form.Item label=" ">
                    <Text type="secondary">留空下方日志内容将自动从集群获取</Text>
                  </Form.Item>
                </Col>
              </Row>

              <Form.Item
                name="logs"
                label="日志内容（可选，留空自动获取）"
              >
                <TextArea
                  rows={6}
                  placeholder="粘贴日志内容，或留空自动从集群获取..."
                  style={{ fontFamily: 'monospace' }}
                />
              </Form.Item>

              {reviewLogs && (
                <Alert
                  type="warning"
                  showIcon
                  message="诊断目标已切换。请核对粘贴的日志，或清空内容以读取当前 Pod 的日志。"
                  action={<Button onClick={() => setReviewLogs(false)}>使用已粘贴的日志</Button>}
                  style={{ marginBottom: 16 }}
                />
              )}
              <Form.Item>
                <Button
                  type="primary"
                  htmlType="submit"
                  icon={<BugOutlined />}
                  loading={loading}
                  size="large"
                  disabled={!canExecute || reviewLogs}
                >
                  开始分析
                </Button>
              </Form.Item>
            </>
          )}
        </Form>
      </Card>

      {loading && (
        <Card style={{ marginTop: 24, textAlign: 'center' }}>
          <Spin size="large" />
          <div style={{ marginTop: 16 }}>
            <Text type="secondary">
              {mode === 'problem' ? 'AI 正在分析问题，请稍候...' : 'AI 正在分析日志，请稍候...'}
            </Text>
          </div>
        </Card>
      )}

      {mode === 'problem' && renderProblemResult()}
      {mode === 'logs' && renderLogResult()}
    </div>
  )
}

export default AIDiagnosis
