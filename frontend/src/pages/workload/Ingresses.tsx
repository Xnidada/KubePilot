import { useCallback, useLayoutEffect, useState } from 'react'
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
  InputNumber,
} from 'antd'
import {
  PlusOutlined,
  SyncOutlined,
  DeleteOutlined,
  SearchOutlined,
  MinusCircleOutlined,
  LinkOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getIngresses, createIngress, deleteIngress, Ingress } from '../../api/resources'
import { useScopedWorkloadList } from './useScopedWorkloadList'
import { useMonitorQuery } from '../../hooks/useMonitoring'
import { useAuthStore } from '../../stores/auth'
import { clusterName } from '../apps/scope'
import { getServices } from '../../api/workload'

const { Title, Text } = Typography

const IngressManagement: React.FC = () => {
  const {
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace,
    rows: ingresses, loading, tableLocale, refresh, canView, scopeKey, isCurrent, canSelectNamespace, acceptsNamespace,
  } = useScopedWorkloadList('ingresses', getIngresses)
  const canCreate = useAuthStore(s => s.hasPermission('ingresses', 'create'))
  const canDelete = useAuthStore(s => s.hasPermission('ingresses', 'delete'))
  const canListServices = useAuthStore(s => s.hasPermission('services', 'view'))
  const [searchText, setSearchText] = useState('')
  const [createModalVisible, setCreateModalVisible] = useState(false)
  const [namespace, setNamespace] = useState<string>()
  const [form] = Form.useForm()

  useLayoutEffect(() => {
    setCreateModalVisible(false)
    setNamespace(undefined)
    setSearchText('')
  }, [scopeKey, canCreate])

  const loadServices = useCallback(async (cluster: number) => {
    const { data } = await getServices(cluster, namespace)
    return (data || []).filter(service => service.namespace === namespace)
  }, [namespace])
  const services = useMonitorQuery(
    canCreate && canListServices && createModalVisible && namespace && namespaces.includes(namespace)
      ? selectedCluster : undefined,
    loadServices, '无法读取所选命名空间的 Service',
  )

  const openCreate = () => {
    form.resetFields()
    const ns = selectedNamespace || (namespaces.length === 1 ? namespaces[0] : undefined)
    form.setFieldsValue({ namespace: ns, paths: [{ path: '/', path_type: 'Prefix', port: 80 }] })
    setNamespace(ns)
    setCreateModalVisible(true)
  }

  const changeNamespace = (ns: string) => {
    setNamespace(ns)
    const paths = form.getFieldValue('paths') || []
    form.setFieldValue('paths', paths.map((path: object) => ({ ...path, service: undefined })))
    form.setFieldValue('tls_secret', '')
  }

  const handleCreate = async (values: Parameters<typeof createIngress>[1]) => {
    if (!canCreate || !isCurrent()) return
    if (namespace !== values.namespace || !acceptsNamespace(values.namespace)) {
      message.warning('请重新选择当前集群的命名空间')
      return
    }
    if (!values.paths?.length || (canListServices && values.paths.some(path =>
      !services.data?.some(service => service.name === path.service)))) {
      message.warning('请为每条路径选择当前命名空间的 Service')
      return
    }
    try {
      await createIngress(selectedCluster, {
        namespace: values.namespace,
        name: values.name,
        class_name: values.class_name?.trim() || undefined,
        host: values.host,
        paths: values.paths || [],
        tls_secret: values.tls_secret,
      })
      if (!isCurrent()) return
      message.success('Ingress 创建成功')
      setCreateModalVisible(false)
      form.resetFields()
      void refresh()
    } catch (error) {
      console.error('Create failed:', error)
    }
  }

  const handleDelete = async (record: Ingress) => {
    if (!canDelete || !isCurrent()) return
    try {
      await deleteIngress(selectedCluster, record.namespace, record.name)
      message.success('Ingress 已删除')
      void refresh()
    } catch (error) {
      console.error('Delete failed:', error)
    }
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看 Ingress 的权限。" />

  const columns: ColumnsType<Ingress> = [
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
      title: 'Class',
      dataIndex: 'class_name',
      key: 'class_name',
      render: (v) => v || '-',
    },
    {
      title: 'Hosts',
      dataIndex: 'hosts',
      key: 'hosts',
      render: (hosts: string[]) => (
        <Space size={[0, 4]} wrap>
          {hosts.map(h => (
            <Tag key={h} icon={<LinkOutlined />}>{h}</Tag>
          ))}
        </Space>
      ),
    },
    {
      title: 'Address',
      dataIndex: 'address',
      key: 'address',
      render: (v) => v || '-',
    },
    {
      title: 'TLS',
      dataIndex: 'tls',
      key: 'tls',
      render: (tls) => tls ? <Tag color="green">是</Tag> : <Tag>否</Tag>,
    },
    {
      title: '年龄',
      dataIndex: 'age',
      key: 'age',
    },
    {
      title: '操作',
      key: 'action',
      hidden: !canDelete,
      width: 100,
      render: (_, record) => (
        <Space size="small">
          <Popconfirm title="确定删除吗？" onConfirm={() => handleDelete(record)}>
            <Tooltip title="删除">
              <Button type="link" danger icon={<DeleteOutlined />} />
            </Tooltip>
          </Popconfirm>
        </Space>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>Ingress</Title>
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
          <Button icon={<SyncOutlined />} disabled={!selectedCluster} onClick={refresh}>刷新</Button>
          {canCreate && <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}
            disabled={!canSelectNamespace}>创建</Button>}
        </Space>
      </div>

      <Card>
        <Table scroll={{ x: 'max-content' }} columns={columns} dataSource={ingresses} rowKey={(r) => `${r.namespace}/${r.name}`} loading={loading} locale={tableLocale} />
      </Card>

      {/* 创建 Modal */}
      <Modal
        title="创建 Ingress"
        open={canCreate && createModalVisible}
        okButtonProps={{ disabled: canListServices && !services.data?.length }}
        onCancel={() => { setCreateModalVisible(false); form.resetFields() }}
        onOk={() => form.submit()}
        width={700}
      >
        <Form form={form} layout="vertical" onFinish={handleCreate}>
          <Form.Item name="namespace" label="命名空间" rules={[{ required: true }]}>
            <Select
              options={namespaces.map(ns => ({ label: ns, value: ns }))}
              disabled={!!selectedNamespace}
              onChange={changeNamespace}
            />
          </Form.Item>
          {services.failed && services.notice}
          {services.data?.length === 0 && <Alert type="info" showIcon message="当前空间没有可选的 Service，请先创建服务或切换空间。" />}
          <Form.Item name="name" label="名称" rules={[{ required: true }]}>
            <Input placeholder="ingress 名称" />
          </Form.Item>
          <Form.Item name="class_name" label="Ingress Class">
            <Input placeholder="例如: nginx" />
          </Form.Item>
          <Form.Item name="host" label="域名" rules={[{ required: true }]}>
            <Input placeholder="例如: example.com" />
          </Form.Item>

          <Form.List name="paths">
            {(fields, { add, remove }) => (
              <>
                <div style={{ marginBottom: 8 }}>
                  <Text strong>路径规则</Text>
                  <Button type="link" onClick={() => add({ path: '/', path_type: 'Prefix', port: 80 })} icon={<PlusOutlined />}>添加</Button>
                </div>
                {fields.map(({ key, name, ...restField }) => (
                  <Space key={key} style={{ display: 'flex', marginBottom: 8 }} align="baseline">
                    <Form.Item {...restField} name={[name, 'path']} rules={[{ required: true, pattern: /^\//, message: '路径需以 / 开头' }]} style={{ marginBottom: 0 }}>
                      <Input placeholder="/path" style={{ width: 120 }} />
                    </Form.Item>
                    <Form.Item {...restField} name={[name, 'path_type']} style={{ marginBottom: 0 }}>
                      <Select style={{ width: 120 }}>
                        <Select.Option value="Prefix">Prefix</Select.Option>
                        <Select.Option value="Exact">Exact</Select.Option>
                        <Select.Option value="ImplementationSpecific">ImplementationSpecific</Select.Option>
                      </Select>
                    </Form.Item>
                    <Form.Item {...restField} name={[name, 'service']} rules={[{ required: true }]} style={{ marginBottom: 0 }}>
                      {canListServices ? (
                        <Select
                          placeholder="选择 Service"
                          style={{ width: 200 }}
                          loading={services.loading}
                          disabled={!namespace || !services.data?.length}
                          options={(services.data || []).map(s => ({ label: s.name, value: s.name }))}
                          showSearch
                        />
                      ) : <Input placeholder="本空间的 Service 名称" />}
                    </Form.Item>
                    <Form.Item {...restField} name={[name, 'port']} rules={[{ required: true, type: 'integer', min: 1, max: 65535 }]} style={{ marginBottom: 0 }}>
                      <InputNumber placeholder="端口" min={1} max={65535} style={{ width: 80 }} />
                    </Form.Item>
                    {fields.length > 1 && <MinusCircleOutlined onClick={() => remove(name)} />}
                  </Space>
                ))}
              </>
            )}
          </Form.List>

          <Form.Item name="tls_secret" label="TLS Secret (可选)" style={{ marginTop: 16 }}>
            <Input placeholder="TLS Secret 名称" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default IngressManagement
