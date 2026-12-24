import { useState, useLayoutEffect, useRef, type Key } from 'react'
import {
  Card, Button, Modal, Tag, Table, Alert, Empty
} from 'antd'
import {
  ReloadOutlined, DeleteOutlined
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { useAuthStore } from '../../stores/auth'
import { findIdleResources, cleanIdleResources, IdleResource } from '../../api/ops'

const scan = async (id: number) => (await findIdleResources(id)).data.resources || []
const rowKey = (row: IdleResource) => `${row.kind}/${row.namespace}/${row.name}`
type CleanupReply = { data?: { results?: { kind: string; ns: string; name: string; status: string }[] } }

const IdleResourcesPage: React.FC = () => {
  const scope = useMonitorScope('operations')
  const canClean = useAuthStore(s => s.hasPermission('operations', 'execute'))
  const { data: resources, loading, refresh, notice } = useMonitorQuery(scope.id, scan, '无法完成闲置资源扫描')
  const [keys, setKeys] = useState<Key[]>([])
  const [confirmation, confirm] = useState<Key[]>()
  const [cleaning, setCleaning] = useState(false)
  const [report, setReport] = useState<{ cluster: number; removed: number; unconfirmed: string[] }>()
  const latest = useRef<Key[]>()

  useLayoutEffect(() => {
    setKeys([])
    confirm(undefined)
  }, [resources, scope.id, canClean])

  useLayoutEffect(() => {
    latest.current = resources && canClean && confirmation === keys ? keys : undefined
    return () => { latest.current = undefined }
  }, [resources, canClean, keys, confirmation])

  const selected = resources?.filter(row => keys.includes(rowKey(row))) || []
  const handleClean = async () => {
    if (!scope.id || !canClean || !confirmation || confirmation !== latest.current || !selected.length || cleaning) return
    latest.current = undefined
    const cluster = scope.id
    const removed = new Set<string>()
    setCleaning(true)
    try {
      const reply = await cleanIdleResources(cluster, selected.map(({ kind, name, namespace }) =>
        ({ kind, name, namespace }))) as CleanupReply
      for (const item of reply?.data?.results || []) {
        if (item.status === 'deleted') removed.add(`${item.kind}/${item.ns}/${item.name}`)
      }
    } catch {
      // An interrupted request may have deleted some items. Only report
      // individually confirmed results and require a new scan before retry.
    } finally {
      const unconfirmed = selected.map(rowKey).filter(key => !removed.has(key))
      setReport({ cluster, removed: selected.length - unconfirmed.length, unconfirmed })
      setCleaning(false)
      confirm(undefined)
      setKeys([])
      refresh()
    }
  }

  const getKindTag = (kind: string) => {
    const colors: Record<string, string> = {
      Job: 'orange',
      ConfigMap: 'blue',
      PVC: 'purple',
      Service: 'green',
      Pod: 'cyan',
    }
    return <Tag color={colors[kind] || 'default'}>{kind}</Tag>
  }

  const columns: ColumnsType<IdleResource> = [
    {
      title: '类型', dataIndex: 'kind', key: 'kind', width: 100,
      render: (k) => getKindTag(k)
    },
    { title: '名称', dataIndex: 'name', key: 'name' },
    { title: '命名空间', dataIndex: 'namespace', key: 'namespace' },
    { title: '年龄', dataIndex: 'age', key: 'age', width: 80 },
    { title: '原因', dataIndex: 'reason', key: 'reason' },
  ]

  return (
    <div>
      {scope.header('🧹 闲置资源清理', (
        <>
          <Button icon={<ReloadOutlined />} disabled={cleaning} loading={loading}
            onClick={() => { setReport(undefined); refresh() }}>扫描</Button>
          {canClean && (
            <Button danger icon={<DeleteOutlined />} disabled={!selected.length || loading}
              loading={cleaning} onClick={() => confirm(keys)}>清理选中 ({selected.length})</Button>
          )}
        </>
      ))}
      {report && report.cluster === scope.id && (
        <Alert showIcon type={report.unconfirmed.length ? 'warning' : 'success'}
          message={`已提交删除 ${report.removed} 项，未确认 ${report.unconfirmed.length} 项`}
          description={report.unconfirmed.length ? `请重新核对 ${report.unconfirmed.join('、')} 的状态。` : undefined} />
      )}
      {notice}
      {resources && (
        <>
          <Alert type="info" showIcon message="扫描结果仅供排查。请核对工作负载引用、存储和备份后再决定是否清理。"
            style={{ marginBottom: 16 }} />
          <Card title={`扫描结果 (共 ${resources.length} 个候选资源)`}>
            {!resources.length ? <Empty description="本次扫描未发现候选资源" /> : (
              <Table
                rowKey={rowKey}
                rowSelection={canClean ? { selectedRowKeys: keys, onChange: setKeys } : undefined}
                columns={columns}
                dataSource={resources}
                pagination={{ onChange: () => setKeys([]) }}
                size="small"
              />
            )}
          </Card>
        </>
      )}
      {canClean && !!selected.length && confirmation === keys && (
        <Modal open title="确认清理选中资源？" okText="确认删除" okType="danger" cancelText="取消"
          confirmLoading={cleaning} onOk={handleClean} onCancel={() => { if (!cleaning) confirm(undefined) }}>
          <p>集群 {scope.cluster?.display_name || scope.cluster?.name}。删除后可能中断服务或永久丢失数据。</p>
          {selected.map(item => <p key={rowKey(item)}>{rowKey(item)}</p>)}
        </Modal>
      )}
    </div>
  )
}

export default IdleResourcesPage
