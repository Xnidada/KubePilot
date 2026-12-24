import { useRef, useEffect, useState, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { Card, Table, Tag, Button, Space, Typography, Select, Input, InputNumber, Tooltip, Modal, Form, message } from 'antd'
import {
  PlusOutlined,
  SyncOutlined,
  EditOutlined,
  DeleteOutlined,
  ColumnHeightOutlined,
  HistoryOutlined,
  SearchOutlined,
  CodeOutlined,
  ReloadOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getDeployments, createDeployment, scaleDeployment, deleteDeployment, Deployment, batchOperation } from '../../api/workload'
import { useWorkloadScope } from '../../hooks/useWorkloadScope'
import { useAuthStore } from '../../stores/auth'
import { clusterName, appPath } from '../apps/scope'
import EditDeploymentModal from '../../components/EditDeploymentModal'
import DeploymentHistoryModal from '../../components/DeploymentHistoryModal'
import YAMLEditor from '../../components/YAMLEditor'
import StatusTag from '../../components/StatusTag'
import { usePolling, hasTerminatingResource } from '../../hooks/usePolling'
import { useBatchSelection, workloadRowKey } from './useBatchSelection'

const { Title, Text } = Typography

const WorkloadDeployments: React.FC = () => {
  const navigate = useNavigate()
  const canView = useAuthStore(s => s.hasPermission('deployments', 'view'))
  const canCreate = useAuthStore(s => s.hasPermission('deployments', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('deployments', 'edit'))
  const canScale = useAuthStore(s => s.hasPermission('deployments', 'execute'))
  const canDelete = useAuthStore(s => s.hasPermission('deployments', 'delete'))
  const canBatch = useAuthStore(s => s.hasPermission('operations', 'execute'))
  const [deployments, setDeployments] = useState<Deployment[]>([])
  const [loading, setLoading] = useState(false)
  const { clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace, query, label } = useWorkloadScope()
  const sequence = useRef(0)

  const {
    searchText, setSearchText, dataSource, pagination,
    selectedRows, selectedRowKeys, setSelectedRowKeys, isSelectionCurrent,
  } = useBatchSelection(deployments, selectedCluster, selectedNamespace, loading || !canBatch)
  const [scaleModalVisible, setScaleModalVisible] = useState(false)
  const [editModalVisible, setEditModalVisible] = useState(false)
  const [historyModalVisible, setHistoryModalVisible] = useState(false)
  const [yamlModalVisible, setYamlModalVisible] = useState(false)
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [selectedDeployment, setSelectedDeployment] = useState<Deployment | null>(null)
  const [form] = Form.useForm()
  const [createForm] = Form.useForm()

  useEffect(() => {
    sequence.current++
    setDeployments([])
    setSelectedDeployment(null);setScaleModalVisible(false);setHistoryModalVisible(false);setEditModalVisible(false);setYamlModalVisible(false)
    if (selectedCluster) void fetchDeployments()
  }, [selectedCluster, selectedNamespace])

  const fetchDeployments = useCallback(async () => {
    if (!selectedCluster) return
    const request = ++sequence.current
    setLoading(true)
    try {
      const res = await getDeployments(selectedCluster, selectedNamespace || undefined)
      if (sequence.current === request) setDeployments(res.data || [])
    } catch (error) {
      if (sequence.current === request) setSelectedRowKeys([])
      console.error('Failed to fetch deployments:', error)
    } finally {
      if (sequence.current === request) setLoading(false)
    }
  }, [selectedCluster, selectedNamespace])

  // 自动轮询：当有 Terminating 状态的资源时自动刷新
  usePolling(fetchDeployments, hasTerminatingResource(deployments) || deployments.some(d=>d.status==='Updating'), { interval: 3000 })

  const handleScale = (record: Deployment) => {
    setSelectedDeployment(record)
    setScaleModalVisible(true)
    form.setFieldsValue({ replicas: record.desired })
  }

  const commitScale = async (values: {replicas:number}) => {
    if (!selectedDeployment) return
    try {
      await scaleDeployment(selectedCluster, selectedDeployment.namespace, selectedDeployment.name, values.replicas, selectedDeployment.generation, values.replicas===0, selectedDeployment.uid)
      message.success(`伸缩 ${selectedDeployment.name} 到 ${values.replicas} 个副本`)
      setScaleModalVisible(false)
      form.resetFields()
      fetchDeployments()
    } catch (error) {
      console.error('Scale failed:', error)
    }
  }

  const handleScaleSubmit = (values:{replicas:number})=>{
    if (!selectedDeployment) return
    if(values.replicas===0){
      Modal.confirm({title:'确认暂停应用？',okText:'停止服务',okType:'danger',cancelText:'取消',
        content:label+' / '+selectedDeployment.namespace+' / '+selectedDeployment.name+'。目标实例数将变为 0，服务会中断。',onOk:()=>commitScale(values)})
    } else void commitScale(values)
  }

  const handleDelete = (record: Deployment) => {
    Modal.confirm({
      title: '确认删除',
      content: `${label} / ${record.namespace} / ${record.name}。此操作会停止服务并删除受管实例，网络入口和数据卷不会由本操作清理。`,
      okType:"danger", okText:"删除应用",cancelText:"取消",
      onOk: async () => {
        try {
          await deleteDeployment(selectedCluster, record.namespace, record.name)
          message.success('删除成功')
          fetchDeployments()
        } catch (error) {
          console.error('Delete failed:', error)
        }
      },
    })
  }

  const handleEdit = (record: Deployment) => {
    setSelectedDeployment(record)
    setEditModalVisible(true)
  }

  const handleHistory = (record: Deployment) => {
    setSelectedDeployment(record)
    setHistoryModalVisible(true)
  }

  // 批量操作
  const handleBatchDelete = () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先选择要删除的 Deployment')
      return
    }
    Modal.confirm({
      title: '批量删除',
      content: <div>{label} · 删除后以下应用将停止服务。{selectedRowKeys.map(key=><p key={key}>{key}</p>)}</div>,
      okText: '删除',
      okType: 'danger',
      onOk: async () => {
        if (!isSelectionCurrent()) {
          message.warning('列表或选择已变化，请重新确认批量操作')
          return
        }
        const resources = selectedRows.map(({ namespace, name, uid }) => ({ kind: 'Deployment', name, namespace, uid }))
        try {
          const {data} = await batchOperation({ cluster_id: selectedCluster, resources, action: 'delete' })
          if(data.failed) Modal.warning({title:'部分操作失败',content:data.results.filter(v=>v.status==='failed').map(v=><p key={v.ns+'/'+v.name}>{v.ns}/{v.name}</p>)})
          else message.info(`已提交删除 ${data.success} 个 Deployment`)
          if (isSelectionCurrent()) {
            setSelectedRowKeys([])
            fetchDeployments()
          }
        } catch (e) {
          message.error('批量删除失败')
        }
      },
    })
  }

  const handleBatchRestart = () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先选择要重启的 Deployment')
      return
    }
    Modal.confirm({
      title: '批量重启',
      content: <div>{label} · 重启可能短暂中断以下应用。{selectedRowKeys.map(key=><p key={key}>{key}</p>)}</div>,
      onOk: async () => {
        if (!isSelectionCurrent()) {
          message.warning('列表或选择已变化，请重新确认批量操作')
          return
        }
        const resources = selectedRows.map(({ namespace, name, uid }) => ({ kind: 'Deployment', name, namespace, uid }))
        try {
          const {data} = await batchOperation({ cluster_id: selectedCluster, resources, action: 'restart' })
          if(data.failed) Modal.warning({title:'部分操作失败',content:data.results.filter(v=>v.status==='failed').map(v=><p key={v.ns+'/'+v.name}>{v.ns}/{v.name}</p>)})
          else message.info(`已提交重启 ${data.success} 个 Deployment`)
          if (isSelectionCurrent()) {
            setSelectedRowKeys([])
            fetchDeployments()
          }
        } catch (e) {
          message.error('批量重启失败')
        }
      },
    })
  }

  const handleCreate = async (values: any) => {
    try {
      await createDeployment(selectedCluster, {
        namespace: values.namespace,
        name: values.name,
        image: values.image,
        replicas: values.replicas || 1,
        ports: values.ports ? [{ containerPort: parseInt(values.ports) }] : undefined,
      })
      message.success('创建成功')
      setCreateModalVisible(false)
      createForm.resetFields()
      fetchDeployments()
    } catch (error) {
      console.error('Create failed:', error)
    }
  }

  const columns: ColumnsType<Deployment> = [
    {
      title: '名称',
      render: (_,r) => <Button type="link" onClick={()=>navigate(appPath({cluster:selectedCluster,ns:r.namespace},r.name))}>{r.name}</Button>,
      dataIndex: 'name',
      key: 'name',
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
      title: '就绪',
      dataIndex: 'ready',
      key: 'ready',
      render: (ready) => {
        const [current, desired] = ready.split('/')
        const isReady = current === desired && Number(desired)>0
        return (
          <Tag color={isReady ? 'success' : 'warning'}>
            {ready}
          </Tag>
        )
      },
    },
    {
      title: '最新',
      dataIndex: 'up_to_date',
      key: 'up_to_date',
    },
    {
      title: '可用',
      dataIndex: 'available',
      key: 'available',
    },
    {
      title: '镜像',
      dataIndex: 'images',
      key: 'images',
      render: (images: string[]) => (
        <>
          {images.map((img: string) => (
            <Tag key={img}>{img}</Tag>
          ))}
        </>
      ),
    },
    {
      title: '年龄',
      dataIndex: 'age',
      key: 'age',
    },
    {
      title: '操作',
      key: 'action',
      width: 200,
      render: (_, record) => (
        <Space size="small">
          {canScale && <Tooltip title="伸缩">
            <Button type="link" icon={<ColumnHeightOutlined />} onClick={() => handleScale(record)} />
          </Tooltip>}
          {canView && <Tooltip title="历史">
            <Button type="link" icon={<HistoryOutlined />} onClick={() => handleHistory(record)} />
          </Tooltip>}
          {canEdit && <Tooltip title="编辑">
            <Button type="link" icon={<EditOutlined />} onClick={() => handleEdit(record)} />
          </Tooltip>}
          {canView && <Tooltip title="YAML">
            <Button type="link" icon={<CodeOutlined />} onClick={() => { setSelectedDeployment(record); setYamlModalVisible(true) }} />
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
      <div className="kp-resource-toolbar">
        <Title level={4}>Deployment</Title>
        <Space wrap>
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
          <Button icon={<SyncOutlined />} onClick={fetchDeployments}>
            刷新
          </Button>
          {canCreate && <Button type="primary" disabled={!selectedCluster} icon={<PlusOutlined />} onClick={() => navigate('/workloads/deployments/create?'+query)}>
            创建
          </Button>}
        </Space>
      </div>

      {/* 批量操作栏 */}
      {canBatch && selectedRowKeys.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <Space wrap>
            <Text strong>已选择 {selectedRowKeys.length} 项</Text>
            <Button disabled={loading} icon={<ReloadOutlined />} onClick={handleBatchRestart}>批量重启</Button>
            <Button disabled={loading} danger icon={<DeleteOutlined />} onClick={handleBatchDelete}>批量删除</Button>
            <Button type="link" onClick={() => setSelectedRowKeys([])}>取消选择</Button>
          </Space>
        </Card>
      )}

      <Card>
        <Table
          scroll={{ x: 'max-content' }}
          columns={columns}
          dataSource={dataSource}
          pagination={pagination}
          rowKey={workloadRowKey}
          loading={loading}
          rowSelection={canBatch ? {
            selectedRowKeys,
            onChange: setSelectedRowKeys,
          } : undefined}
        />
      </Card>

      <Modal
        title="伸缩 Deployment"
        open={canScale && scaleModalVisible}
        onCancel={() => {
          setScaleModalVisible(false)
          form.resetFields()
        }}
        onOk={() => form.submit()}
      >
        <Form form={form} layout="vertical" onFinish={handleScaleSubmit}>
          <Form.Item label="Deployment">
            <Input value={label+" / "+selectedDeployment?.namespace+" / "+selectedDeployment?.name} disabled />
          </Form.Item>
          <Form.Item
            name="replicas"
            label="副本数"
            rules={[{ required: true, message: '请输入副本数' }]}
          >
            <InputNumber min={0} max={100} precision={0} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title="创建 Deployment"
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
            <Input placeholder="请输入 Deployment 名称" />
          </Form.Item>
          <Form.Item
            name="image"
            label="镜像"
            rules={[{ required: true, message: '请输入镜像' }]}
          >
            <Input placeholder="例如: nginx:latest" />
          </Form.Item>
          <Form.Item name="replicas" label="副本数" initialValue={1}>
            <Input type="number" min={1} max={100} />
          </Form.Item>
          <Form.Item name="ports" label="容器端口">
            <Input placeholder="例如: 80" />
          </Form.Item>
        </Form>
      </Modal>

      {canEdit && selectedDeployment && (
        <EditDeploymentModal
          visible={editModalVisible}
          onClose={() => {
            setEditModalVisible(false)
            setSelectedDeployment(null)
          }}
          onSuccess={fetchDeployments}
          clusterId={selectedCluster}
          namespace={selectedDeployment.namespace}
          name={selectedDeployment.name}
        />
      )}

      {canView && selectedDeployment && (
        <DeploymentHistoryModal
          visible={historyModalVisible}
          onClose={() => {
            setHistoryModalVisible(false)
            setSelectedDeployment(null)
          }}
          onSuccess={fetchDeployments}
          clusterId={selectedCluster}
          namespace={selectedDeployment.namespace}
          name={selectedDeployment.name}
        />
      )}

      {canView && selectedDeployment && (
        <YAMLEditor
          visible={yamlModalVisible}
          onClose={() => {
            setYamlModalVisible(false)
            setSelectedDeployment(null)
          }}
          onSuccess={fetchDeployments}
          clusterId={selectedCluster}
          resourceType="deployments"
          namespace={selectedDeployment.namespace}
          resourceName={selectedDeployment.name}
        />
      )}
    </div>
  )
}

export default WorkloadDeployments
