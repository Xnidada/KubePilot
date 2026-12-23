import { useState, useEffect, useRef } from 'react'
import {
  Card, Table, Button, Space, Typography, Select, Tag, Progress, Row, Col, Statistic, Empty
} from 'antd'
import { ReloadOutlined, CloudServerOutlined } from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getClusterList, Cluster } from '../../api/cluster'
import { getGPUInfo, GPUInfo } from '../../api/workload'

const { Title } = Typography

const GPUScheduling: React.FC = () => {
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [selectedCluster, setSelectedCluster] = useState<number>(0)
  const [gpus, setGpus] = useState<GPUInfo[]>([])
  const [loading, setLoading] = useState(false)
  const requestID = useRef(0)

  useEffect(() => { fetchClusters() }, [])
  useEffect(() => {
    setGpus([])
    if (selectedCluster) fetchGPUInfo()
    return () => { requestID.current++ }
  }, [selectedCluster])

  const fetchClusters = async () => {
    try {
      const res = await getClusterList(1, 100)
      setClusters(res.data || [])
      if (res.data?.length > 0) setSelectedCluster(res.data[0].id)
    } catch (e) { console.error(e) }
  }

  const fetchGPUInfo = async () => {
    const id = ++requestID.current
    setLoading(true)
    try {
      const rows = await getGPUInfo(selectedCluster)
      if (id === requestID.current) setGpus(rows)
    } catch (e) { console.error(e) }
    finally { if (id === requestID.current) setLoading(false) }
  }

  const totalGPU = gpus.reduce((sum, g) => sum + g.total, 0)
  const allocatedGPU = gpus.reduce((sum, g) => sum + g.allocated, 0)
  const freeGPU = totalGPU - allocatedGPU

  const columns: ColumnsType<GPUInfo> = [
    { title: '节点', dataIndex: 'node', key: 'node' },
    { title: 'GPU 类型', dataIndex: 'gpu_type', key: 'type', render: (v) => <Tag color="blue">{v}</Tag> },
    { title: '总数', dataIndex: 'total', key: 'total' },
    { title: '已分配', dataIndex: 'allocated', key: 'allocated', render: (v) => <Tag color={v > 0 ? 'warning' : 'default'}>{v}</Tag> },
    { title: '空闲', dataIndex: 'free', key: 'free', render: (v) => <Tag color={v > 0 ? 'success' : 'error'}>{v}</Tag> },
    {
      title: '使用率', key: 'usage',
      render: (_, r) => (
        <Progress
          percent={r.total > 0 ? Math.round((r.allocated / r.total) * 100) : 0}
          size="small"
          status={r.allocated >= r.total ? 'exception' : 'active'}
        />
      )
    },
  ]

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4}>🎮 GPU 调度管理</Title>
        <Space>
          <Select value={selectedCluster} onChange={setSelectedCluster} style={{ width: 200 }}
            options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))} />
          <Button icon={<ReloadOutlined />} onClick={fetchGPUInfo}>刷新</Button>
        </Space>
      </div>

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={8}>
          <Card>
            <Statistic title="GPU 总数" value={totalGPU} prefix={<CloudServerOutlined />} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="已分配" value={allocatedGPU} valueStyle={{ color: '#faad14' }} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="空闲" value={freeGPU} valueStyle={{ color: '#52c41a' }} />
          </Card>
        </Col>
      </Row>

      <Card title="节点 GPU 信息">
        {gpus.length === 0 ? (
          <Empty description="未发现 GPU 资源。请确保节点已安装 NVIDIA 设备插件。" />
        ) : (
          <Table columns={columns} dataSource={gpus} rowKey="node" loading={loading} pagination={false} />
        )}
      </Card>
    </div>
  )
}

export default GPUScheduling
