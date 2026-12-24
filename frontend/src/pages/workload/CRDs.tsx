import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import {
  Card, Table, Tag, Button, Space, Typography, Input, Collapse, Badge, Row, Col, Statistic, Modal, message, Popconfirm
} from 'antd'
import {
  SyncOutlined, SearchOutlined, ApiOutlined, FolderOutlined, CloudServerOutlined,
  EyeOutlined, DeleteOutlined, UnorderedListOutlined, PlusOutlined, EditOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useMonitorScope, useMonitorQuery } from '../../hooks/useMonitoring'
import { useAuthStore } from '../../stores/auth'
import { get, post, put, del } from '../../api/request'
import { CRDResource, filterCRDGroups, groupCRDs } from './crdGroups'

const { Text } = Typography
const loadCRDs = async (id: number) =>
  (await get<{ data: CRDResource[] }>(`/clusters/${id}/workloads/crds`)).data

const CRDManagement: React.FC = () => {
  const scope = useMonitorScope('crds')
  const selectedCluster = scope.id
  const canView = useAuthStore(s => s.hasPermission('custom_resources', 'view'))
  const canCreate = useAuthStore(s => s.hasPermission('custom_resources', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('custom_resources', 'edit'))
  const canDelete = useAuthStore(s => s.hasPermission('custom_resources', 'delete'))
  const list = useMonitorQuery(selectedCluster, loadCRDs, '无法读取集群 CRD 列表')
  const crds = list.data || []
  const [searchText, setSearchText] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<string[]>([])

  // Custom resource list state
  const [selection, setSelection] = useState<{ id: number; crd: CRDResource }>()
  const selectedCRD = selection?.id === selectedCluster ? selection?.crd : undefined
  const loadResources = useCallback(async (id: number) => {
    if (!selectedCRD) return []
    const res = await get<{ data: { items: any[] } }>(
      `/clusters/${id}/workloads/crds/${selectedCRD.group}/${selectedCRD.version}/${selectedCRD.name}`,
    )
    return res.data.items || []
  }, [selectedCRD])
  const resources = useMonitorQuery(canView && selectedCRD ? selectedCluster : undefined, loadResources, '无法读取自定义资源')

  // Resource detail state
  const [detailVisible, setDetailVisible] = useState(false)
  const [selectedResource, setSelectedResource] = useState<any>(null)

  // Create/Edit state
  const [createVisible, setCreateVisible] = useState(false)
  const [editVisible, setEditVisible] = useState(false)
  const [editResource, setEditResource] = useState<any>(null)
  const [jsonInput, setJsonInput] = useState('')

  useLayoutEffect(() => {
    setSelection(undefined)
    setSelectedResource(null)
    setDetailVisible(false)
    setCreateVisible(false)
    setEditVisible(false)
    setEditResource(null)
    setJsonInput('')
    setExpandedGroups([])
    setSearchText('')
  }, [selectedCluster, canView])

  const handleCreate = async () => {
    if (!canCreate || !selectedCluster || !selectedCRD || !jsonInput) return
    try {
      const data = JSON.parse(jsonInput)
      await post(`/clusters/${selectedCluster}/workloads/crds/${selectedCRD.group}/${selectedCRD.version}/${selectedCRD.name}`, data)
      message.success('创建成功')
      setCreateVisible(false)
      setJsonInput('')
      resources.refresh()
    } catch (e: any) {
      message.error(e.message || '创建失败')
    }
  }

  const handleEdit = async () => {
    if (!canEdit || !selectedCluster || !selectedCRD || !editResource || !jsonInput) return
    try {
      const data = JSON.parse(jsonInput)
      const name = editResource.metadata?.name
      const namespace = editResource.metadata?.namespace
      let url = `/clusters/${selectedCluster}/workloads/crds/${selectedCRD.group}/${selectedCRD.version}/${selectedCRD.name}/${name}`
      if (namespace) {
        url += `?ns=${namespace}`
      }
      await put(url, data)
      message.success('更新成功')
      setEditVisible(false)
      setJsonInput('')
      setEditResource(null)
      resources.refresh()
    } catch (e: any) {
      message.error(e.message || '更新失败')
    }
  }

  const handleDeleteResource = async (resource: any) => {
    if (!canDelete || !selectedCluster || !selectedCRD) return
    try {
      const name = resource.metadata?.name
      const namespace = resource.metadata?.namespace
      let url = `/clusters/${selectedCluster}/workloads/crds/${selectedCRD.group}/${selectedCRD.version}/${selectedCRD.name}/${name}`
      if (namespace) {
        url += `?ns=${namespace}`
      }
      await del(url)
      message.success('删除成功')
      resources.refresh()
    } catch (e) {
      console.error(e)
      message.error('删除失败')
    }
  }

  const { groups, clusterScopedCount } = useMemo(() => groupCRDs(crds), [crds])
  const filteredGroups = useMemo(() => filterCRDGroups(groups, searchText), [groups, searchText])
  const crdColumns = useMemo<ColumnsType<CRDResource>>(() => [
    { title: 'Kind', dataIndex: 'kind', key: 'kind', render: (v) => <Tag color="blue">{v}</Tag> },
    { title: 'Name', dataIndex: 'name', key: 'name' },
    { title: 'Version', dataIndex: 'version', key: 'version' },
    { title: '命名空间', dataIndex: 'namespaced', key: 'namespaced', render: (v) => v ? <Tag color="green">是</Tag> : <Tag>否</Tag> },
    {
      title: '操作', key: 'action', width: 200, hidden: !canView,
      render: (_, record) => (
        <Space size="small">
          <Button type="link" icon={<UnorderedListOutlined />} onClick={() => selectedCluster && setSelection({ id: selectedCluster, crd: record })}>
            查看资源
          </Button>
        </Space>
      ),
    },
  ], [selectedCluster, canView])

  const groupItems = useMemo(() => filteredGroups.map(group => ({
    key: group.group,
    label: (
      <Space>
        <FolderOutlined />
        <Text strong>{group.group || 'core'}</Text>
        <Badge count={group.resources.length} style={{ backgroundColor: '#1890ff' }} />
      </Space>
    ),
    children: (
      <Table
        scroll={{ x: 'max-content' }}
        columns={crdColumns}
        dataSource={group.resources}
        rowKey={(r) => `${r.group}/${r.kind}`}
        pagination={false}
        size="small"
      />
    ),
  })), [filteredGroups, crdColumns])

  const resourceColumns: ColumnsType<any> = [
    {
      title: '名称', dataIndex: ['metadata', 'name'], key: 'name',
      render: (name: string) => <Text strong>{name}</Text>,
    },
    {
      title: '命名空间', dataIndex: ['metadata', 'namespace'], key: 'namespace',
      render: (ns: string) => ns || '-',
    },
    {
      title: '年龄', dataIndex: ['metadata', 'creationTimestamp'], key: 'age',
      render: (time: string) => {
        if (!time) return '-'
        const date = new Date(time)
        const now = new Date()
        const diff = now.getTime() - date.getTime()
        const days = Math.floor(diff / 86400000)
        if (days > 0) return `${days}天`
        const hours = Math.floor(diff / 3600000)
        if (hours > 0) return `${hours}小时`
        const minutes = Math.floor(diff / 60000)
        return `${minutes}分钟`
      },
    },
    {
      title: '操作', key: 'action', width: 200,
      render: (_, record) => (
        <Space size="small">
          <Button type="link" icon={<EyeOutlined />} onClick={() => { setSelectedResource(record); setDetailVisible(true) }}>
            详情
          </Button>
          {canEdit && <Button type="link" icon={<EditOutlined />} onClick={() => {
            setEditResource(record)
            setJsonInput(JSON.stringify(record, null, 2))
            setEditVisible(true)
          }}>
            编辑
          </Button>}
          {canDelete && <Popconfirm title="确定删除？" onConfirm={() => handleDeleteResource(record)}>
            <Button type="link" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>}
        </Space>
      ),
    },
  ]

  const header = scope.header('CRD 管理', (
    <>
      <Input placeholder="搜索 CRD..." prefix={<SearchOutlined />} value={searchText}
        onChange={e => setSearchText(e.target.value)} style={{ width: 300 }} />
      <Button icon={<SyncOutlined />} loading={list.loading} onClick={list.refresh}>刷新</Button>
    </>
  ))
  if (!list.data) return <>{header}{list.notice}</>

  return (
    <div>
      {header}
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col span={8}>
          <Card>
            <Statistic title="CRD 总数" value={crds.length} prefix={<ApiOutlined />} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="API 组数" value={groups.length} prefix={<FolderOutlined />} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="集群范围资源" value={clusterScopedCount} prefix={<CloudServerOutlined />} />
          </Card>
        </Col>
      </Row>

      <Collapse
        activeKey={expandedGroups}
        onChange={keys => setExpandedGroups(keys as string[])}
        items={groupItems}
      />

      {/* Custom Resources List Modal */}
      <Modal
        title={`${selectedCRD?.kind || 'Custom Resources'} 列表`}
        open={canView && !!selectedCRD}
        onCancel={() => setSelection(undefined)}
        footer={canCreate ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => {
            setJsonInput(JSON.stringify({
              apiVersion: `${selectedCRD?.group}/${selectedCRD?.version}`,
              kind: selectedCRD?.kind,
              metadata: {
                name: '',
                namespace: selectedCRD?.namespaced ? 'default' : undefined,
              },
              spec: {},
            }, null, 2))
            setCreateVisible(true)
          }}>
            创建资源
          </Button>
        ) : null}
        width={1000}
      >
        {resources.notice}
        {resources.data && <Table
          columns={resourceColumns}
          dataSource={resources.data}
          rowKey={r => r.metadata?.uid || `${r.metadata?.namespace}/${r.metadata?.name}`}
          pagination={{ pageSize: 10 }}
          size="small"
        />}
      </Modal>

      {/* Resource Detail Modal */}
      <Modal
        title={`资源详情: ${selectedResource?.metadata?.name}`}
        open={canView && detailVisible}
        onCancel={() => setDetailVisible(false)}
        footer={null}
        width={800}
      >
        <pre style={{ background: '#f5f5f5', padding: 16, borderRadius: 8, maxHeight: 500, overflow: 'auto', fontSize: 12 }}>
          {JSON.stringify(selectedResource, null, 2)}
        </pre>
      </Modal>

      {/* Create Resource Modal */}
      <Modal
        title={`创建 ${selectedCRD?.kind || 'Resource'}`}
        open={canCreate && createVisible}
        onCancel={() => { setCreateVisible(false); setJsonInput('') }}
        onOk={handleCreate}
        width={800}
      >
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary">请输入 JSON 格式的资源定义：</Text>
        </div>
        <textarea
          value={jsonInput}
          onChange={(e) => setJsonInput(e.target.value)}
          style={{
            width: '100%',
            height: 400,
            fontFamily: 'Consolas, Monaco, monospace',
            fontSize: 13,
            padding: 16,
            border: '1px solid #d9d9d9',
            borderRadius: 8,
            background: '#f5f5f5',
          }}
          spellCheck={false}
        />
      </Modal>

      {/* Edit Resource Modal */}
      <Modal
        title={`编辑 ${selectedCRD?.kind || 'Resource'}: ${editResource?.metadata?.name}`}
        open={canEdit && editVisible}
        onCancel={() => { setEditVisible(false); setJsonInput(''); setEditResource(null) }}
        onOk={handleEdit}
        width={800}
      >
        <div style={{ marginBottom: 8 }}>
          <Text type="secondary">编辑 JSON 格式的资源定义：</Text>
        </div>
        <textarea
          value={jsonInput}
          onChange={(e) => setJsonInput(e.target.value)}
          style={{
            width: '100%',
            height: 400,
            fontFamily: 'Consolas, Monaco, monospace',
            fontSize: 13,
            padding: 16,
            border: '1px solid #d9d9d9',
            borderRadius: 8,
            background: '#f5f5f5',
          }}
          spellCheck={false}
        />
      </Modal>
    </div>
  )
}

export default CRDManagement
