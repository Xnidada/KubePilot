import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Card, Table, Tag, Button, Space, Select, Tooltip, Modal, Form, Input, message } from 'antd'
import {
  PlusOutlined,
  SyncOutlined,
  DeleteOutlined,
  EditOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getPVs, createPV, updatePV, deletePV, PV } from '../../api/storage'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { useAuthStore } from '../../stores/auth'

const load = async (id: number) => (await getPVs(id)).data || []

const PersistentVolumes: React.FC = () => {
  const scope = useMonitorScope('pvs')
  const selectedCluster = scope.id
  const canCreate = useAuthStore(s => s.hasPermission('pvs', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('pvs', 'edit'))
  const canDelete = useAuthStore(s => s.hasPermission('pvs', 'delete'))
  const { data: pvs, loading, refresh, notice } = useMonitorQuery(selectedCluster, load, '无法读取 PV 列表')
  const target = useMemo(() => ({ selectedCluster, canCreate, canEdit, canDelete }), [selectedCluster, canCreate, canEdit, canDelete])
  const current = useRef<typeof target>()
  const confirmation = useRef<{ destroy: () => void }>()
  const [modalVisible, setModalVisible] = useState(false)
  const [editingPV, setEditingPV] = useState<PV | null>(null)
  const [form] = Form.useForm()

  useLayoutEffect(() => {
    current.current = target
    setModalVisible(false)
    setEditingPV(null)
    return () => {
      current.current = undefined
      confirmation.current?.destroy()
    }
  }, [target])

  const handleDelete = (record: PV) => {
    if (!canDelete || !selectedCluster) return
    confirmation.current = Modal.confirm({
      title: '确认删除 PV？',
      content: `${scope.cluster?.display_name || scope.cluster?.name} / ${record.name}。请先核对绑定关系、回收策略和备份。`,
      okType: 'danger',
      okText: '确认删除',
      cancelText: '取消',
      onOk: async () => {
        if (current.current !== target) return
        try {
          await deletePV(selectedCluster, record.name)
          if (current.current !== target) return
          message.success('删除成功')
          refresh()
        } catch (error) {
          console.error('Delete failed:', error)
        }
      },
    })
  }

  const handleEdit = (record: PV) => {
    setEditingPV(record)
    form.setFieldsValue({
      name: record.name,
      capacity: record.capacity,
      access_modes: record.access_modes,
      reclaim_policy: record.reclaim_policy,
      storage_class: record.storage_class,
    })
    setModalVisible(true)
  }

  const handleCreate = () => {
    setEditingPV(null)
    form.resetFields()
    setModalVisible(true)
  }

  const handleSubmit = async (values: any) => {
    if (!selectedCluster || current.current !== target || !(editingPV ? canEdit : canCreate)) return
    try {
      if (editingPV) {
        await updatePV(selectedCluster, editingPV.name, {
          capacity: values.capacity,
          access_modes: values.access_modes ? values.access_modes.split(',').map((m: string) => m.trim()) : undefined,
          reclaim_policy: values.reclaim_policy,
          storage_class: values.storage_class,
        })
        message.success('更新成功')
      } else {
        await createPV(selectedCluster, {
          name: values.name,
          capacity: values.capacity,
          access_modes: values.access_modes.split(',').map((m: string) => m.trim()),
          reclaim_policy: values.reclaim_policy || 'Retain',
          storage_class: values.storage_class,
          host_path: values.host_path,
        })
        message.success('创建成功')
      }
      if (current.current !== target) return
      setModalVisible(false)
      form.resetFields()
      refresh()
    } catch (error) {
      console.error('Operation failed:', error)
    }
  }

  const getStatusTag = (status: string) => {
    const statusMap: Record<string, { color: string }> = {
      Available: { color: 'success' },
      Bound: { color: 'processing' },
      Released: { color: 'warning' },
      Failed: { color: 'error' },
    }
    const config = statusMap[status] || { color: 'default' }
    return <Tag color={config.color}>{status}</Tag>
  }

  const columns: ColumnsType<PV> = [
    {
      title: '名称',
      dataIndex: 'name',
      key: 'name',
    },
    {
      title: '容量',
      dataIndex: 'capacity',
      key: 'capacity',
    },
    {
      title: '访问模式',
      dataIndex: 'access_modes',
      key: 'access_modes',
    },
    {
      title: '回收策略',
      dataIndex: 'reclaim_policy',
      key: 'reclaim_policy',
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (status) => getStatusTag(status),
    },
    {
      title: '绑定 PVC',
      dataIndex: 'claim',
      key: 'claim',
      render: (claim) => claim || '-',
    },
    {
      title: 'StorageClass',
      dataIndex: 'storage_class',
      key: 'storage_class',
      render: (sc) => sc || '-',
    },
    {
      title: '年龄',
      dataIndex: 'age',
      key: 'age',
    },
    {
      title: '操作',
      key: 'action',
      hidden: !canEdit && !canDelete,
      width: 120,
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

  const header = scope.header('PersistentVolume (PV)', (
    <>
      <Button icon={<SyncOutlined />} onClick={refresh} loading={loading}>刷新</Button>
      {canCreate && <Button type="primary" icon={<PlusOutlined />} disabled={!pvs} onClick={handleCreate}>创建</Button>}
    </>
  ))
  if (!pvs) return <>{header}{notice}</>
  return (
    <div>
      {header}
      <Card>
        <Table scroll={{ x: 'max-content' }} columns={columns} dataSource={pvs} rowKey="name" loading={loading} />
      </Card>

      <Modal
        title={editingPV ? '编辑 PersistentVolume' : '创建 PersistentVolume'}
        open={modalVisible && (editingPV ? canEdit : canCreate)}
        onCancel={() => {
          setModalVisible(false)
          form.resetFields()
        }}
        onOk={() => form.submit()}
        width={600}
      >
        <Form form={form} layout="vertical" onFinish={handleSubmit}>
          <Form.Item
            name="name"
            label="名称"
            rules={[{ required: !editingPV, message: '请输入名称' }]}
          >
            <Input placeholder="请输入 PV 名称" disabled={!!editingPV} />
          </Form.Item>
          <Form.Item
            name="capacity"
            label="容量"
            rules={[{ required: !editingPV, message: '请输入容量' }]}
          >
            <Input placeholder="例如: 10Gi" />
          </Form.Item>
          <Form.Item
            name="access_modes"
            label="访问模式"
            rules={[{ required: !editingPV, message: '请输入访问模式' }]}
          >
            <Input placeholder="例如: ReadWriteOnce,ReadOnlyMany" />
          </Form.Item>
          <Form.Item name="reclaim_policy" label="回收策略" initialValue="Retain">
            <Select
              options={[
                { label: 'Retain', value: 'Retain' },
                { label: 'Delete', value: 'Delete' },
                { label: 'Recycle', value: 'Recycle' },
              ]}
            />
          </Form.Item>
          <Form.Item name="storage_class" label="StorageClass">
            <Input placeholder="请输入 StorageClass 名称" />
          </Form.Item>
          {!editingPV && (
            <Form.Item name="host_path" label="HostPath" rules={[{ required: true, pattern: /^\//, message: '请输入节点上的绝对路径' }]}>
              <Input placeholder="例如: /data/pv" />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </div>
  )
}

export default PersistentVolumes
