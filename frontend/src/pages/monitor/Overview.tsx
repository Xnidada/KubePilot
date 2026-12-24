import { useCallback } from 'react'
import { Card, Row, Col, Statistic, Alert, Button, Table, Tag, Badge, Spin } from 'antd'
import {
  AlertOutlined,
  CheckCircleOutlined,
  ArrowUpOutlined,
  CloudServerOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getClusterInfo } from '../../api/cluster'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { useAuthStore } from '../../stores/auth'
import { getEvents, Event, getNodes, Node } from '../../api/workload'

const clusterSummary = async (id: number) => (await getClusterInfo(id)).data
const clusterNodes = async (id: number) => (await getNodes(id)).data || []

const MonitorOverview: React.FC = () => {
  const scope = useMonitorScope('events', 'events')
  const canReadInfo = useAuthStore(s => s.hasPermission('clusters'))
  const canReadNodes = useAuthStore(s => s.hasPermission('nodes'))
  const info = useMonitorQuery(scope.wide && canReadInfo ? scope.id : undefined, clusterSummary, '无法读取集群信息')
  const nodes = useMonitorQuery(scope.wide && canReadNodes ? scope.id : undefined, clusterNodes, '无法读取节点列表')
  const loadEvents = useCallback(async (id: number) =>
    (await getEvents(id, scope.namespace)).data || [], [scope.namespace])
  const events = useMonitorQuery(scope.loadingSpaces ? undefined : scope.id, loadEvents, '无法读取事件')
  const busy = scope.loadingSpaces || events.loading || info.loading || nodes.loading
  const refresh = () => {
    events.refresh()
    info.refresh()
    nodes.refresh()
  }

  const getEventTypeTag = (type: string) => {
    return type === 'Warning' ? (
      <Tag color="warning">Warning</Tag>
    ) : (
      <Tag color="processing">Normal</Tag>
    )
  }

  const nodeColumns: ColumnsType<Node> = [
    {
      title: '节点名称',
      dataIndex: 'name',
      key: 'name',
    },
    {
      title: 'IP',
      dataIndex: 'ip',
      key: 'ip',
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (status) => (
        <Badge
          status={status === 'Ready' ? 'success' : 'error'}
          text={status}
        />
      ),
    },
    {
      title: '角色',
      dataIndex: 'roles',
      key: 'roles',
    },
    {
      title: 'CPU',
      dataIndex: 'cpu_capacity',
      key: 'cpu_capacity',
    },
    {
      title: '内存',
      dataIndex: 'mem_capacity',
      key: 'mem_capacity',
    },
    {
      title: '容器运行时',
      dataIndex: 'container_rt',
      key: 'container_rt',
      ellipsis: true,
    },
    {
      title: 'Kubelet',
      dataIndex: 'kubelet_ver',
      key: 'kubelet_ver',
    },
  ]

  const eventColumns: ColumnsType<Event> = [
    {
      title: '类型',
      dataIndex: 'type',
      key: 'type',
      render: (type) => getEventTypeTag(type),
    },
    {
      title: '原因',
      dataIndex: 'reason',
      key: 'reason',
    },
    {
      title: '对象',
      dataIndex: 'object',
      key: 'object',
      ellipsis: true,
    },
    {
      title: '命名空间',
      dataIndex: 'namespace',
      key: 'namespace',
    },
    {
      title: '消息',
      dataIndex: 'message',
      key: 'message',
      ellipsis: true,
    },
    {
      title: '时间',
      dataIndex: 'age',
      key: 'age',
    },
  ]

  const readyNodes = nodes.data?.filter(n => n.status === 'Ready').length
  const warnings = events.data?.filter(e => e.type === 'Warning').length
  const header = scope.header('监控告警', <Button onClick={refresh} loading={busy}>刷新</Button>)
  if (!scope.id) return header

  return (
    <div>
      {header}
      {!scope.wide && (
        <Alert type="info" showIcon message="仅显示已授权空间的事件。查看节点和集群容量需要集群级授权。" />
      )}
      {busy && <Spin />}
      {info.failed && info.notice}
      {nodes.failed && nodes.notice}
      {events.failed && events.notice}
      <Row gutter={[24, 24]} style={{ marginTop: 16 }}>
        {info.data && (
          <Col xs={24} sm={12} lg={6}>
            <Card><Statistic title="节点总数" value={info.data.node_count} prefix={<CloudServerOutlined />} /></Card>
          </Col>
        )}
        {nodes.data && (
          <Col xs={24} sm={12} lg={6}>
            <Card><Statistic title="健康节点" value={readyNodes} suffix={`/ ${nodes.data.length}`} prefix={<CheckCircleOutlined />} /></Card>
          </Col>
        )}
        {info.data && (
          <Col xs={24} sm={12} lg={6}>
            <Card><Statistic title="CPU 容量" value={info.data.cpu_capacity || '—'} prefix={<ArrowUpOutlined />} /></Card>
          </Col>
        )}
        {warnings !== undefined && (
          <Col xs={24} sm={12} lg={6}>
            <Card>
              <Statistic title="警告事件" value={warnings} prefix={<AlertOutlined />}
                valueStyle={{ color: warnings > 0 ? '#faad14' : '#52c41a' }} />
            </Card>
          </Col>
        )}
      </Row>
      <Row gutter={[24, 24]} style={{ marginTop: 24 }}>
        {nodes.data && (
          <Col xs={24} lg={events.data ? 12 : 24}>
            <Card title={`节点列表 (${nodes.data.length})`}>
              <Table columns={nodeColumns} dataSource={nodes.data} rowKey="name" pagination={false} />
            </Card>
          </Col>
        )}
        {events.data && (
          <Col xs={24} lg={nodes.data ? 12 : 24}>
            <Card title={`最近事件 (${events.data.length})`}>
              <Table columns={eventColumns} dataSource={events.data}
                rowKey={(record, index) => `${record.namespace}/${record.object}-${index}`}
                pagination={{ pageSize: 20, hideOnSinglePage: true }} />
            </Card>
          </Col>
        )}
      </Row>
    </div>
  )
}

export default MonitorOverview
