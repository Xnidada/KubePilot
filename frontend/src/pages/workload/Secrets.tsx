import { useLayoutEffect, useRef, useState } from 'react'
import {
  Alert,
  Card,
  Table,
  Tag,
  Button,
  Space,
  Typography,
  Select,
  Input,
  Tooltip,
  Modal,
  Form,
  message,
  Popconfirm,
} from 'antd'
import {
  PlusOutlined,
  SyncOutlined,
  EditOutlined,
  DeleteOutlined,
  SearchOutlined,
  EyeOutlined,
  EyeInvisibleOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getSecrets, getSecret, createSecret, updateSecret, deleteSecret, Secret } from '../../api/resources'
import { useAuthStore } from '../../stores/auth'
import { useScopedWorkloadList } from './useScopedWorkloadList'

const { Title } = Typography
const { TextArea } = Input

const SecretManagement: React.FC = () => {
  const {
    rows: secrets, loading, tableLocale, refresh, scopeKey, isCurrent, canView, canSelectNamespace, acceptsNamespace,
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace,
  } = useScopedWorkloadList('secrets', getSecrets)
  const canCreate = useAuthStore(s => s.hasPermission('secrets', 'create'))
  const canReadData = useAuthStore(s => s.hasPermission('secrets', 'view_data'))
  const canEdit = useAuthStore(s => s.hasPermission('secrets', 'edit')) && canReadData
  const canDelete = useAuthStore(s => s.hasPermission('secrets', 'delete'))
  const request = useRef(0)
  const [searchText, setSearchText] = useState('')
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [editModalVisible, setEditModalVisible] = useState(false)
  const [detailModalVisible, setDetailModalVisible] = useState(false)
  const [selectedSecret, setSelectedSecret] = useState<Secret>()
  const [values, setValues] = useState<Record<string, string>>()
  const [form] = Form.useForm()
  const [editForm] = Form.useForm()

  const closeDialogs = () => {
    request.current++
    setCreateModalVisible(false)
    setDetailModalVisible(false)
    setEditModalVisible(false)
    setValues(undefined)
    setSelectedSecret(undefined)
    form.resetFields()
    editForm.resetFields()
  }

  useLayoutEffect(() => {
    closeDialogs()
    setSearchText('')
    return () => { request.current++ }
  }, [scopeKey, canReadData, canEdit, canCreate])

  // The write API accepts string values, while Kubernetes byte slices are
  // encoded by JSON on reads. Preserve UTF-8, spaces and embedded equals signs.
  const formData = (text: string = '') => {
    const data: Record<string, string> = Object.create(null)
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue
      const separator = line.indexOf('=')
      const key = line.slice(0, separator).trim()
      if (separator < 1 || !/^[-.\w]+$/.test(key) || key in data) {
        message.error('请每行填写一个 key=value，键名不可为空或重复')
        return
      }
      data[key] = line.slice(separator + 1)
    }
    return data
  }

  const handleCreate = async (input: { name: string; namespace: string; type?: string; data?: string }) => {
    if (!canCreate || !acceptsNamespace(input.namespace)) return
    const data = formData(input.data)
    if (!data) return
    try {
      await createSecret(selectedCluster, { ...input, data })
      if (!isCurrent()) return
      message.success('Secret 创建成功')
      closeDialogs()
      void refresh()
    } catch {
      if (isCurrent()) message.error('Secret 创建失败')
    }
  }

  const handleUpdate = async (input: { data?: string }) => {
    if (!selectedSecret || !canEdit || !isCurrent()) return
    const data = formData(input.data)
    if (!data) return
    try {
      await updateSecret(selectedCluster, selectedSecret.namespace, selectedSecret.name, { data })
      if (!isCurrent()) return
      message.success('Secret 更新成功')
      closeDialogs()
      void refresh()
    } catch {
      if (isCurrent()) message.error('Secret 更新失败')
    }
  }

  const handleDelete = async (record: Secret) => {
    if (!canDelete || !isCurrent()) return
    try {
      await deleteSecret(selectedCluster, record.namespace, record.name)
      if (!isCurrent()) return
      message.success('Secret 已删除')
      void refresh()
    } catch {
      if (isCurrent()) message.error('Secret 删除失败')
    }
  }

  const handleViewDetail = (record: Secret) => {
    if (!canView || !isCurrent()) return
    request.current++
    setSelectedSecret(record)
    setValues(undefined)
    setDetailModalVisible(true)
  }

  const readValues = async (record: Secret, edit: boolean) => {
    if (!canReadData || (edit && !canEdit) || !isCurrent()) return
    const id = ++request.current
    try {
      const res = await getSecret(selectedCluster, record.namespace, record.name, true)
      if (!isCurrent() || id !== request.current) return
      if (!res.data?.revealed || res.data.name !== record.name || res.data.namespace !== record.namespace) {
        message.error('无法确认所选 Secret，请刷新后重试')
        return
      }
      const entries = Object.entries(res.data.data || {}).map(([key, encoded]) => {
        const bytes = Uint8Array.from(atob(encoded as string), ch => ch.charCodeAt(0))
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        return [key, text] as const
      })
      if (!edit) {
        setValues(Object.fromEntries(entries))
        return
      }
      if (entries.some(([, text]) => /[\r\n\0]/.test(text))) {
        message.warning('多行或二进制数据不能用单行表单安全编辑，已保留原内容。')
        return
      }
      setSelectedSecret(record)
      editForm.setFieldsValue({ data: entries.map(([key, text]) => key + '=' + text).join('\n') })
      setEditModalVisible(true)
    } catch {
      if (isCurrent() && id === request.current) message.error('无法读取为文本，请核对权限和数据格式')
    }
  }

  const columns: ColumnsType<Secret> = [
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
      title: '类型',
      dataIndex: 'type',
      key: 'type',
      render: (type) => <Tag>{type}</Tag>,
    },
    {
      title: 'Keys',
      dataIndex: 'keys',
      key: 'keys',
      render: (keys: string[]) => (
        <Space size={[0, 4]} wrap>
          {keys.slice(0, 3).map(k => <Tag key={k}>{k}</Tag>)}
          {keys.length > 3 && <Tag>+{keys.length - 3}</Tag>}
        </Space>
      ),
    },
    {
      title: '数据条数',
      dataIndex: 'data_count',
      key: 'data_count',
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
          <Tooltip title="查看详情">
            <Button type="link" icon={<EyeOutlined />} onClick={() => handleViewDetail(record)} />
          </Tooltip>
          {canEdit && <Tooltip title="编辑">
            <Button type="link" icon={<EditOutlined />} onClick={() => readValues(record, true)} />
          </Tooltip>}
          {canDelete && <Popconfirm title="确定删除吗？" onConfirm={() => handleDelete(record)}>
            <Tooltip title="删除">
              <Button type="link" danger icon={<DeleteOutlined />} />
            </Tooltip>
          </Popconfirm>}
        </Space>
      ),
    },
  ]

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看 Secret 的权限。" />

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>Secret</Title>
        <Space wrap>
          <Select
            value={selectedCluster || undefined}
            onChange={setSelectedCluster}
            style={{ width: 200 }}
            placeholder="选择集群"
            options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))}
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
          <Button icon={<SyncOutlined />} disabled={!selectedCluster} onClick={refresh}>刷新</Button>
          {canCreate && <Button type="primary" disabled={!canSelectNamespace} icon={<PlusOutlined />} onClick={() => {
            request.current++
            form.setFieldValue('namespace', selectedNamespace || (namespaces.length === 1 ? namespaces[0] : undefined))
            setCreateModalVisible(true)
          }}>创建</Button>}
        </Space>
      </div>

      <Card>
        <Table scroll={{ x: 'max-content' }} columns={columns} dataSource={secrets} locale={tableLocale} rowKey={(r) => `${r.namespace}/${r.name}`} loading={loading} />
      </Card>

      {/* 创建 Modal */}
      <Modal
        title="创建 Secret"
        open={canCreate && createModalVisible}
        onCancel={() => { setCreateModalVisible(false); form.resetFields() }}
        onOk={() => form.submit()}
        width={600}
      >
        <Form form={form} layout="vertical" onFinish={handleCreate}>
          <Form.Item name="namespace" label="命名空间" rules={[{ required: true }]}>
            <Select disabled={!!selectedNamespace} options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          </Form.Item>
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input placeholder="secret 名称" />
          </Form.Item>
          <Form.Item name="type" label="类型" initialValue="Opaque">
            <Select
              options={[
                { label: 'Opaque', value: 'Opaque' },
                { label: 'kubernetes.io/tls', value: 'kubernetes.io/tls' },
                { label: 'kubernetes.io/dockerconfigjson', value: 'kubernetes.io/dockerconfigjson' },
                { label: 'kubernetes.io/basic-auth', value: 'kubernetes.io/basic-auth' },
              ]}
            />
          </Form.Item>
          <Form.Item name="data" label="数据 (key=value 格式，每行一条)" extra="每行填写一项，等号后的空格将被保留。">
            <TextArea rows={8} placeholder="key=value" autoComplete="off" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 编辑 Modal */}
      <Modal
        title={`编辑 Secret: ${selectedSecret?.name}`}
        open={canEdit && editModalVisible}
        onCancel={closeDialogs}
        onOk={() => editForm.submit()}
        width={600}
      >
        <Form form={editForm} layout="vertical" onFinish={handleUpdate}>
          <Form.Item name="data" label="数据 (key=value 格式，每行一条)" extra="每行填写一项，等号后的空格将被保留。">
            <TextArea rows={10} autoComplete="off" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 详情 Modal */}
      <Modal
        title={`Secret: ${selectedSecret?.name}`}
        open={detailModalVisible}
        onCancel={closeDialogs}
        footer={null}
        width={700}
      >
        {selectedSecret && (
          <div>
            <p><strong>命名空间:</strong> {selectedSecret.namespace}</p>
            <p><strong>类型:</strong> {selectedSecret.type}</p>
            {canReadData && (
              <div style={{ marginBottom: 16 }}>
                <Button
                  icon={values ? <EyeInvisibleOutlined /> : <EyeOutlined />}
                  onClick={() => values ? setValues(undefined) : readValues(selectedSecret, false)}
                >
                  {values ? '隐藏值' : '显示值'}
                </Button>
              </div>
            )}
            <p><strong>键名</strong> {(selectedSecret.keys || []).join(', ') || '-'}</p>
            <pre style={{ background: '#f5f5f5', padding: 16, borderRadius: 8, maxHeight: 400, overflow: 'auto' }}>
              {JSON.stringify(canReadData && values
                ? values
                : Object.fromEntries((selectedSecret.keys || []).map(k => [k, '******'])), null, 2)}
            </pre>
          </div>
        )}
      </Modal>
    </div>
  )
}

export default SecretManagement
