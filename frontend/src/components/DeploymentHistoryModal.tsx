import { useEffect, useState } from 'react'
import { Alert, Modal, Table, Tag, Button, Space, Typography } from 'antd'
import { RollbackOutlined } from '@ant-design/icons'
import { getDeploymentHistory, rollbackDeployment } from '../api/workload'
import { inspect } from '../api/apps'
import { useAuthStore } from '../stores/auth'
import { errorText } from '../pages/apps/scope'

interface Revision {
  revision: number
  images: string
  create_time: string
  changes: string[]
}
interface HistoryProps {
  clusterId: number
  namespace: string
  name: string
  onSuccess: () => void
  active?: boolean
  refreshKey?: string
}

export function History({ clusterId, namespace, name, onSuccess, active = true, refreshKey }: HistoryProps) {
  const allowed = useAuthStore((s) => s.hasPermission('deployments', 'execute'))
  const [list, setList] = useState<Revision[]>([])
  const [current, setCurrent] = useState('')
  const [expected, setExpected] = useState<{ uid: string; generation: number }>()
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [watch, setWatch] = useState<{ generation: number; images: string; revision: number }>()
  const [notice, setNotice] = useState<{ kind: 'error' | 'success' | 'warning' | 'info'; text: string }>()
  useEffect(() => {
    // Tabs stay mounted in the background. Let rollback verification finish
    // independently and fetch history once the visible detail is up to date.
    if (!active || watch) return
    let cancelled = false
    setBusy(true)
    setLoadError('')
    const load = async () => {
      try {
        const { data } = await getDeploymentHistory(clusterId, namespace, name)
        if (cancelled) return
        setList(data.revisions || [])
        setCurrent(data.current_revision || '')
        setExpected({ uid: data.uid, generation: data.generation })
      } catch (e) {
        if (cancelled) return
        setList([])
        setCurrent('')
        setExpected(undefined)
        setLoadError(errorText(e))
      } finally {
        if (!cancelled) setBusy(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [clusterId, namespace, name, active, refreshKey, watch])

  useEffect(() => {
    if (!watch) return
    let active = true
    let timer: number | undefined
    const started = Date.now()
    const check = async () => {
      try {
        const { data } = await inspect({ cluster: clusterId, ns: namespace }, name)
        if (!active) return
        if (data.uid !== expected?.uid || data.generation > watch.generation) {
          setNotice({ kind: 'warning', text: '应用已被再次修改，请核对最新版本。' })
        } else if (data.status === 'Stopped' || data.status === 'RolloutPaused') {
          setNotice({ kind: 'warning', text: '模板已更新，应用或发布处于暂停状态，尚未验证实例。' })
        } else if (
          data.observed >= watch.generation &&
          data.status === 'Active' &&
          data.containers.map((v) => v.image).join(', ') === watch.images
        ) {
          const unready = data.services?.some((s) => s.endpoints === 0)
          setNotice({
            kind: unready ? 'warning' : 'success',
            text: `已核实目标版本 #${watch.revision} 的镜像和实例就绪。${unready ? '仍有入口没有就绪实例，请检查网络。' : '请通过实际访问地址确认业务恢复。'}`,
          })
        } else if (data.status === 'Failed' || Date.now() - started > 180000) {
          setNotice({ kind: 'error', text: '未能确认恢复，检查实例事件、镜像和数据卷后再决定是否重试。' })
        } else {
          timer = window.setTimeout(check, 3500)
          return
        }
        setWatch(undefined)
        onSuccess()
      } catch (e) {
        if (active) {
          setNotice({ kind: 'warning', text: '回退请求已提交，未能确认结果。' + errorText(e) })
          setWatch(undefined)
        }
      }
    }
    void check()
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [watch, clusterId, namespace, name, onSuccess])

  const confirm = (v: Revision) =>
    Modal.confirm({
      title: `回退到版本 #${v.revision} 的应用模板？`,
      content: (
        <div>
          <p>
            集群 {clusterId} / {namespace} / {name}
          </p>
          <p>
            当前版本 #{current} → #{v.revision}
          </p>
          <p>目标镜像 {v.images}</p>
          <p>{v.changes?.join('、') || '模板相同或仅元数据变化'}</p>
          <div className="kp-danger">
            回退会重建实例。网络入口、外部配置内容、数据卷与数据库不会回退。请先确认旧版本兼容当前数据。
          </div>
        </div>
      ),
      okText: '确认回退',
      cancelText: '取消',
      onOk: async () => {
        if (!expected || !expected.uid) throw new Error('版本信息不完整，请刷新')
        const res = await rollbackDeployment(clusterId, namespace, name, v.revision, current, expected)
        setNotice({ kind: 'info', text: '回退请求已提交，正在核实新实例和镜像。关闭后可在应用详情继续查看。' })
        setWatch({ generation: res.data.generation, images: v.images, revision: v.revision })
      },
    })
  return (
    <>
      <Alert
        type="info"
        showIcon
        message="时间为实例模板首次创建时间。回退可能复用旧模板并生成新版本号，不会恢复外部数据。"
      />
      {notice && <Alert type={notice.kind} showIcon message={notice.text} />}
      {loadError && <Alert type="error" showIcon message={loadError} />}
      <Table<Revision>
        size="small"
        loading={!active || busy}
        rowKey="revision"
        dataSource={list}
        pagination={{ pageSize: 8, hideOnSinglePage: true }}
        columns={[
          {
            title: '版本',
            render: (_, r) => (
              <Space>
                #{r.revision}
                {String(r.revision) === current && <Tag color="blue">当前</Tag>}
              </Space>
            ),
          },
          {
            title: '镜像',
            dataIndex: 'images',
            render: (v) => <Typography.Text style={{ overflowWrap: 'anywhere' }}>{v}</Typography.Text>,
          },
          {
            title: '与当前版的主要差异',
            render: (_, r) => (String(r.revision) === current ? '—' : r.changes?.join('、') || '容器配置相同'),
          },
          {
            title: '模板创建时间（本地）',
            dataIndex: 'create_time',
            render: (value: string) => new Date(value).toLocaleString(),
          },
          {
            title: '操作',
            render: (_, r) =>
              String(r.revision) !== current &&
              allowed && (
                <Button
                  size="small"
                  icon={<RollbackOutlined />}
                  disabled={!active || busy || !!watch || !current || !r.revision}
                  onClick={() => confirm(r)}
                >
                  回退
                </Button>
              ),
          },
        ]}
      />
    </>
  )
}

export default function DeploymentHistoryModal({
  visible,
  onClose,
  ...props
}: HistoryProps & { visible: boolean; onClose: () => void }) {
  return (
    <Modal
      title={`发布历史 · ${props.namespace} / ${props.name}`}
      width={900}
      open={visible}
      onCancel={onClose}
      footer={null}
    >
      {visible && <History key={`${props.clusterId}/${props.namespace}/${props.name}`} {...props} />}
    </Modal>
  )
}
