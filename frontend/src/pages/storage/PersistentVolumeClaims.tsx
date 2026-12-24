import { useRef, useLayoutEffect, useState } from 'react'
import {
  Alert,
  Card,
  Table,
  Tag,
  Button,
  Space,
  Typography,
  Select,
  Tooltip,
  Modal,
  Form,
  Input,
  message,
} from 'antd'
import { PlusOutlined, SyncOutlined, DeleteOutlined, EditOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getPVCs, getPVCUsage, createPVC, updatePVC, deletePVC } from '../../api/storage'
import type { CreatePVCRequest, PVC, PVCReference, PVCUsage } from '../../api/storage'
import { useScopedWorkloadList } from '../workload/useScopedWorkloadList'
import { useAuthStore } from '../../stores/auth'
import { clusterName } from '../apps/scope'

const { Title } = Typography

const accessModes = [
  { value: 'ReadWriteOnce', label: '单节点读写' },
  { value: 'ReadWriteOncePod', label: '单个实例读写' },
  { value: 'ReadOnlyMany', label: '多节点只读' },
  { value: 'ReadWriteMany', label: '多节点读写' },
]
const modeList = (modes = '') =>
  modes
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)
const storageClassHelp = '未指定存储类，可能使用管理员预先创建的静态卷。请核对绑定的 PV 和回收策略。'

const referenceStatus: Record<string, string> = {
  Active: '已就绪',
  Running: '运行中',
  Stopped: '已暂停（0 个实例）',
  RolloutPaused: '发布已暂停',
  NotReady: '未就绪',
  Updating: '更新中',
  Pending: '等待中',
  Suspended: '已暂停',
  Scheduled: '已启用调度',
  Terminating: '正在删除',
  Succeeded: '已完成',
  Complete: '已完成',
  Failed: '失败',
  Unknown: '状态未知',
}

const referenceColumns: ColumnsType<PVCReference> = [
  {
    title: '引用来源',
    render: (_, item) => (
      <>
        <Typography.Text type="secondary">
          {item.kind === 'Pod' ? '实例' : '模板'} · {item.kind}
        </Typography.Text>
        <div style={{ overflowWrap: 'anywhere' }}>{item.name}</div>
        {item.by_name && <Typography.Text type="warning">卷名匹配模板，可能引用</Typography.Text>}
      </>
    ),
  },
  {
    title: '状态',
    width: 148,
    render: (_, item) => referenceStatus[item.status] || item.status || '状态未知',
  },
  {
    title: '容器与挂载路径',
    render: (_, item) =>
      item.mounts.length ? (
        <Space direction="vertical" size={4}>
          {item.mounts.map((mount, i) => (
            <div key={i} style={{ overflowWrap: 'anywhere' }}>
              <Tag color={mount.read_only ? 'blue' : 'orange'}>{mount.read_only ? '只读' : '读写'}</Tag>
              {mount.container} <Typography.Text code>{mount.path}</Typography.Text>
            </div>
          ))}
        </Space>
      ) : (
        '已声明卷，未配置容器挂载'
      ),
  },
]

function UsageDetails({ data }: { data: PVCUsage }) {
  return (
    <>
      {!data.complete && (
        <Alert
          showIcon
          type="warning"
          message="部分资源无查看权限或查询失败，使用关系不完整。请勿据此判断卷已空闲。"
        />
      )}
      {data.references.length ? (
        <>
          <Typography.Paragraph style={{ marginTop: 12 }}>
            模板说明应用如何使用卷，实例显示现有 Pod
            的挂载配置。同一应用可能有多条记录，读写模式不代表当前正在读写。
          </Typography.Paragraph>
          <Table
            size="small"
            columns={referenceColumns}
            dataSource={data.references}
            rowKey={(item) => `${item.kind}/${item.name}`}
            scroll={{ x: 620 }}
            pagination={{ pageSize: 6, hideOnSinglePage: true }}
          />
        </>
      ) : (
        <Typography.Paragraph style={{ marginTop: 12 }}>
          {data.complete
            ? '当前未查到实例或工作负载模板引用此卷。'
            : '在可查看的结果中未查到引用，实际使用情况未知。'}
        </Typography.Paragraph>
      )}
      <Typography.Text type="secondary">
        卷中可能仍有数据。复用前请核对归属，多个应用同时写入可能损坏数据。删除前请确认备份和回收策略。
      </Typography.Text>
    </>
  )
}

