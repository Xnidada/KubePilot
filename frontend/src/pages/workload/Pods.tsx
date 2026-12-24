import { useRef, useEffect, useState, useCallback } from 'react'
import { Card, Table, Button, Space, Typography, Select, Input, Tooltip, Modal, Form, message } from 'antd'
import {
  SyncOutlined,
  DeleteOutlined,
  FileTextOutlined,
  CodeOutlined,
  SearchOutlined,
  PlusOutlined,
  FolderOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getPods, createPod, deletePod, Pod, batchOperation } from '../../api/workload'
import { useWorkloadScope } from '../../hooks/useWorkloadScope'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../../stores/auth'
import { podIssue } from '../apps/logic'
import { clusterName } from '../apps/scope'
import StatusTag from '../../components/StatusTag'
import LogViewer from '../../components/LogViewer'
import PodFileManager from '../../components/PodFileManager'
import Terminal from '../../components/Terminal'
import { usePolling, hasTerminatingResource } from '../../hooks/usePolling'
import { useBatchSelection, workloadRowKey } from './useBatchSelection'

const { Title, Text } = Typography


const WorkloadPods: React.FC = () => {
  const nav=useNavigate()
  const canAI=useAuthStore(s=>s.hasPermission('aiops','execute'))
  const canView = useAuthStore(s => s.hasPermission('pods', 'view'))
  const canCreate = useAuthStore(s => s.hasPermission('pods', 'create'))
  const canExec = useAuthStore(s => s.hasPermission('pods', 'exec'))
  const canDelete = useAuthStore(s => s.hasPermission('pods', 'delete'))
  const canBatch = useAuthStore(s => s.hasPermission('operations', 'execute'))
  const [pods, setPods] = useState<Pod[]>([])
  const [loading, setLoading] = useState(false)
  const { clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace, label } = useWorkloadScope()
  const sequence = useRef(0)

  const {
    searchText, setSearchText, dataSource, pagination,
    selectedRows, selectedRowKeys, setSelectedRowKeys, isSelectionCurrent,
  } = useBatchSelection(pods, selectedCluster, selectedNamespace, loading || !canBatch)
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [logVisible, setLogVisible] = useState(false)
  const [fileManagerVisible, setFileManagerVisible] = useState(false)
  const [terminalVisible, setTerminalVisible] = useState(false)
  const [selectedPod, setSelectedPod] = useState<Pod | null>(null)
  const [createForm] = Form.useForm()

  useEffect(() => {
    sequence.current++
    setPods([])
    setSelectedPod(null)
    setCreateModalVisible(false)
    setLogVisible(false)
    setFileManagerVisible(false)
    setTerminalVisible(false)
    if (selectedCluster) void fetchPods()
  }, [selectedCluster, selectedNamespace])

  const fetchPods = useCallback(async () => {
    if (!selectedCluster) return
    const request = ++sequence.current
    setLoading(true)
    try {
      const res = await getPods(selectedCluster, selectedNamespace || undefined)
      if (sequence.current === request) setPods(res.data || [])
    } catch (e) {
      if (sequence.current === request) setSelectedRowKeys([])
      console.error(e)
    }
    finally { if (sequence.current === request) setLoading(false) }
  }, [selectedCluster, selectedNamespace])

  // Auto-refresh when there are terminating pods
  usePolling(fetchPods, hasTerminatingResource(pods), { interval: 3000 })

  const handleCreate = async (values: any) => {
    if (!selectedCluster || !namespaces.includes(values.namespace)) {
      message.warning('请重新选择可用的集群和命名空间')
      return
    }
    try {
      await createPod(selectedCluster, {
        namespace: values.namespace,
        name: values.name,
        image: values.image,
      })
      message.success('Pod 创建成功')
      setCreateModalVisible(false)
      createForm.resetFields()
      fetchPods()
    } catch (e) { message.error('创建失败') }
  }

  const handleDelete=(record:Pod)=>Modal.confirm({
    title:'删除这个实例？',okText:'确认删除',okType:'danger',cancelText:'取消',
    content:<><p>{label} / {record.namespace} / {record.name}</p>
    <p>{record.owner?'由 '+record.owner+' 管理，控制器可能会重新创建实例。':'未检测到所属控制器，删除后可能不会自动恢复。'}</p>
    <p>临时文件会丢失，单实例服务可能中断。</p></>,
    onOk:()=>removePod(record),
  })
  const removePod = async (record: Pod) => {
    try {
      await deletePod(selectedCluster, record.namespace, record.name)
      message.success('删除成功')
      fetchPods()
    } catch (e) { console.error(e) }
  }

  const handleBatchDelete = () => {
    if (selectedRowKeys.length === 0) {
      message.warning('请先选择要删除的 Pod')
      return
    }
    Modal.confirm({
      title: '批量删除',
      content: <div>{label} · 临时文件将丢失，控制器可能重建实例，服务可能中断。{selectedRowKeys.map(v=><p key={v}>{v}</p>)}</div>,
      okText: '删除',
      okType: 'danger',
      onOk: async () => {
        if (!isSelectionCurrent()) {
          message.warning('列表或选择已变化，请重新确认批量操作')
          return
        }
        const resources = selectedRows.map(({ namespace, name, uid }) => ({ kind: 'Pod', name, namespace, uid }))
        try {
          const {data} = await batchOperation({ cluster_id: selectedCluster, resources, action: 'delete' })
          if(data.failed) Modal.warning({title:'部分操作失败',content:data.results.filter(v=>v.status==='failed').map(v=><p key={v.ns+'/'+v.name}>{v.ns}/{v.name}</p>)})
          else message.info(`已提交删除 ${data.success} 个 Pod`)
          if (isSelectionCurrent()) {
            setSelectedRowKeys([])
            fetchPods()
          }
        } catch (e) {
          message.error('批量删除失败')
        }
      },
    })
  }

  const columns: ColumnsType<Pod> = [
    {
      title: '名称', dataIndex: 'name', key: 'name', ellipsis: true,
    },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    {
      title: '状态', dataIndex: 'status', key: 'status',
      render: (status) => <StatusTag status={status} />,
    },
    { title: '就绪', dataIndex: 'ready', key: 'ready' },
    {
      title: '重启', dataIndex: 'restarts', key: 'restarts',
      render: (r) => <Text type={r > 0 ? 'danger' : undefined}>{r}</Text>,
    },
    { title: 'IP', dataIndex: 'ip', key: 'ip' },
    { title: '节点', dataIndex: 'node', key: 'node' },
    { title: '年龄', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action', width: 200,
      render: (_, record) => (
        <Space size="small">
          {canView && <Button size="small" onClick={()=>{
            const item=podIssue({...record,reason:''})
            Modal.info({title:item?.title||'实例诊断', content:<>
              <p>{label} / {record.namespace} / {record.name}</p><p>{record.status} · 就绪 {record.ready} · 重启 {record.restarts}</p>
              <p>{item?.next||'未发现常见启动异常，请结合应用访问入口和日志判断。'}</p>
              {canAI&&<Button onClick={()=>{Modal.destroyAll();nav('/aiops/diagnosis?cluster='+selectedCluster+'&ns='+record.namespace,{state:{type:'pod',name:record.name}})}}>AI 深入分析</Button>}
            </>})
          }}>诊断</Button>}
          {canView && <Tooltip title="日志">
            <Button type="link" icon={<FileTextOutlined />} onClick={() => { setSelectedPod(record); setLogVisible(true) }} />
          </Tooltip>}
          {canView && <Tooltip title="文件管理">
            <Button type="link" icon={<FolderOutlined />} onClick={() => { setSelectedPod(record); setFileManagerVisible(true) }} />
          </Tooltip>}
          {canExec && <Tooltip title="终端">
            <Button type="link" icon={<CodeOutlined />} onClick={() => { setSelectedPod(record); setTerminalVisible(true) }} />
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
        <Title level={4}>Pod</Title>
        <Space wrap>
          <Select value={selectedCluster || undefined} onChange={setSelectedCluster} style={{ width: 200 }} options={clusters.map(c => ({ label: clusterName(c), value: c.id }))} />
          <Select value={selectedNamespace || undefined} onChange={setSelectedNamespace} style={{ width: 150 }} placeholder="所有命名空间" allowClear options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          <Input placeholder="搜索..." prefix={<SearchOutlined />} value={searchText} onChange={(e) => setSearchText(e.target.value)} style={{ width: 200 }} />
          <Button icon={<SyncOutlined />} onClick={fetchPods}>刷新</Button>
          {canCreate && <Button type="primary" disabled={!namespaces.length} icon={<PlusOutlined />} onClick={() => {
            createForm.resetFields()
            createForm.setFieldValue('namespace', selectedNamespace || (namespaces.length === 1 ? namespaces[0] : undefined))
            setCreateModalVisible(true)
          }}>创建</Button>}
        </Space>
      </div>

      {/* 批量操作栏 */}
      {canBatch && selectedRowKeys.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <Space wrap>
            <Text strong>已选择 {selectedRowKeys.length} 项</Text>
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

      {/* Create Pod Modal */}
      <Modal title="创建 Pod" open={canCreate && createModalVisible} onCancel={() => { setCreateModalVisible(false); createForm.resetFields() }} onOk={() => createForm.submit()} width={500}>
        <Form form={createForm} layout="vertical" onFinish={handleCreate}>
          <Form.Item name="namespace" label="命名空间" rules={[{ required: true }]}>
            <Select options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          </Form.Item>
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input placeholder="例如: my-pod" />
          </Form.Item>
          <Form.Item name="image" label="镜像" rules={[{ required: true }]}>
            <Input placeholder="例如: nginx:latest" />
          </Form.Item>
        </Form>
      </Modal>

      {/* Log Viewer */}
      {canView && selectedPod && (
        <LogViewer
          visible={logVisible}
          onClose={() => { setLogVisible(false); setSelectedPod(null) }}
          clusterId={selectedCluster}
          namespace={selectedPod.namespace}
          podName={selectedPod.name}
        />
      )}

      {/* File Manager */}
      {canView && selectedPod && (
        <PodFileManager
          visible={fileManagerVisible}
          onClose={() => { setFileManagerVisible(false); setSelectedPod(null) }}
          clusterId={selectedCluster}
          namespace={selectedPod.namespace}
          podName={selectedPod.name}
        />
      )}

      {/* Terminal */}
      {canExec && selectedPod && (
        <Terminal
          visible={terminalVisible}
          onClose={() => { setTerminalVisible(false); setSelectedPod(null) }}
          clusterId={selectedCluster}
          namespace={selectedPod.namespace}
          podName={selectedPod.name}
        />
      )}
    </div>
  )
}

export default WorkloadPods
