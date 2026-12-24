import { useLayoutEffect, useState } from 'react'
import {
  Alert, Card, Table, Tag, Button, Space, Typography, Select, Input, message, Popconfirm,
  Modal, Form, InputNumber, Divider, Row, Col, Tooltip
} from 'antd'
import {
  SyncOutlined, DeleteOutlined, SearchOutlined, PlusOutlined, EyeOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useAuthStore } from '../../stores/auth'
import { useScopedWorkloadList } from './useScopedWorkloadList'
import { setPayload, type SetFields } from './workloadForms'
import StatusTag from '../../components/StatusTag'
import { get, post, del } from '../../api/request'

const { Title } = Typography

interface StatefulSet {
  name: string
  namespace: string
  status: string
  ready: string
  replicas: number
  age: string
  images: string[]
}

const loadStatefulSets = (id: number, ns?: string) =>
  get<{ data: StatefulSet[] }>(`/clusters/${id}/workloads/statefulsets`, { params: { ns } })

const StatefulSetManagement: React.FC = () => {
  const {
    rows, loading, tableLocale, refresh, scopeKey, isCurrent, canView, canSelectNamespace, acceptsNamespace,
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace, label,
  } = useScopedWorkloadList('statefulsets', loadStatefulSets)
  const canCreate = useAuthStore(s => s.hasPermission('statefulsets', 'create'))
  const canDelete = useAuthStore(s => s.hasPermission('statefulsets', 'delete'))
  const [searchText, setSearchText] = useState('')
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [selectedSTS, setSelectedSTS] = useState<StatefulSet | null>(null)
  const [form] = Form.useForm<SetFields>()

  useLayoutEffect(() => {
    setCreateModalVisible(false)
    setSaving(false)
    setSelectedSTS(null)
  }, [scopeKey])

  const handleCreate = async (values: SetFields) => {
    if (!canCreate || saving || !acceptsNamespace(values.namespace)) return
    setSaving(true)
    try {
      const data = setPayload('statefulsets', values)
      await post(`/clusters/${selectedCluster}/workloads/statefulsets`, data, { params: { ns: data.namespace } })
      if (!isCurrent()) return
      message.success('StatefulSet 创建成功')
      setCreateModalVisible(false)
      form.resetFields()
      await refresh()
    } catch {
      // Leave the form open for correction after a failed request.
    } finally {
      if (isCurrent()) setSaving(false)
    }
  }

  const handleDelete = async (record: StatefulSet) => {
    if (!canDelete || !isCurrent()) return
    await del(`/clusters/${selectedCluster}/workloads/statefulsets/${record.namespace}/${record.name}`)
    if (!isCurrent()) return
    message.success('删除成功')
    await refresh()
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看 StatefulSet 的权限。" />

  const columns: ColumnsType<StatefulSet> = [
    { title: '名称', dataIndex: 'name', key: 'name', filteredValue: searchText ? [searchText] : null, onFilter: (v, r) => r.name.includes(v as string) },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    { title: '状态', dataIndex: 'status', key: 'status', render: (s) => <StatusTag status={s} /> },
    { title: '就绪', dataIndex: 'ready', key: 'ready' },
    { title: '副本数', dataIndex: 'replicas', key: 'replicas' },
    { title: '镜像', dataIndex: 'images', key: 'images', render: (imgs: string[]) => imgs?.map(i => <Tag key={i}>{i}</Tag>) },
    { title: '年龄', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action', width: 150,
      render: (_, record) => (
        <Space size="small">
          <Tooltip title="查看详情">
            <Button type="link" icon={<EyeOutlined />} onClick={() => setSelectedSTS(record)} />
          </Tooltip>
          {canDelete && <Popconfirm title="确定删除 StatefulSet？" description={`${label} / ${record.namespace} / ${record.name}`} onConfirm={() => handleDelete(record)}>
            <Button type="link" danger icon={<DeleteOutlined />} />
          </Popconfirm>}
        </Space>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>StatefulSet</Title>
        <Space wrap>
          <Select value={selectedCluster || undefined} onChange={setSelectedCluster} style={{ width: 200 }}
            placeholder="选择集群" options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))} />
          <Select value={selectedNamespace || undefined} onChange={setSelectedNamespace} style={{ width: 150 }}
            placeholder="所有命名空间" allowClear options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          <Input placeholder="搜索..." prefix={<SearchOutlined />} value={searchText} onChange={(e) => setSearchText(e.target.value)} style={{ width: 200 }} />
          <Button disabled={!selectedCluster || !canView} icon={<SyncOutlined />} onClick={refresh}>刷新</Button>
          {canCreate && <Button type="primary" disabled={!canSelectNamespace} icon={<PlusOutlined />}
            onClick={() => setCreateModalVisible(true)}>创建</Button>}
        </Space>
      </div>

      <Card>
        <Table scroll={{ x: 'max-content' }} columns={columns} dataSource={rows} rowKey={(r) => `${r.namespace}/${r.name}`} loading={loading} locale={tableLocale} />
      </Card>

      {/* 创建 Modal */}
      <Modal title="创建 StatefulSet" open={createModalVisible && canCreate} confirmLoading={saving} onCancel={() => { setCreateModalVisible(false); form.resetFields() }} onOk={() => form.submit()} width={700}>
        <Form key={scopeKey} form={form} clearOnDestroy layout="vertical" initialValues={{ namespace: selectedNamespace || undefined }} onFinish={handleCreate}>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="namespace" label="命名空间" rules={[{ required: true }]}>
                <Select disabled={!!selectedNamespace} options={namespaces.map(ns => ({ label: ns, value: ns }))} />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="name" label="名称" rules={[{ required: true }]}>
                <Input placeholder="例如: mysql" />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={16}>
            <Col span={12}>
              <Form.Item name="image" label="镜像" rules={[{ required: true }]}>
                <Input placeholder="例如: mysql:8.0" />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="replicas" label="副本数" initialValue={1}>
                <InputNumber min={1} max={100} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item name="port" label="端口" initialValue={3306}>
                <InputNumber min={1} max={65535} style={{ width: '100%' }} />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="serviceName" label="关联 Service 名称">
            <Input placeholder="留空则使用名称" />
          </Form.Item>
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
        </Form>
      </Modal>

      {/* 详情 Modal */}
      <Modal title={`StatefulSet: ${selectedSTS?.name}`} open={!!selectedSTS && canView} onCancel={() => setSelectedSTS(null)} footer={null} width={600}>
        {selectedSTS && (
          <div>
            <p><strong>命名空间:</strong> {selectedSTS.namespace}</p>
            <p><strong>状态:</strong> <StatusTag status={selectedSTS.status} /></p>
            <p><strong>就绪:</strong> {selectedSTS.ready}</p>
            <p><strong>副本数:</strong> {selectedSTS.replicas}</p>
            <p><strong>镜像:</strong> {selectedSTS.images?.join(', ')}</p>
          </div>
        )}
      </Modal>
    </div>
  )
}

export default StatefulSetManagement
