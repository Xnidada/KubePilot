import { useRef, useEffect, useState, useCallback } from 'react'
import { Card, Table, Tag, Button, Space, Typography, Select, Input, Tooltip, Modal, Form, message } from 'antd'
import {
  PlusOutlined,
  SyncOutlined,
  EditOutlined,
  DeleteOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getServices, createService, deleteService, getServiceDetail, Service } from '../../api/workload'
import { deploymentLabelRule, parseDeploymentLabels } from '../../components/deploymentLabels'
import { useWorkloadScope } from '../../hooks/useWorkloadScope'
import { useAuthStore } from '../../stores/auth'
import { clusterName } from '../apps/scope'
import EditServiceModal from '../../components/EditServiceModal'
import StatusTag from '../../components/StatusTag'
import { usePolling, hasTerminatingResource } from '../../hooks/usePolling'

const { Title } = Typography
const servicePortRule = {
  async validator(_: unknown, value: string) {
    if (value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535))
      throw new Error('端口必须为 1 到 65535 之间的整数')
  },
}

const WorkloadServices: React.FC = () => {
  const canCreate = useAuthStore(s => s.hasPermission('services', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('services', 'edit'))
  const canDelete = useAuthStore(s => s.hasPermission('services', 'delete'))
  const [services, setServices] = useState<Service[]>([])
  const [loading, setLoading] = useState(false)
  const { clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace, label } = useWorkloadScope()
  const sequence = useRef(0)
  const editSequence = useRef(0)

  const [searchText, setSearchText] = useState('')
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [editModalVisible, setEditModalVisible] = useState(false)
  const [selectedService, setSelectedService] = useState<Service | null>(null)
  const [editInitialValues, setEditInitialValues] = useState<any>(null)
  const [createForm] = Form.useForm()

  useEffect(() => {
    sequence.current++
    editSequence.current++
    setServices([])
    setEditModalVisible(false)
    setCreateModalVisible(false)
    setSelectedService(null)
    setEditInitialValues(null)

    if (selectedCluster) void fetchServices()
  }, [selectedCluster, selectedNamespace])

  const fetchServices = useCallback(async () => {
    if (!selectedCluster) return
    const request = ++sequence.current
    setLoading(true)
    try {
      const res = await getServices(selectedCluster, selectedNamespace || undefined)
      if (sequence.current === request) setServices(res.data || [])
    } catch (error) {
      console.error('Failed to fetch services:', error)
    } finally {
      if (sequence.current === request) setLoading(false)
    }
  }, [selectedCluster, selectedNamespace])

  // 自动轮询：当有 Terminating 状态的资源时自动刷新
  usePolling(fetchServices, hasTerminatingResource(services), { interval: 3000 })

  const handleDelete = (record: Service) => {
    Modal.confirm({
      title: '确认删除',
      content: `${label} / ${record.namespace} / ${record.name}。删除后依赖此入口的客户端可能无法访问，应用实例不会停止。`,
      onOk: async () => {
        try {
          await deleteService(selectedCluster, record.namespace, record.name)
          message.success('删除成功')
          fetchServices()
        } catch (error) {
          console.error('Delete failed:', error)
        }
      },
    })
  }

  const handleCreate = async (values: any) => {
    if (!selectedCluster || !namespaces.includes(values.namespace)) {
      message.warning('请重新选择可用的集群和命名空间')
      return
    }
    try {
      const selector = parseDeploymentLabels(values.selector)
      if (!selector) return

      await createService(selectedCluster, {
        namespace: values.namespace,
        name: values.name,
        type: values.type || 'ClusterIP',
        selector,
        ports: [{
          port: Number(values.port),
          targetPort: Number(values.targetPort),
          protocol: values.protocol || 'TCP',
        }],
      })
      message.success('创建成功')
      setCreateModalVisible(false)
      createForm.resetFields()
      fetchServices()
    } catch (error) {
      console.error('Create failed:', error)
    }
  }

  const handleEdit = async (record: Service) => {
    const id = ++editSequence.current
    try {
      const { data } = await getServiceDetail(selectedCluster, record.namespace, record.name)
      if (id !== editSequence.current) return
      setSelectedService(record)
      setEditInitialValues(data)
      setEditModalVisible(true)
    } catch (error) {
      console.error('Failed to fetch service details:', error)
    }
  }

  const columns: ColumnsType<Service> = [
    {
      title: '名称',
      dataIndex: 'name',
      key: 'name',
      filteredValue: searchText ? [searchText] : null,
      onFilter: (value, record) => record.name.includes(value as string),
    },
    {
      title: '命名空间',
      dataIndex: 'namespace',
      key: 'namespace',
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (status) => <StatusTag status={status || 'Active'} />,
    },
    {
      title: '类型',
      dataIndex: 'type',
      key: 'type',
      render: (type) => <Tag>{type}</Tag>,
    },
    {
      title: 'Cluster IP',
      dataIndex: 'cluster_ip',
      key: 'cluster_ip',
    },
    {
      title: '端口',
      dataIndex: 'ports',
      key: 'ports',
    },
    {
      title: '年龄',
      dataIndex: 'age',
      key: 'age',
    },
    {
      title: '操作',
      key: 'action',
      width: 150,
      render: (_, record) => (
        <Space size="small">
          {canEdit && <Tooltip title="编辑">
            <Button type="link" icon={<EditOutlined />} onClick={() => handleEdit(record)} />
          </Tooltip>}
          {canDelete && <Tooltip title="删除">
            <Button type="link" danger icon={<DeleteOutlined />} onClick={() => handleDelete(record)} />
          </Tooltip>}
        </Space>
      ),
    },
  ]

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4}>Service</Title>
        <Space>
          <Select
            value={selectedCluster || undefined}
            onChange={setSelectedCluster}
            style={{ width: 200 }}
            placeholder="选择集群"
            options={clusters.map(c => ({ label: clusterName(c), value: c.id }))}
          />
          <Select
            value={selectedNamespace || undefined}
            onChange={setSelectedNamespace}
            style={{ width: 150 }}
            placeholder="所有命名空间"
            allowClear
            options={namespaces.map(ns => ({ label: ns, value: ns }))}
          />
          <Input
            placeholder="搜索..."
            prefix={<SearchOutlined />}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            style={{ width: 200 }}
          />
          <Button icon={<SyncOutlined />} onClick={fetchServices}>
            刷新
          </Button>
          {canCreate && <Button type="primary" disabled={!namespaces.length} icon={<PlusOutlined />} onClick={() => {
            createForm.resetFields()
            createForm.setFieldValue('namespace', selectedNamespace || (namespaces.length === 1 ? namespaces[0] : undefined))
            setCreateModalVisible(true)
          }}>
            创建
          </Button>}
        </Space>
      </div>

      <Card>
        <Table
          columns={canEdit || canDelete ? columns : columns.filter(column => column.key !== 'action')}
          dataSource={services}
          rowKey={record => record.namespace + '/' + record.name}
          loading={loading}
        />
      </Card>

      <Modal
        title="创建 Service"
        open={canCreate && createModalVisible}
        onCancel={() => {
          setCreateModalVisible(false)
          createForm.resetFields()
        }}
        onOk={() => createForm.submit()}
        width={600}
      >
        <Form form={createForm} layout="vertical" onFinish={handleCreate}>
          <Form.Item
            name="namespace"
            label="命名空间"
            rules={[{ required: true, message: '请选择命名空间' }]}
          >
            <Select
              placeholder="选择命名空间"
              options={namespaces.map(ns => ({ label: ns, value: ns }))}
            />
          </Form.Item>
          <Form.Item
            name="name"
            label="名称"
            rules={[{ required: true, message: '请输入名称' }]}
          >
            <Input placeholder="请输入 Service 名称" />
          </Form.Item>
          <Form.Item name="type" label="类型" initialValue="ClusterIP">
            <Select
              options={[
                { label: 'ClusterIP', value: 'ClusterIP' },
                { label: 'NodePort', value: 'NodePort' },
                { label: 'LoadBalancer', value: 'LoadBalancer' },
              ]}
            />
          </Form.Item>
          <Form.Item
            name="selector"
            label="选择器"
            rules={[{ required: true, whitespace: true, message: '请输入选择器' }, deploymentLabelRule]}
          >
            <Input placeholder="例如: app=nginx" />
          </Form.Item>
          <Form.Item
            name="port"
            label="服务端口"
            rules={[{ required: true, message: '请输入服务端口' }, servicePortRule]}
          >
            <Input type="number" placeholder="例如: 80" />
          </Form.Item>
          <Form.Item
            name="targetPort"
            label="目标端口"
            rules={[{ required: true, message: '请输入目标端口' }, servicePortRule]}
          >
            <Input type="number" placeholder="例如: 80" />
          </Form.Item>
          <Form.Item name="protocol" label="协议" initialValue="TCP">
            <Select
              options={[
                { label: 'TCP', value: 'TCP' },
                { label: 'UDP', value: 'UDP' },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>

      {canEdit && selectedService && (
        <EditServiceModal
          visible={editModalVisible}
          onClose={() => {
            setEditModalVisible(false)
            setSelectedService(null)
            setEditInitialValues(null)
          }}
          onSuccess={fetchServices}
          clusterId={selectedCluster}
          namespace={selectedService.namespace}
          name={selectedService.name}
          initialValues={editInitialValues}
        />
      )}
    </div>
  )
}

export default WorkloadServices
