import { useLayoutEffect, useRef, useState } from 'react'
import {
  Alert, Card, Table, Tag, Button, Space, Typography, Select, Input, message, Popconfirm,
  Modal, Descriptions, Form, InputNumber, Tooltip
} from 'antd'
import {
  SyncOutlined, DeleteOutlined, SearchOutlined, EyeOutlined, ColumnHeightOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useAuthStore } from '../../stores/auth'
import { useScopedWorkloadList } from './useScopedWorkloadList'
import StatusTag from '../../components/StatusTag'
import { get, post, del } from '../../api/request'
import { usePolling, hasTerminatingResource } from '../../hooks/usePolling'

const { Title } = Typography

interface ReplicaSet {
  name: string
  namespace: string
  status: string
  ready: string
  replicas: number
  age: string
  images: string[]
  owner: string
}

interface ReplicaSetDetail {
  name: string
  namespace: string
  labels: Record<string, string>
  selector: Record<string, string>
  replicas: number
  ready: number
  available: number
  pods: { name: string; status: string; ip: string; node: string }[]
  created_at: string
}

const loadReplicaSets = (id: number, ns?: string) =>
  get<{ data: ReplicaSet[] }>(`/clusters/${id}/workloads/replicasets`, { params: { ns } })

const ReplicaSetManagement: React.FC = () => {
  const {
    rows, loading, tableLocale, refresh, scopeKey, isCurrent, canView, label,
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace,
  } = useScopedWorkloadList('replicasets', loadReplicaSets)
  const canScale = useAuthStore(s => s.hasPermission('replicasets', 'execute'))
  const canDelete = useAuthStore(s => s.hasPermission('replicasets', 'delete'))
  const [searchText, setSearchText] = useState('')
  const [detailVisible, setDetailVisible] = useState(false)
  const [scaleVisible, setScaleVisible] = useState(false)
  const [selectedRS, setSelectedRS] = useState<ReplicaSetDetail | null>(null)
  const [form] = Form.useForm()
  const detailRequest = useRef(0)

  useLayoutEffect(() => {
    detailRequest.current++
    setDetailVisible(false)
    setScaleVisible(false)
    setSelectedRS(null)
  }, [scopeKey])

  usePolling(refresh, hasTerminatingResource(rows), { interval: 3000 })

  const handleViewDetail = async (record: ReplicaSet) => {
    if (!canView || !isCurrent()) return
    const request = ++detailRequest.current
    try {
      const res = await get<{ code: number; data: ReplicaSetDetail }>(
        `/clusters/${selectedCluster}/workloads/replicasets/${record.namespace}/${record.name}`
      )
      if (!isCurrent() || request !== detailRequest.current) return
      setSelectedRS(res.data)
      setDetailVisible(true)
    } catch (e) {
      message.error('获取详情失败')
    }
  }

  const handleScale = (record: ReplicaSet) => {
    if (!canScale || !isCurrent()) return
    detailRequest.current++
    setSelectedRS({
      name: record.name,
      namespace: record.namespace,
      replicas: record.replicas,
    } as ReplicaSetDetail)
    form.setFieldsValue({ replicas: record.replicas })
    setScaleVisible(true)
  }

  const handleScaleSubmit = async (values: any) => {
    if (!canScale || !selectedRS || !isCurrent()) return
    try {
      await post(`/clusters/${selectedCluster}/workloads/replicasets/${selectedRS.namespace}/${selectedRS.name}/scale`, {
        replicas: values.replicas,
      })
      if (!isCurrent()) return
      message.success('伸缩成功')
      setScaleVisible(false)
      form.resetFields()
      await refresh()
    } catch (e) {
      message.error('伸缩失败')
    }
  }

  const handleDelete = async (record: ReplicaSet) => {
    if (!canDelete || !isCurrent()) return
    try {
      await del(`/clusters/${selectedCluster}/workloads/replicasets/${record.namespace}/${record.name}`)
      if (!isCurrent()) return
      message.success('删除成功')
      await refresh()
    } catch (e) { console.error(e) }
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看 ReplicaSet 的权限。" />

  const columns: ColumnsType<ReplicaSet> = [
    { title: '名称', dataIndex: 'name', key: 'name', filteredValue: searchText ? [searchText] : null, onFilter: (v, r) => r.name.includes(v as string) },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    { title: '状态', dataIndex: 'status', key: 'status', render: (s) => <StatusTag status={s} /> },
    { title: '就绪', dataIndex: 'ready', key: 'ready' },
    { title: '副本数', dataIndex: 'replicas', key: 'replicas' },
    { title: '镜像', dataIndex: 'images', key: 'images', render: (imgs: string[]) => imgs?.map(i => <Tag key={i}>{i}</Tag>) },
    { title: 'Owner', dataIndex: 'owner', key: 'owner', render: (v) => v || '-' },
    { title: '年龄', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action', width: 200,
      render: (_, record) => (
        <Space size="small">
          <Tooltip title="查看详情">
            <Button type="link" icon={<EyeOutlined />} onClick={() => handleViewDetail(record)} />
          </Tooltip>
          {canScale && <Tooltip title="伸缩">
            <Button type="link" icon={<ColumnHeightOutlined />} onClick={() => handleScale(record)} />
          </Tooltip>}
          {canDelete && <Popconfirm title="确定删除 ReplicaSet？" description={`${label} / ${record.namespace} / ${record.name}`} onConfirm={() => handleDelete(record)}>
            <Tooltip title="删除">
              <Button type="link" danger icon={<DeleteOutlined />} />
            </Tooltip>
          </Popconfirm>}
        </Space>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>ReplicaSet</Title>
        <Space wrap>
          <Select value={selectedCluster || undefined} onChange={setSelectedCluster} style={{ width: 200 }}
            placeholder="选择集群" options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))} />
          <Select value={selectedNamespace || undefined} onChange={setSelectedNamespace} style={{ width: 150 }}
            placeholder="所有命名空间" allowClear options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          <Input placeholder="搜索..." prefix={<SearchOutlined />} value={searchText} onChange={(e) => setSearchText(e.target.value)} style={{ width: 200 }} />
          <Button disabled={!selectedCluster || !canView} icon={<SyncOutlined />} onClick={refresh}>刷新</Button>
        </Space>
      </div>

      <Card>
        <Typography.Paragraph type="secondary">ReplicaSet 通常由 Deployment 管理，本页不支持独立创建。</Typography.Paragraph>
        <Table scroll={{ x: 'max-content' }} columns={columns} dataSource={rows} rowKey={(r) => `${r.namespace}/${r.name}`} loading={loading} locale={tableLocale} />
      </Card>

      {/* Detail Modal */}
      <Modal
        title={`ReplicaSet: ${selectedRS?.name}`}
        open={canView && detailVisible}
        onCancel={() => { setDetailVisible(false); setSelectedRS(null) }}
        footer={null}
        width={800}
      >
        {selectedRS && (
          <>
            <Descriptions bordered column={2} size="small">
              <Descriptions.Item label="名称">{selectedRS.name}</Descriptions.Item>
              <Descriptions.Item label="命名空间">{selectedRS.namespace}</Descriptions.Item>
              <Descriptions.Item label="副本数">{selectedRS.replicas}</Descriptions.Item>
              <Descriptions.Item label="就绪">{selectedRS.ready}</Descriptions.Item>
              <Descriptions.Item label="可用">{selectedRS.available}</Descriptions.Item>
              <Descriptions.Item label="创建时间">{selectedRS.created_at}</Descriptions.Item>
              <Descriptions.Item label="标签" span={2}>
                <Space size={[0, 4]} wrap>
                  {Object.entries(selectedRS.labels || {}).map(([k, v]) => (
                    <Tag key={k}>{k}={v}</Tag>
                  ))}
                </Space>
              </Descriptions.Item>
              <Descriptions.Item label="选择器" span={2}>
                <Space size={[0, 4]} wrap>
                  {Object.entries(selectedRS.selector || {}).map(([k, v]) => (
                    <Tag key={k} color="blue">{k}={v}</Tag>
                  ))}
                </Space>
              </Descriptions.Item>
            </Descriptions>

            <Title level={5} style={{ marginTop: 16, marginBottom: 8 }}>关联 Pod</Title>
            <Table
              size="small"
              pagination={false}
              dataSource={selectedRS.pods || []}
              rowKey="name"
              columns={[
                { title: '名称', dataIndex: 'name', key: 'name' },
                { title: '状态', dataIndex: 'status', key: 'status', render: (s) => <StatusTag status={s} /> },
                { title: 'IP', dataIndex: 'ip', key: 'ip' },
                { title: '节点', dataIndex: 'node', key: 'node' },
              ]}
            />
          </>
        )}
      </Modal>

      {/* Scale Modal */}
      <Modal
        title={`伸缩 ReplicaSet: ${selectedRS?.name}`}
        open={canScale && scaleVisible}
        onCancel={() => { setScaleVisible(false); form.resetFields() }}
        onOk={() => form.submit()}
      >
        <Form form={form} layout="vertical" onFinish={handleScaleSubmit}>
          <Form.Item name="replicas" label="副本数" rules={[{ required: true }]}>
            <InputNumber min={0} max={100} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default ReplicaSetManagement
