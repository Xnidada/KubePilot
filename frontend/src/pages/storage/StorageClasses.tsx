import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Card, Table, Tag, Button, Space, Select, Tooltip, Modal, Form, Input, message } from 'antd'
import {
  PlusOutlined,
  SyncOutlined,
  DeleteOutlined,
  EditOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import {
  listStorageClasses,
  createStorageClass,
  updateStorageClass,
  deleteStorageClass,
  StorageClass,
} from '../../api/storage'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { useAuthStore } from '../../stores/auth'

const load = async (id: number) => (await listStorageClasses(id)).data || []

const StorageClasses: React.FC = () => {
  const scope = useMonitorScope('storageclasses')
  const selectedCluster = scope.id
  const canCreate = useAuthStore(s => s.hasPermission('storageclasses', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('storageclasses', 'edit'))
  const canDelete = useAuthStore(s => s.hasPermission('storageclasses', 'delete'))
  const { data: storageClasses, loading, refresh, notice } = useMonitorQuery(selectedCluster, load, '无法读取 StorageClass 列表')
  const target = useMemo(() => ({ selectedCluster, canCreate, canEdit, canDelete }), [selectedCluster, canCreate, canEdit, canDelete])
  const current = useRef<typeof target>()
  const confirmation = useRef<{ destroy: () => void }>()
  const [modalVisible, setModalVisible] = useState(false)
  const [editingSC, setEditingSC] = useState<StorageClass | null>(null)
  const [form] = Form.useForm()

  useLayoutEffect(() => {
    current.current = target
    setModalVisible(false)
    setEditingSC(null)
    return () => {
      current.current = undefined
      confirmation.current?.destroy()
    }
  }, [target])

  const handleDelete = (record: StorageClass) => {
    if (!canDelete || !selectedCluster) return
    confirmation.current = Modal.confirm({
      title: '确认删除 StorageClass？',
      content: `${scope.cluster?.display_name || scope.cluster?.name} / ${record.name}`,
      okType: 'danger',
      okText: '确认删除',
      cancelText: '取消',
      onOk: async () => {
        if (current.current !== target) return
        try {
          await deleteStorageClass(selectedCluster, record.name)
          if (current.current !== target) return
          message.success('删除成功')
          refresh()
        } catch (error) {
          console.error('Delete failed:', error)
        }
      },
    })
  }

  const handleEdit = (record: StorageClass) => {
    setEditingSC(record)
    form.setFieldsValue({
      name: record.name,
      provisioner: record.provisioner,
      reclaim_policy: record.reclaim_policy,
      volume_binding_mode: record.volume_binding_mode,
    })
    setModalVisible(true)
  }

  const handleCreate = () => {
    setEditingSC(null)
    form.resetFields()
    form.setFieldsValue({ reclaim_policy: 'Delete', volume_binding_mode: 'Immediate' })
    setModalVisible(true)
  }

  const handleSubmit = async (values: any) => {
    if (!selectedCluster || current.current !== target || !(editingSC ? canEdit : canCreate)) return
    try {
      if (editingSC) {
        await updateStorageClass(selectedCluster, editingSC.name, {
          provisioner: values.provisioner,
          reclaim_policy: values.reclaim_policy,
          volume_binding_mode: values.volume_binding_mode,
        })
        message.success('更新成功')
      } else {
        await createStorageClass(selectedCluster, {
          name: values.name,
          provisioner: values.provisioner,
          reclaim_policy: values.reclaim_policy,
          volume_binding_mode: values.volume_binding_mode,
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

  const columns: ColumnsType<StorageClass> = [
    {
      title: '名称',
      dataIndex: 'name',
      key: 'name',
    },
    {
      title: 'Provisioner',
      dataIndex: 'provisioner',
      key: 'provisioner',
    },
    {
      title: '回收策略',
      dataIndex: 'reclaim_policy',
      key: 'reclaim_policy',
      render: (policy) => (
        <Tag color={policy === 'Delete' ? 'error' : 'processing'}>{policy}</Tag>
      ),
    },
    {
      title: '绑定模式',
      dataIndex: 'volume_binding_mode',
      key: 'volume_binding_mode',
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

  const header = scope.header('StorageClass', (
    <>
      <Button icon={<SyncOutlined />} onClick={refresh} loading={loading}>刷新</Button>
      {canCreate && <Button type="primary" icon={<PlusOutlined />} disabled={!storageClasses} onClick={handleCreate}>创建</Button>}
    </>
  ))
  if (!storageClasses) return <>{header}{notice}</>
  return (
    <div>
      {header}
      <Card>
        <Table scroll={{ x: 'max-content' }} columns={columns} dataSource={storageClasses} rowKey="name" loading={loading} />
      </Card>

      <Modal
        title={editingSC ? '编辑 StorageClass' : '创建 StorageClass'}
        open={modalVisible && (editingSC ? canEdit : canCreate)}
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
            rules={[{ required: !editingSC, message: '请输入名称' }]}
          >
            <Input placeholder="请输入 StorageClass 名称" disabled={!!editingSC} />
          </Form.Item>
          <Form.Item
            name="provisioner"
            label="Provisioner"
            rules={[{ required: true, message: '请输入 Provisioner' }]}
          >
            <Input placeholder="例如: kubernetes.io/aws-ebs, kubernetes.io/no-provisioner" />
          </Form.Item>
          <Form.Item name="reclaim_policy" label="回收策略" initialValue="Delete">
            <Select
              options={[
                { label: 'Delete', value: 'Delete' },
                { label: 'Retain', value: 'Retain' },
              ]}
            />
          </Form.Item>
          <Form.Item name="volume_binding_mode" label="绑定模式" initialValue="Immediate">
            <Select
              options={[
                { label: 'Immediate', value: 'Immediate' },
                { label: 'WaitForFirstConsumer', value: 'WaitForFirstConsumer' },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default StorageClasses
