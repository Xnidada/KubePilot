import { useState, useEffect } from 'react'
import {
  Card, Table, Button, Typography, Select, Row, Col, Statistic, Progress,
  Modal, Form, InputNumber, message
} from 'antd'
import { ReloadOutlined, SettingOutlined, DollarOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { useAuthStore } from '../../stores/auth'
import { get, post } from '../../api/request'

const { Text } = Typography

interface NamespaceCost {
  namespace: string
  cpu_request: number
  memory_request: number
  pod_count: number
  cpu_cost: number
  memory_cost: number
  total_cost: number
}

interface CostConfig {
  cpu_per_unit: number
  mem_per_unit: number
  gpu_per_unit: number
  currency: string
}

interface CostAnalysis {
  namespaces: NamespaceCost[]
  total_cost: number
  currency: string
  config: CostConfig
}

const loadCosts = async (id: number) => (await get<{ data: CostAnalysis }>(`/clusters/${id}/cost/analysis`)).data

const ResourceCost: React.FC = () => {
  const scope = useMonitorScope('cost')
  const canEdit = useAuthStore(s => s.hasPermission('cost', 'edit'))
  const { data, refresh, loading, notice } = useMonitorQuery(scope.id, loadCosts, '无法读取成本分析')
  const [editing, setEditing] = useState<number>()
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm<CostConfig>()

  useEffect(() => { setEditing(undefined) }, [scope.id, canEdit])
  const handleSaveConfig = async (values: CostConfig) => {
    if (!canEdit || !editing || editing !== scope.id || saving) return
    setSaving(true)
    try {
      await post(`/clusters/${editing}/cost/config`, values)
      message.success('成本配置已保存')
      setEditing(undefined)
      refresh()
    } catch {
      message.error('保存失败')
    } finally {
      setSaving(false)
    }
  }

  const header = scope.header('💰 资源成本分析', (
    <>
      {canEdit && data?.config && (
        <Button icon={<SettingOutlined />} onClick={() => {
          form.setFieldsValue(data.config)
          setEditing(scope.id)
        }}>成本配置</Button>
      )}
      <Button icon={<ReloadOutlined />} onClick={refresh} loading={loading}>刷新</Button>
    </>
  ))
  if (!data) return <>{header}{notice}</>
  const costs = data.namespaces || []
  const { total_cost: totalCost, currency } = data

  const columns: ColumnsType<NamespaceCost> = [
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    {
      title: 'CPU 请求', dataIndex: 'cpu_request', key: 'cpu',
      render: (v) => `${v}m`
    },
    {
      title: '内存请求', dataIndex: 'memory_request', key: 'memory',
      render: (v) => `${(v / 1024).toFixed(1)}Gi`
    },
    { title: 'Pod 数', dataIndex: 'pod_count', key: 'pods' },
    {
      title: 'CPU 成本', dataIndex: 'cpu_cost', key: 'cpu_cost',
      render: (v) => <Text>{currency} {v.toFixed(2)}</Text>
    },
    {
      title: '内存成本', dataIndex: 'memory_cost', key: 'mem_cost',
      render: (v) => <Text>{currency} {v.toFixed(2)}</Text>
    },
    {
      title: '总成本', dataIndex: 'total_cost', key: 'total',
      render: (v) => <Text strong>{currency} {v.toFixed(2)}</Text>,
      sorter: (a, b) => a.total_cost - b.total_cost,
    },
    {
      title: '占比', key: 'ratio',
      render: (_, r) => (
        <Progress
          percent={totalCost > 0 ? Math.round((r.total_cost / totalCost) * 100) : 0}
          size="small"
          style={{ width: 100 }}
        />
      ),
    },
  ]

  return (
    <div>
      {header}

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={8}>
          <Card>
            <Statistic
              title="总成本（月估算）"
              value={totalCost}
              prefix={currency === 'USD' ? '$' : '¥'}
              precision={2}
              valueStyle={{ color: '#1890ff' }}
            />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic
              title="命名空间数"
              value={costs.length}
              prefix={<DollarOutlined />}
            />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic
              title="平均成本"
              value={costs.length > 0 ? totalCost / costs.length : 0}
              prefix={currency === 'USD' ? '$' : '¥'}
              precision={2}
            />
          </Card>
        </Col>
      </Row>

      <Card>
        <Table columns={columns} dataSource={costs} rowKey="namespace" />
      </Card>

      {/* 成本配置弹窗 */}
      {canEdit && <Modal
        title={`成本配置 · ${scope.cluster?.display_name || scope.cluster?.name}`}
        open={!!editing && editing === scope.id}
        confirmLoading={saving}
        onCancel={() => { if (!saving) setEditing(undefined) }}
        onOk={() => form.submit()}
        width={500}
      >
        <Form form={form} layout="vertical" onFinish={handleSaveConfig}>
          <Form.Item
            name="cpu_per_unit"
            label="CPU 单价（每核每小时）"
            rules={[{ required: true }]}
          >
            <InputNumber
              min={0}
              step={0.001}
              style={{ width: '100%' }}
              addonBefore="$"
              addonAfter="/核/小时"
            />
          </Form.Item>
          <Form.Item
            name="mem_per_unit"
            label="内存单价（每 GB 每小时）"
            rules={[{ required: true }]}
          >
            <InputNumber
              min={0}
              step={0.001}
              style={{ width: '100%' }}
              addonBefore="$"
              addonAfter="/GB/小时"
            />
          </Form.Item>
          <Form.Item
            name="gpu_per_unit"
            label="GPU 单价（每卡每小时）"
            rules={[{ required: true }]}
          >
            <InputNumber
              min={0}
              step={0.1}
              style={{ width: '100%' }}
              addonBefore="$"
              addonAfter="/卡/小时"
            />
          </Form.Item>
          <Form.Item
            name="currency"
            label="货币单位"
          >
            <Select
              options={[
                { label: 'USD ($)', value: 'USD' },
                { label: 'CNY (¥)', value: 'CNY' },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>}
    </div>
  )
}

export default ResourceCost
