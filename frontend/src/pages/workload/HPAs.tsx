import { useLayoutEffect, useState } from 'react'
import {
  Alert, Card, Table, Tag, Button, Space, Typography, Select, message, Popconfirm,
  Modal, Form, Input, InputNumber
} from 'antd'
import {
  SyncOutlined, DeleteOutlined, PlusOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useAuthStore } from '../../stores/auth'
import { useScopedWorkloadList } from './useScopedWorkloadList'
import { getHPAs, createHPA, deleteHPA, HPA } from '../../api/workload'

const { Title, Text } = Typography

const HPAManagement: React.FC = () => {
  const {
    rows, loading, tableLocale, refresh, scopeKey, isCurrent, canView, canSelectNamespace, acceptsNamespace,
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace, label,
  } = useScopedWorkloadList('hpas', getHPAs)
  const canCreate = useAuthStore(s => s.hasPermission('hpas', 'create'))
  const canDelete = useAuthStore(s => s.hasPermission('hpas', 'delete'))
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form] = Form.useForm()

  useLayoutEffect(() => {
    setCreateModalVisible(false)
    setSaving(false)
  }, [scopeKey])

  const handleCreate = async (values: Parameters<typeof createHPA>[1]) => {
    if (!canCreate || saving || !acceptsNamespace(values.namespace)) return
    if ((values.min_replicas ?? 1) > values.max_replicas) {
      message.warning('最大副本数不能小于最小副本数')
      return
    }
    setSaving(true)
    try {
      await createHPA(selectedCluster, values)
      if (!isCurrent()) return
      message.success('HPA 创建成功')
      setCreateModalVisible(false)
      form.resetFields()
      await refresh()
    } catch {
      // The request interceptor displays the server's error.
    } finally {
      if (isCurrent()) setSaving(false)
    }
  }

  const handleDelete = async (record: HPA) => {
    if (!canDelete || !isCurrent()) return
    await deleteHPA(selectedCluster, record.namespace, record.name)
    if (!isCurrent()) return
    message.success('HPA 删除成功')
    await refresh()
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看 HPA 的权限。" />

  const columns: ColumnsType<HPA> = [
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    { title: '目标', dataIndex: 'scale_target_ref', key: 'target' },
    {
      title: '副本范围', key: 'replicas',
      render: (_, r) => <Text>{r.min_replicas || 1} ~ {r.max_replicas}</Text>
    },
    {
      title: 'CPU', key: 'cpu',
      render: (_, r) => (
        <Space>
          <Text type="secondary">当前: {r.current_cpu || '-'}</Text>
          <Text>目标: {r.target_cpu || '-'}</Text>
        </Space>
      )
    },
    {
      title: '内存', key: 'memory',
      render: (_, r) => (
        <Space>
          <Text type="secondary">当前: {r.current_memory || '-'}</Text>
          <Text>目标: {r.target_memory || '-'}</Text>
        </Space>
      )
    },
    {
      title: '当前/期望', key: 'status',
      render: (_, r) => (
        <Tag color={r.current_replicas === r.desired_replicas ? 'success' : 'processing'}>
          {r.current_replicas}/{r.desired_replicas}
        </Tag>
      )
    },
    { title: '年龄', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action', width: 80,
      render: (_, record) => (
        <Popconfirm title="确定删除此 HPA？" description={`${label} / ${record.namespace} / ${record.name}`} onConfirm={() => handleDelete(record)}>
          <Button type="link" danger icon={<DeleteOutlined />} />
        </Popconfirm>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>HPA 自动伸缩</Title>
        <Space wrap>
          <Select value={selectedCluster || undefined} onChange={setSelectedCluster} style={{ width: 200 }}
            placeholder="选择集群" options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))} />
          <Select value={selectedNamespace || undefined} onChange={setSelectedNamespace} style={{ width: 150 }}
            placeholder="所有命名空间" allowClear options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          <Button disabled={!selectedCluster || !canView} icon={<SyncOutlined />} onClick={refresh}>刷新</Button>
          {canCreate && <Button type="primary" disabled={!canSelectNamespace} icon={<PlusOutlined />} onClick={() => setCreateModalVisible(true)}>
            创建 HPA
          </Button>}
        </Space>
      </div>

      <Card>
        <Table scroll={{ x: 'max-content' }} columns={canDelete ? columns : columns.filter(c => c.key !== 'action')} dataSource={rows} rowKey={(r) => `${r.namespace}/${r.name}`} loading={loading} locale={tableLocale} />
      </Card>

      <Modal title="创建 HPA" open={canCreate && createModalVisible} confirmLoading={saving}
        onCancel={() => { setCreateModalVisible(false); form.resetFields() }}
        onOk={() => form.submit()} width={600}>
        <Form key={scopeKey} form={form} clearOnDestroy layout="vertical" initialValues={{ namespace: selectedNamespace || undefined }} onFinish={handleCreate}>
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input placeholder="HPA 名称" />
          </Form.Item>
          <Form.Item name="namespace" label="命名空间" rules={[{ required: true }]}>
            <Select disabled={!!selectedNamespace} options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          </Form.Item>
          <Form.Item name="target_kind" label="目标类型" initialValue="Deployment" rules={[{ required: true }]}>
            <Select options={[
              { label: 'Deployment', value: 'Deployment' },
              { label: 'StatefulSet', value: 'StatefulSet' },
            ]} />
          </Form.Item>
          <Form.Item name="target_name" label="目标名称" rules={[{ required: true }]}>
            <Input placeholder="Deployment/StatefulSet 名称" />
          </Form.Item>
          <Space>
            <Form.Item name="min_replicas" label="最小副本" initialValue={1}>
              <InputNumber min={1} style={{ width: 100 }} />
            </Form.Item>
            <Form.Item name="max_replicas" label="最大副本" rules={[{ required: true }]}>
              <InputNumber min={1} style={{ width: 100 }} />
            </Form.Item>
            <Form.Item name="cpu_utilization" label="CPU 目标(%)">
              <InputNumber min={1} max={100} style={{ width: 100 }} />
            </Form.Item>
            <Form.Item name="mem_utilization" label="内存目标(%)">
              <InputNumber min={1} max={100} style={{ width: 100 }} />
            </Form.Item>
          </Space>
        </Form>
      </Modal>
    </div>
  )
}

export default HPAManagement
