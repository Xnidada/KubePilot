import {
  Card, Table, Tag, Button, Space, Typography, Select, Input, message, Popconfirm, Tooltip, Alert, Modal
} from 'antd'
import {
  SyncOutlined, DeleteOutlined, SearchOutlined, ScheduleOutlined,
  RocketOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useNavigate } from 'react-router-dom'
import { useAuthStore } from '../../stores/auth'
import { useScopedWorkloadList } from './useScopedWorkloadList'
import { useFeature } from '../apps/Shared'
import { useBatchSelection, workloadRowKey } from './useBatchSelection'
import { runJobBatch } from './jobBatch'
import StatusTag from '../../components/StatusTag'
import { get, del } from '../../api/request'

const { Title, Text } = Typography

interface Job {
  name: string
  namespace: string
  status: string
  completions: number
  succeeded: number
  age: string
  images: string[]
  uid: string
  scheduled: boolean
}

const loadJobs = (id: number, ns?: string) =>
  get<{ data: Job[] }>(`/clusters/${id}/workloads/jobs`, { params: { ns } })

const JobManagement: React.FC = () => {
  const navigate = useNavigate()
  const {
    rows, loading, tableLocale, refresh, isCurrent, canView, label,
    clusters, selectedCluster, selectedNamespace, namespaces, setSelectedCluster, setSelectedNamespace,
  } = useScopedWorkloadList('jobs', loadJobs)
  const canDelete = useAuthStore(s => s.hasPermission('jobs', 'delete'))
  const canSchedule = useFeature('scheduler')
  const canCreateTask = useAuthStore(s => s.hasPermission('scheduler', 'create'))
  const {
    searchText, setSearchText, selectedRows, selectedRowKeys, setSelectedRowKeys,
    dataSource, pagination, isSelectionCurrent,
  } = useBatchSelection(rows, selectedCluster, selectedNamespace, loading || !canDelete)

  const remove = (row: Job) =>
    del(`/clusters/${selectedCluster}/workloads/jobs/${workloadRowKey(row)}`, { params: { uid: row.uid } })

  const handleBatchDelete = () => {
    if (!canDelete || !isSelectionCurrent()) return
    Modal.confirm({
      title: '批量删除 Job',
      content: <div>{label}{selectedRowKeys.map(key => <p key={key}>{key}</p>)}</div>,
      okText: '删除',
      okType: 'danger',
      onOk: async () => {
        const current = () => isCurrent() && isSelectionCurrent()
        if (!current()) {
          message.warning('列表或选择已变化，请重新确认')
          return
        }
        const { succeeded, failed, skipped } = await runJobBatch(selectedRows, current, remove)
        if (failed.length || skipped) {
          Modal.warning({
            title: `已提交删除 ${succeeded} 项，失败 ${failed.length} 项，未操作 ${skipped} 项`,
            content: failed.map(key => <p key={key}>{key}</p>),
          })
        } else message.success(`已提交删除 ${succeeded} 个 Job`)
        if (current()) {
          setSelectedRowKeys([])
          await refresh()
        }
      },
    })
  }

  if (!canView) return <Alert type="info" showIcon message="当前角色没有查看 Job 的权限。" />

  const columns: ColumnsType<Job> = [
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    {
      title: '来源', key: 'source', width: 120,
      render: (_, record) => (
        record.scheduled ? (
          <Tag color="blue" icon={<ScheduleOutlined />}>调度任务</Tag>
        ) : (
          <Tag color="default">其他</Tag>
        )
      )
    },
    { title: '状态', dataIndex: 'status', key: 'status', render: (s) => <StatusTag status={s} /> },
    { title: 'Completions', dataIndex: 'completions', key: 'completions' },
    { title: 'Succeeded', dataIndex: 'succeeded', key: 'succeeded' },
    { title: '镜像', dataIndex: 'images', key: 'images', render: (imgs: string[]) => imgs?.map(i => <Tag key={i}>{i}</Tag>) },
    { title: '年龄', dataIndex: 'age', key: 'age' },
    {
      title: '操作', key: 'action', width: 100,
      render: (_, record) => (
        <Popconfirm title="确定删除 Job？" description={`${label} / ${workloadRowKey(record)}`} onConfirm={async () => {
          if (!canDelete || !isCurrent()) return
          await remove(record)
          if (isCurrent()) {
            message.success('删除请求已提交')
            await refresh()
          }
        }}>
          <Button type="link" danger icon={<DeleteOutlined />} />
        </Popconfirm>
      ),
    },
  ]

  return (
    <div>
      <div className="kp-resource-toolbar">
        <Title level={4}>Job</Title>
        <Space wrap>
          <Select value={selectedCluster || undefined} onChange={setSelectedCluster} style={{ width: 200 }}
            placeholder="选择集群" options={clusters.map(c => ({ label: c.display_name || c.name, value: c.id }))} />
          <Select value={selectedNamespace || undefined} onChange={setSelectedNamespace} style={{ width: 150 }}
            placeholder="所有命名空间" allowClear options={namespaces.map(ns => ({ label: ns, value: ns }))} />
          <Input placeholder="搜索..." prefix={<SearchOutlined />} value={searchText} onChange={(e) => setSearchText(e.target.value)} style={{ width: 200 }} />
          <Button disabled={!selectedCluster || !canView} icon={<SyncOutlined />} onClick={refresh}>刷新</Button>
          {canSchedule && canCreateTask && <Tooltip title="通过任务调度创建 Job，支持优先级、队列、资源预留">
            <Button type="primary" icon={<RocketOutlined />} onClick={() => navigate('/scheduler/tasks')}>
              任务调度创建
            </Button>
          </Tooltip>}
        </Space>
      </div>

      {/* 批量操作栏 */}
      {canDelete && selectedRowKeys.length > 0 && (
        <Card style={{ marginBottom: 16 }}>
          <Space wrap>
            <Text strong>已选择 {selectedRowKeys.length} 项</Text>
            <Button disabled={loading} danger icon={<DeleteOutlined />} onClick={handleBatchDelete}>批量删除</Button>
            <Button type="link" onClick={() => setSelectedRowKeys([])}>取消选择</Button>
          </Space>
        </Card>
      )}

      <Card>
        <Alert
          message="Job 管理说明"
          description={canDelete ? '批量删除仅作用于当前页选中的 Job。删除 Job 可能同时移除其管理的 Pod。' : '本页仅提供 Job 列表查看。'}
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          action={canSchedule && !canCreateTask && (
            <Button size="small" type="primary" icon={<ScheduleOutlined />} onClick={() => navigate('/scheduler/tasks')}>
              前往任务调度
            </Button>
          )}
        />
        <Table
          scroll={{ x: 'max-content' }}
          columns={canDelete ? columns : columns.filter(c => c.key !== 'action')}
          dataSource={dataSource}
          pagination={pagination}
          rowKey={workloadRowKey}
          loading={loading}
          locale={tableLocale}
          rowSelection={canDelete ? { selectedRowKeys, onChange: setSelectedRowKeys } : undefined}
        />
      </Card>
    </div>
  )
}

export default JobManagement
