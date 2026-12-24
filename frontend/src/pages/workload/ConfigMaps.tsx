import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Card, Table, Tag, Button, Space, Typography, Select, Input, Tooltip, Modal, Form, message, Popconfirm,
} from 'antd'
import {
  PlusOutlined, SyncOutlined, EditOutlined, DeleteOutlined, SearchOutlined, EyeOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import {
  getConfigMaps, getConfigMap, createConfigMap, updateConfigMap, deleteConfigMap,
  type ConfigMap, type ConfigMapDetail,
} from '../../api/resources'
import { useWorkloadScope } from '../../hooks/useWorkloadScope'
import { useAuthStore } from '../../stores/auth'
import { clusterName } from '../apps/scope'
import { configMapData, configMapEntries, type ConfigMapEntry } from './configMapData'

const { Title, Text } = Typography
const { TextArea } = Input

type Dialog = { kind: 'create' } | { kind: 'edit' | 'view'; item: ConfigMapDetail }
interface FormValues {
  namespace: string
  name: string
  data?: string
  entries: ConfigMapEntry[]
}

export default function ConfigMapManagement() {
  const scope = useWorkloadScope()
  // A different target must never inherit the previous list, editor or confirmation.
  return <ConfigMapList key={`${scope.selectedCluster}/${scope.selectedNamespace}`} scope={scope} />
}

function ConfigMapList({ scope }: { scope: ReturnType<typeof useWorkloadScope> }) {
  const { clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace, label } = scope
  const canView = useAuthStore(s => s.hasPermission('configmaps', 'view'))
  const canCreate = useAuthStore(s => s.hasPermission('configmaps', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('configmaps', 'edit'))
  const canDelete = useAuthStore(s => s.hasPermission('configmaps', 'delete'))
  const [configMaps, setConfigMaps] = useState<ConfigMap[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [form] = Form.useForm<FormValues>()
  const active = useRef(false)
  const writing = useRef(false)
  const listRequest = useRef(0)
  const detailRequest = useRef(0)

  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
      listRequest.current++
      detailRequest.current++
    }
  }, [])

  const fetchConfigMaps = async () => {
    if (!active.current || !selectedCluster || !canView) return
    const request = ++listRequest.current
    detailRequest.current++
    setLoading(true)
    try {
      const res = await getConfigMaps(selectedCluster, selectedNamespace || undefined)
      if (request === listRequest.current) setConfigMaps(res.data || [])
    } catch {
      if (request === listRequest.current) setConfigMaps([])
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }

  useEffect(() => {
    if (canView) void fetchConfigMaps()
    else {
      listRequest.current++
      detailRequest.current++
      setConfigMaps([])
      setDialog(null)
      setLoading(false)
    }
  }, [selectedCluster, selectedNamespace, canView])

  const openRecord = async (record: ConfigMap, kind: 'view' | 'edit') => {
    if (!active.current || !selectedCluster || !canView || (kind === 'edit' && !canEdit)) return
    const request = ++detailRequest.current
    try {
      const { data } = await getConfigMap(selectedCluster, record.namespace, record.name)
      if (request !== detailRequest.current) return
      const meta = data?.metadata
      if (!meta || meta.namespace !== record.namespace || meta.name !== record.name) {
        message.error('ConfigMap 与所选目标不一致，请刷新后重试')
        return
      }
      if (kind === 'edit' && (!meta.uid || !meta.resourceVersion)) {
        message.error('缺少 ConfigMap 版本信息，请刷新后重试')
        return
      }
      setDialog({ kind, item: data })
    } catch {
      // The request interceptor reports the failure without logging configuration data.
    }
  }

  const save = async (operation: () => Promise<unknown>, success: string) => {
    if (!active.current || !selectedCluster || writing.current) return
    writing.current = true
    setSaving(true)
    try {
      await operation()
      if (!active.current) return
      message.success(success)
      setDialog(null)
      await fetchConfigMaps()
    } catch {
      // Keep the user's edits available when the server rejects a stale version.
    } finally {
      writing.current = false
      if (active.current) setSaving(false)
    }
  }

  const submit = async (values: FormValues) => {
    if (!active.current || !dialog || dialog.kind === 'view') return
    const original = dialog.kind === 'edit' ? dialog.item : undefined
    let data: Record<string, string>
    try {
      data = configMapData(original ? '' : values.data, values.entries, original?.binaryData)
    } catch (error) {
      message.error((error as Error).message)
      return
    }
    if (original) {
      if (!canEdit) return
      const { namespace, name, uid, resourceVersion } = original.metadata
      await save(() => updateConfigMap(selectedCluster, namespace, name, {
        data, uid, resource_version: resourceVersion,
      }), 'ConfigMap 更新成功')
    } else if (canCreate) {
      const { namespace, name } = values
      if (!namespaces.includes(namespace) || (selectedNamespace && selectedNamespace !== namespace)) {
        message.error('请重新选择当前集群的命名空间')
        return
      }
      await save(() => createConfigMap(selectedCluster, { namespace, name, data }), 'ConfigMap 创建成功')
    }
  }

  const columns: ColumnsType<ConfigMap> = [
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
          {canView && <Tooltip title="查看详情">
            <Button type="link" icon={<EyeOutlined />} onClick={() => openRecord(record, 'view')} />
          </Tooltip>}
          {canEdit && canView && <Tooltip title="编辑">
            <Button type="link" icon={<EditOutlined />} onClick={() => openRecord(record, 'edit')} />
          </Tooltip>}
          {canDelete && <Popconfirm
            title="删除 ConfigMap？"
            description={`${label} / ${record.namespace} / ${record.name}`}
            onConfirm={() => save(() => deleteConfigMap(selectedCluster, record.namespace, record.name), 'ConfigMap 已删除')}
          >
            <Tooltip title="删除">
              <Button type="link" danger icon={<DeleteOutlined />} />
            </Tooltip>
          </Popconfirm>}
        </Space>
      ),
    },
  ]

  const editing = dialog?.kind === 'edit' ? dialog.item : undefined
  const binaryCount = Object.keys(editing?.binaryData ?? {}).length

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4}>ConfigMap</Title>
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
          <Button disabled={!selectedCluster || !canView} icon={<SyncOutlined />} onClick={fetchConfigMaps}>刷新</Button>
          {canCreate && <Button
            type="primary"
            disabled={!selectedCluster || !namespaces.length || (!!selectedNamespace && !namespaces.includes(selectedNamespace))}
            icon={<PlusOutlined />}
            onClick={() => { detailRequest.current++; setDialog({ kind: 'create' }) }}
          >创建</Button>}
        </Space>
      </div>

      <Card>
        <Table columns={columns} dataSource={configMaps} rowKey={(r) => `${r.namespace}/${r.name}`} loading={loading} />
      </Card>

      {((dialog?.kind === 'create' && canCreate) || (editing && canEdit && canView)) && (
        <Modal
          title={editing ? `编辑 ConfigMap · ${editing.metadata.namespace} / ${editing.metadata.name}` : '创建 ConfigMap'}
          open
          confirmLoading={saving}
          onCancel={() => { if (!saving) setDialog(null) }}
          onOk={() => form.submit()}
          okText={editing ? '保存' : '创建'}
          width={650}
        >
          <Form
            form={form}
            clearOnDestroy
            layout="vertical"
            initialValues={{ namespace: selectedNamespace || undefined, entries: configMapEntries(editing?.data) }}
            onFinish={submit}
          >
            <p>{label}</p>
            {!editing && <>
              <Form.Item name="namespace" label="命名空间" rules={[{ required: true, message: '请选择命名空间' }]}>
                <Select disabled={!!selectedNamespace} options={namespaces.map(ns => ({ label: ns, value: ns }))} />
              </Form.Item>
              <Form.Item name="name" label="名称" rules={[{ required: true, whitespace: true, message: '请输入名称' }]}>
                <Input placeholder="ConfigMap 名称" />
              </Form.Item>
              <Form.Item name="data" label="快捷输入（每行一条 key=value）" extra="等号后的空格会保留。多行内容请在下方添加独立配置项。">
                <TextArea rows={5} placeholder="key1=value1&#10;key2=value2" />
              </Form.Item>
            </>}
            {binaryCount > 0 && <p><Text type="secondary">{binaryCount} 个二进制配置项将原样保留。</Text></p>}
            <Form.List name="entries">
              {(fields, { add, remove }) => (
                <>
                  {fields.map(field => (
                    <Card key={field.key} size="small" style={{ marginBottom: 12 }}>
                      <Space.Compact style={{ width: '100%' }}>
                        <Form.Item name={[field.name, 'key']} noStyle>
                          <Input placeholder="键名" aria-label={`配置项 ${field.name + 1} 键名`} />
                        </Form.Item>
                        <Button danger onClick={() => remove(field.name)}>移除</Button>
                      </Space.Compact>
                      <Form.Item name={[field.name, 'value']} style={{ margin: '8px 0 0' }}>
                        <TextArea autoSize={{ minRows: 2, maxRows: 12 }} placeholder="值（可留空）"
                          aria-label={`配置项 ${field.name + 1} 的值`} />
                      </Form.Item>
                    </Card>
                  ))}
                  <Button type="dashed" block icon={<PlusOutlined />} onClick={() => add({ key: '', value: '' })}>添加配置项</Button>
                </>
              )}
            </Form.List>
          </Form>
        </Modal>
      )}

      {canView && dialog?.kind === 'view' && (
        <Modal
          title={`ConfigMap · ${dialog.item.metadata.name}`}
          open
          onCancel={() => setDialog(null)}
          footer={null}
          width={700}
        >
          <p>{label} / {dialog.item.metadata.namespace}</p>
          <pre style={{ background: '#f5f5f5', padding: 16, borderRadius: 8, maxHeight: 400, overflow: 'auto' }}>
            {JSON.stringify(dialog.item.data ?? {}, null, 2)}
          </pre>
        </Modal>
      )}
    </div>
  )
}
