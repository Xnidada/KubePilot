import { useLayoutEffect, useState } from 'react'
import { Alert, Card, Table, Tag, Button, Space, Typography, Select, message, Popconfirm, Modal, Form, Input } from 'antd'
import { PlusOutlined, SyncOutlined, DeleteOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useScopedWorkloadList } from './useScopedWorkloadList'
import { useAuthStore } from '../../stores/auth'
import { clusterName } from '../apps/scope'
import { get, post, del } from '../../api/request'

const { Title } = Typography

interface NetworkPolicy {
  name: string
  namespace: string
  pods: string[]
  policy_types: string[]
  age: string
}

const loadPolicies = (id: number, namespace?: string) =>
  get<{ data: NetworkPolicy[] }>(`/clusters/${id}/workloads/networkpolicies`, {
    params: namespace ? { ns: namespace } : {},
  })

const NetworkPolicies: React.FC = () => {
  const {
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace,
    rows: policies, loading, tableLocale, refresh, canView, scopeKey, isCurrent, canSelectNamespace, acceptsNamespace,
  } = useScopedWorkloadList('networkpolicies', loadPolicies)
  const canCreate = useAuthStore(s => s.hasPermission('networkpolicies', 'create'))
  const canDelete = useAuthStore(s => s.hasPermission('networkpolicies', 'delete'))
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [form] = Form.useForm()

  useLayoutEffect(() => { setCreateModalVisible(false) }, [scopeKey, canCreate])

  const openCreate = () => {
    form.resetFields()
    form.setFieldValue('namespace', selectedNamespace || (namespaces.length === 1 ? namespaces[0] : undefined))
    setCreateModalVisible(true)
  }

  const handleCreate = async (values: { name: string; namespace: string; app_label: string; policy_types: string[] }) => {
    if (!canCreate || !isCurrent()) return
    if (!acceptsNamespace(values.namespace)) {
      message.warning('请重新选择当前集群的命名空间')
      return
    }
    try {
      await post(`/clusters/${selectedCluster}/workloads/networkpolicies`, {
        name: values.name,
        namespace: values.namespace,
        pod_selector: { app: values.app_label },
        policy_types: values.policy_types,
      }, { params: { ns: values.namespace } })
      if (!isCurrent()) return
      message.success('NetworkPolicy 创建成功')
      setCreateModalVisible(false)
      form.resetFields()
      void refresh()
    } catch (e) { message.error('创建失败') }
  }

  const handleDelete = async (record: NetworkPolicy) => {
    if (!canDelete || !isCurrent()) return
    try {
      await del(`/clusters/${selectedCluster}/workloads/networkpolicies/${record.namespace}/${record.name}`)
      message.success('删除成功')
      void refresh()
    } catch (e) { console.error(e) }
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看网络策略的权限。" />

  const columns: ColumnsType<NetworkPolicy> = [
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    {
      title: 'Pod 选择器', key: 'pods',
      render: (_, r) => r.pods?.map(p => <Tag key={p}>{p}</Tag>) || '-'
    },
    {
      title: '策略类型', key: 'types',
      render: (_, r) => r.policy_types?.map(t => <Tag color="blue" key={t}>{t}</Tag>)
    },
    { title: '年龄', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action', width: 80, hidden: !canDelete,
      render: (_, record) => (
        <Popconfirm title="确定删除？" onConfirm={() => handleDelete(record)}>
          <Button type="link" danger icon={<DeleteOutlined />} />
        </Popconfirm>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>NetworkPolicy</Title>
        <Space wrap>
          <Select value={selectedCluster || undefined} placeholder="选择集群" onChange={setSelectedCluster} style={{ width: 200 }}
            options={clusters.map(c => ({ label: clusterName(c), value: c.id }))} />
          <Select value={selectedNamespace || undefined} onChange={setSelectedNamespace} style={{ width: 150 }}
            placeholder="所有命名空间" allowClear
            options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          <Button icon={<SyncOutlined />} disabled={!selectedCluster} onClick={refresh}>刷新</Button>
          {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}
            disabled={!canSelectNamespace}>
            创建
          </Button>}
        </Space>
      </div>

      <Card>
        <Table scroll={{ x: 'max-content' }} columns={columns} dataSource={policies} rowKey={(r) => `${r.namespace}/${r.name}`} loading={loading} locale={tableLocale} />
      </Card>

      <Modal title="创建 NetworkPolicy" open={canCreate && createModalVisible}
        onCancel={() => { setCreateModalVisible(false); form.resetFields() }}
        onOk={() => form.submit()} width={600}>
        <Form form={form} layout="vertical" onFinish={handleCreate}>
          <Alert type="warning" showIcon message="此表单不添加放行规则。策略生效后，所选 Pod 对应方向的流量可能中断，请核对范围。" />
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input placeholder="NetworkPolicy 名称" />
          </Form.Item>
          <Form.Item name="namespace" label="命名空间" rules={[{ required: true }]}>
            <Select disabled={!!selectedNamespace} options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          </Form.Item>
          <Form.Item name="app_label" label="Pod 标签 (app)" rules={[{ required: true }]}>
            <Input placeholder="例如: nginx" />
          </Form.Item>
          <Form.Item name="policy_types" label="策略类型" rules={[{ required: true }]}>
            <Select mode="multiple" options={[
              { label: 'Ingress', value: 'Ingress' },
              { label: 'Egress', value: 'Egress' },
            ]} />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default NetworkPolicies
