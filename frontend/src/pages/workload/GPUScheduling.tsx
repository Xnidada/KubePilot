import {
  Card, Table, Button, Tag, Progress, Row, Col, Statistic, Empty, Typography
} from 'antd'
import { ReloadOutlined, CloudServerOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { getGPUInfo, GPUInfo } from '../../api/workload'

const GPUScheduling: React.FC = () => {
  const scope = useMonitorScope('nodes')
  const { data: gpus, loading, refresh, notice } = useMonitorQuery(scope.id, getGPUInfo, '无法读取节点 GPU 信息')
  const header = scope.header('🎮 GPU 调度管理',
    <Button icon={<ReloadOutlined />} loading={loading} onClick={refresh}>刷新</Button>)
  if (!gpus) return <>{header}{notice}</>

  const totalGPU = gpus.reduce((sum, g) => sum + g.total, 0)
  // The legacy "free" field is Node.status.allocatable, before Pod requests.
  const allocatableGPU = gpus.reduce((sum, g) => sum + g.free, 0)

  const columns: ColumnsType<GPUInfo> = [
    { title: '节点', dataIndex: 'node', key: 'node' },
    { title: 'GPU 类型', dataIndex: 'gpu_type', key: 'type', render: (v) => <Tag color="blue">{v}</Tag> },
    { title: '总数', dataIndex: 'total', key: 'total' },
    { title: '可分配上限', dataIndex: 'free', key: 'allocatable' },
    { title: '不可分配', dataIndex: 'allocated', key: 'unavailable' },
    {
      title: '可分配比例', key: 'ratio',
      render: (_, r) => (
        <Progress
          percent={r.total > 0 ? Math.round((r.free / r.total) * 100) : 0}
          size="small"
          status={r.free === 0 ? 'exception' : 'normal'}
        />
      )
    },
  ]

  return (
    <div>
      {header}

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={8}>
          <Card>
            <Statistic title="GPU 总数" value={totalGPU} prefix={<CloudServerOutlined />} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="可分配上限" value={allocatableGPU} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="不可分配" value={totalGPU - allocatableGPU} />
          </Card>
        </Col>
      </Row>

      <Card title="节点 GPU 信息">
        <Typography.Paragraph type="secondary">
          可分配上限来自节点报告的 Allocatable，尚未扣除 Pod 已申请的 GPU。
        </Typography.Paragraph>
        {gpus.length === 0 ? (
          <Empty description="当前集群未报告 GPU 资源。" />
        ) : (
          <Table columns={columns} dataSource={gpus} rowKey="node" loading={loading} pagination={false} />
        )}
      </Card>
    </div>
  )
}

export default GPUScheduling