const PersistentVolumeClaims: React.FC = () => {
  const {
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace, label,
    rows: pvcs, loading, tableLocale, refresh, canView, scopeKey, isCurrent, canSelectNamespace, acceptsNamespace,
  } = useScopedWorkloadList('pvcs', getPVCs)
  const canCreate = useAuthStore(s => s.hasPermission('pvcs', 'create'))
  const canEdit = useAuthStore(s => s.hasPermission('pvcs', 'edit'))
  const canDelete = useAuthStore(s => s.hasPermission('pvcs', 'delete'))
  const confirmation = useRef<{ destroy: () => void }>()
  const usageRequest = useRef<AbortController>()
  const [usage, setUsage] = useState<{ claim: PVC; data?: PVCUsage; error?: string }>()

  const [modalVisible, setModalVisible] = useState(false)
  const [editingPVC, setEditingPVC] = useState<PVC | null>(null)
  const [form] = Form.useForm()

  useLayoutEffect(() => {
    setUsage(undefined)
    setModalVisible(false)
    setEditingPVC(null)
    return () => {
      usageRequest.current?.abort()
      confirmation.current?.destroy()
    }
  }, [scopeKey, canCreate, canEdit, canDelete])

  const showUsage = async (claim: PVC) => {
    if (!isCurrent() || !canView) return
    usageRequest.current?.abort()
    const request = new AbortController()
    usageRequest.current = request
    setUsage({ claim })
    try {
      const { data } = await getPVCUsage(selectedCluster, claim.namespace, claim.name, request.signal)
      if (request.signal.aborted) return
      if (!claim.uid || data.uid !== claim.uid) {
        setUsage({ claim, error: '同名数据卷已变化，请关闭并刷新列表后重新查看。' })
        return
      }
      setUsage({ claim, data })
    } catch {
      if (!request.signal.aborted)
        setUsage({ claim, error: '无法读取使用关系，实际使用情况未知。请刷新后重试。' })
    }
  }

  const closeUsage = () => {
    usageRequest.current?.abort()
    setUsage(undefined)
  }

  const handleDelete = (record: PVC) => {
    if (!canDelete || !isCurrent()) return
    let confirmed = ''
    const expected = record.namespace + '/' + record.name
    confirmation.current = Modal.confirm({
      title: '确认删除数据卷？',
      okType: 'danger',
      okText: '确认删除数据卷',
      cancelText: '取消',
      content: (
        <>
          <p>
            {label} / {expected} · {record.capacity}
          </p>
          <p>
            存储类型 {record.storage_class || '未指定'}。若实际回收策略为
            Delete，底层文件也可能永久删除。请确认备份，并输入 {expected}。
          </p>
          <Input
            autoComplete="off"
            aria-label="输入完整卷名"
            onChange={(e) => {
              confirmed = e.target.value
            }}
          />
        </>
      ),
      onOk: async () => {
        if (!isCurrent()) return
        if (confirmed !== expected) {
          message.warning('卷名不匹配，已停止操作')
          return Promise.reject()
        }
        await deletePVC(selectedCluster, record.namespace, record.name, record.uid, confirmed)
        message.info('已提交删除，请等待卷释放并核对回收状态')
        void refresh()
      },
    })
  }

  const handleEdit = (record: PVC) => {
    setEditingPVC(record)
    form.setFieldsValue({
      namespace: record.namespace,
      name: record.name,
      capacity: record.capacity,
      access_modes: modeList(record.access_modes),
      storage_class: record.storage_class,
    })
    setModalVisible(true)
  }

  const handleCreate = () => {
    setEditingPVC(null)
    form.resetFields()
    form.setFieldsValue({
      namespace: selectedNamespace || (namespaces.length === 1 ? namespaces[0] : undefined),
      access_modes: ['ReadWriteOnce'],
      capacity: '5Gi',
    })
    setModalVisible(true)
  }

  const handleSubmit = async (values: CreatePVCRequest) => {
    if (!isCurrent() || !(editingPVC ? canEdit : canCreate)) return
    if (!editingPVC && !acceptsNamespace(values.namespace)) {
      message.warning('请重新选择当前集群的命名空间')
      return
    }
    try {
      if (editingPVC) {
        await updatePVC(selectedCluster, editingPVC.namespace, editingPVC.name, {
          capacity: values.capacity,
          access_modes: values.access_modes,
          storage_class: values.storage_class,
        })
        message.success('更新成功')
      } else {
        await createPVC(selectedCluster, values)
        message.success('创建成功')
      }
      if (!isCurrent()) return
      setModalVisible(false)
      form.resetFields()
      void refresh()
    } catch (error) {
      console.error('Operation failed:', error)
    }
  }

  const getStatusTag = (status: string) => {
    const statusMap: Record<string, { color: string; label: string }> = {
      Bound: { color: 'success', label: '已绑定' },
      Pending: { color: 'processing', label: '等待绑定' },
      Lost: { color: 'error', label: '绑定丢失' },
    }
    const config = statusMap[status]
    return <Tag color={config?.color}>{config ? `${config.label} · ${status}` : status || '未知'}</Tag>
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看数据卷的权限。" />

  const columns: ColumnsType<PVC> = [
    {
      title: '名称',
      dataIndex: 'name',
      key: 'name',
    },
    {
      title: '命名空间',
      dataIndex: 'namespace',
      key: 'namespace',
    },
    {
      title: '绑定状态',
      dataIndex: 'status',
      key: 'status',
      render: (status) => getStatusTag(status),
    },
    {
      title: '绑定 PV',
      dataIndex: 'volume',
      key: 'volume',
      render: (vol) => vol || '-',
    },
    {
      title: '容量',
      dataIndex: 'capacity',
      key: 'capacity',
      render: (value) => value || '未知',
    },
    {
      title: '访问模式',
      dataIndex: 'access_modes',
      key: 'access_modes',
      render: (modes: string) => (
        <Tooltip title={modes}>
          <span>
            {modeList(modes)
              .map((m) => accessModes.find((item) => item.value === m)?.label || m)
              .join('、') || '未知'}
          </span>
        </Tooltip>
      ),
    },
    {
      title: '存储类型',
      dataIndex: 'storage_class',
      key: 'storage_class',
      render: (sc) =>
        sc || (
          <Tooltip title={storageClassHelp}>
            <Typography.Text type="secondary">未指定（可能为静态卷）</Typography.Text>
          </Tooltip>
        ),
    },
    {
      title: '创建时长',
      dataIndex: 'age',
      key: 'age',
    },
    {
      title: '操作',
      key: 'action',
      width: 200,
      fixed: 'right',
      render: (_, record) => (
        <Space size="small">
          <Button type="link" size="small" onClick={() => showUsage(record)}>
            查看使用关系
          </Button>
          {canEdit && <Tooltip title="编辑">
            <Button
              type="link"
              size="small"
              aria-label="编辑数据卷"
              icon={<EditOutlined />}
              onClick={() => handleEdit(record)}
            />
          </Tooltip>}
          {canDelete && <Tooltip title="删除">
            <Button
              type="link"
              size="small"
              danger
              aria-label="删除数据卷"
              icon={<DeleteOutlined />}
              onClick={() => handleDelete(record)}
            />
          </Tooltip>}
        </Space>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>数据卷（PVC）</Title>
        <Space wrap>
          <Select
            value={selectedCluster || undefined}
            onChange={setSelectedCluster}
            style={{ width: 200 }}
            placeholder="选择集群"
            options={clusters.map((c) => ({ label: clusterName(c), value: c.id }))}
          />
          <Select
            value={selectedNamespace || undefined}
            onChange={setSelectedNamespace}
            style={{ width: 150 }}
            placeholder="选择命名空间"
            allowClear
            options={namespaces.map((ns) => ({ label: ns, value: ns }))}
          />
          <Button icon={<SyncOutlined />} disabled={!selectedCluster} onClick={refresh}>
            刷新
          </Button>
          {canCreate && (
            <Button type="primary" icon={<PlusOutlined />} onClick={handleCreate}
              disabled={!canSelectNamespace}>
              创建
            </Button>
          )}
        </Space>
      </div>

      <Card>
        <Typography.Paragraph>
          “已绑定（Bound）”只表示已分配存储空间。复用或删除前请查看使用关系，暂停的应用也可能依赖此卷。
        </Typography.Paragraph>
        <Table
          columns={columns}
          dataSource={pvcs}
          rowKey={(r) => `${r.namespace}/${r.name}`}
          loading={loading}
          locale={tableLocale}
          scroll={{ x: 1100 }}
        />
      </Card>

      <Modal
        title="数据卷使用关系"
        open={!!usage}
        width={800}
        onCancel={closeUsage}
        footer={[
          <Button
            key="refresh"
            disabled={!usage?.data && !usage?.error}
            onClick={() => usage && showUsage(usage.claim)}
          >
            刷新关系
          </Button>,
          <Button key="close" type="primary" onClick={closeUsage}>
            关闭
          </Button>,
        ]}
      >
        {usage && (
          <>
            <Typography.Paragraph strong style={{ overflowWrap: 'anywhere' }}>
              {label} / {usage.claim.namespace} / {usage.claim.name}
            </Typography.Paragraph>
            {usage.error ? (
              <Alert type="warning" showIcon message={usage.error} />
            ) : usage.data ? (
              <UsageDetails data={usage.data} />
            ) : (
              '正在核对实例和工作负载模板…'
            )}
          </>
        )}
      </Modal>

      <Modal
        title={editingPVC ? '编辑数据卷（PVC）' : '创建数据卷（PVC）'}
        open={modalVisible && (editingPVC ? canEdit : canCreate)}
        onCancel={() => {
          setModalVisible(false)
          form.resetFields()
        }}
        onOk={() => form.submit()}
        okText={editingPVC ? '保存' : '创建'}
        cancelText="取消"
        width={600}
      >
        <Form form={form} layout="vertical" onFinish={handleSubmit}>
          <Form.Item
            name="namespace"
            label="命名空间"
            rules={[{ required: !editingPVC, message: '请选择命名空间' }]}
          >
            <Select
              placeholder="选择命名空间"
              disabled={!!editingPVC || !!selectedNamespace}
              options={namespaces.map((ns) => ({ label: ns, value: ns }))}
            />
          </Form.Item>
          <Form.Item name="name" label="名称" rules={[{ required: !editingPVC, message: '请输入名称' }]}>
            <Input placeholder="请输入 PVC 名称" disabled={!!editingPVC} />
          </Form.Item>
          <Form.Item name="capacity" label="容量" rules={[{ required: !editingPVC, message: '请输入容量' }]}>
            <Input placeholder="例如 10Gi" />
          </Form.Item>
          <Form.Item
            name="access_modes"
            label="访问模式"
            extra="单节点读写允许同一节点上的多个实例使用。若只允许一个实例，请先确认存储驱动支持单实例读写。"
            rules={[
              { required: !editingPVC, message: '请选择访问模式' },
              {
                validator: (_, modes: string[] = []) =>
                  modes.includes('ReadWriteOncePod') && modes.length > 1
                    ? Promise.reject(new Error('单个实例读写不能与其他访问模式同时选择'))
                    : Promise.resolve(),
              },
            ]}
          >
            <Select
              mode="multiple"
              placeholder="请选择访问模式"
              options={accessModes.map((m) => ({ value: m.value, label: `${m.label}（${m.value}）` }))}
            />
          </Form.Item>
          <Form.Item
            name="storage_class"
            label="存储类型（StorageClass）"
            extra={
              editingPVC
                ? undefined
                : '留空时集群可能分配默认存储类。若没有默认存储类或匹配的静态卷，数据卷可能一直等待绑定。'
            }
          >
            <Input placeholder={editingPVC ? '未指定' : '填写存储类名称（可选）'} />
          </Form.Item>
          {!editingPVC && (
            <Form.Item
              name="volume_name"
              label="绑定 PV 名称"
              extra="仅在管理员已准备好匹配的持久卷（PV）时填写。"
            >
              <Input placeholder="指定要绑定的 PV（可选）" />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </div>
  )
}

export default PersistentVolumeClaims
