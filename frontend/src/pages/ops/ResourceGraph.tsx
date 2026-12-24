import { useCallback, memo } from 'react'
import {
  Card, Button, Space, Typography, Tag, Empty, Row, Col
} from 'antd'
import {
  ReloadOutlined
} from '@ant-design/icons'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { getResourceGraph, ResourceGraph as ResourceGraphType } from '../../api/ops'

const { Text } = Typography

const ResourceGraphPage: React.FC = () => {
  const scope = useMonitorScope('operations', 'filter')
  const load = useCallback(async (id: number) => {
    const { data } = await getResourceGraph(id, scope.namespace)
    return { nodes: data.nodes || [], edges: data.edges || [] }
  }, [scope.namespace])
  const { data: graph, loading, refresh, notice } = useMonitorQuery(scope.id, load, '无法读取资源依赖图')

  return (
    <div>
      {scope.header('🔗 资源依赖图',
        <Button icon={<ReloadOutlined />} loading={loading} onClick={refresh}>刷新</Button>)}
      {notice}
      {graph && (graph.nodes.length === 0 ? (
        <Card><Empty description="当前范围内未查到资源依赖" /></Card>
      ) : (
        <GraphResults graph={graph} />
      ))}
    </div>
  )
}

const GraphResults = memo(function GraphResults({ graph }: { graph: ResourceGraphType }) {
  const getKindColor = (kind: string) => {
    const map: Record<string, string> = {
      Deployment: '#1890ff',
      ReplicaSet: '#722ed1',
      Pod: '#52c41a',
      Service: '#fa8c16',
    }
    return map[kind] || '#666'
  }

  const getStatusTag = (status: string) => {
    if (/^\d+\/\d+$/.test(status)) {
      const [ready, desired] = status.split('/').map(Number)
      return <Tag color={!desired ? 'default' : ready === desired ? 'success' : 'warning'}>{status}</Tag>
    }
    if (status === 'Running' || status === 'Ready') return <Tag color="success">{status}</Tag>
    if (status === 'Pending') return <Tag color="processing">{status}</Tag>
    if (status === 'Failed') return <Tag color="error">{status}</Tag>
    return <Tag>{status}</Tag>
  }

  // 按类型分组节点
  const groupByKind = (nodes: ResourceGraphType['nodes']) => {
    const groups: Record<string, ResourceGraphType['nodes']> = {}
    nodes.forEach(n => {
      if (!groups[n.kind]) groups[n.kind] = []
      groups[n.kind].push(n)
    })
    return groups
  }

  const groups = groupByKind(graph.nodes)

  return (
    <>
      {/* 统计 */}
      <Row gutter={16} style={{ marginBottom: 16 }}>
        {Object.entries(groups).map(([kind, nodes]) => (
          <Col key={kind} span={6}>
            <Card>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 28, fontWeight: 'bold', color: getKindColor(kind) }}>{nodes.length}</div>
                <Text type="secondary">{kind}</Text>
              </div>
            </Card>
          </Col>
        ))}
      </Row>

      {/* 资源列表 */}
      <Row gutter={16}>
        <Col span={8}>
          <Card title="Deployments" size="small">
            {(groups['Deployment'] || []).map(n => (
              <div key={n.id} style={{ padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
                <Space>
                  <Text strong>{n.name}</Text>
                  {getStatusTag(n.status)}
                </Space>
                <div><Text type="secondary" style={{ fontSize: 12 }}>{n.namespace}</Text></div>
              </div>
            ))}
          </Card>
        </Col>
        <Col span={8}>
          <Card title="📦 ReplicaSets" size="small">
            {(groups['ReplicaSet'] || []).map(n => (
              <div key={n.id} style={{ padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
                <Space>
                  <Text>{n.name}</Text>
                  {getStatusTag(n.status)}
                </Space>
                <div><Text type="secondary" style={{ fontSize: 12 }}>{n.namespace}</Text></div>
              </div>
            ))}
          </Card>
        </Col>
        <Col span={8}>
          <Card title="🐳 Pods" size="small">
            {(groups['Pod'] || []).map(n => (
              <div key={n.id} style={{ padding: '8px 0', borderBottom: '1px solid #f0f0f0' }}>
                <Space>
                  <Text>{n.name}</Text>
                  {getStatusTag(n.status)}
                </Space>
                <div><Text type="secondary" style={{ fontSize: 12 }}>{n.namespace}</Text></div>
              </div>
            ))}
          </Card>
        </Col>
      </Row>

      {/* 关系图 */}
      <Card title="🔗 资源关系" style={{ marginTop: 16 }}>
        <div style={{ fontFamily: 'monospace', whiteSpace: 'pre-wrap', background: '#f5f5f5', padding: 16, borderRadius: 8 }}>
          {graph.edges.map((edge, i) => (
            <div key={i} style={{ marginBottom: 8 }}>
              <Tag color="blue">{edge.type}</Tag>
              <Text code>{edge.source.split('/').pop()}</Text>
              <Text type="secondary"> → </Text>
              <Text code>{edge.target.split('/').pop()}</Text>
            </div>
          ))}
        </div>
      </Card>
    </>
  )
})

export default ResourceGraphPage
