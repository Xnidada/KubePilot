import { useLocation } from 'react-router-dom'
import { useState, useEffect, useCallback } from 'react'
import {
  Card,
  Table,
  Button,
  Typography,
  message,
  Tag,
  Modal,
  Form,
  Input,
  Select,
  Alert,
  Tabs,
  Popconfirm,
  Space,
  Tooltip,
  Switch,
} from 'antd'
import {
  PlusOutlined,
  DeleteOutlined,
  CloudDownloadOutlined,
  HistoryOutlined,
  ScheduleOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  ClearOutlined,
  EditOutlined,
  RollbackOutlined,
} from '@ant-design/icons'
import type { ColumnsType } from 'antd/es/table'
import { getClusterList, Cluster } from '../../api/cluster'
import { getNamespaceNames } from '../../api/workload'
import {
  listBackupSchedules,
  createBackupSchedule,
  updateBackupSchedule,
  deleteBackupSchedule,
  pauseBackupSchedule,
  resumeBackupSchedule,
  clearBackupCron,
  listBackupRecords,
  getBackupRecord,
  createBackupRecord,
  deleteBackupRecord,
  batchDeleteBackupRecords,
  listRestoreRecords,
  deleteRestoreRecord,
  batchDeleteRestoreRecords,
  createRestore,
  BackupScheduleItem,
  BackupRecordItem,
  RestoreRecordItem,
} from '../../api/system'
import { useQueryTab } from '../../hooks/useQueryTab'
import { useInterval } from '../../hooks/useInterval'
import { ModuleHealthAlert } from '../../components/ModuleHealthAlert'
import { useAuthStore } from '../../stores/auth'

const { Title, Text } = Typography

const BACKUP_TABS = ['schedules', 'backups', 'restores'] as const
const REFRESH_MS = 10000

const backupRecordActive = (record: BackupRecordItem) =>
  record.status === 'pending' || record.status === 'in_progress'

const restoreRecordActive = (record: RestoreRecordItem) =>
  record.status !== 'completed' && record.status !== 'failed'

type Project = { cluster: number; ns: string }
type ScopedRecord = BackupRecordItem | RestoreRecordItem | BackupScheduleItem

function parseScope(raw?: string): string[] | null {
  if (!raw) return null
  try {
    const arr = JSON.parse(raw)
    if (arr === null) return []
    return Array.isArray(arr) && arr.every((v) => typeof v === 'string' && v.trim()) ? arr : null
  } catch {
    return null
  }
}

const validNamespace = (name: unknown): name is string =>
  typeof name === 'string' && name.length <= 63 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name)

function namespaceList(value?: string) {
  if (!value) return []
  return value.split(',').map((name) => name.trim())
}

function scopeLabel(raw: string, all: string, plan: boolean, historical: boolean) {
  const items = parseScope(raw)
  if (!raw && plan) return all
  if (historical && raw === 'null') return '未知'
  return items ? items.join('、') || all : '未知'
}

function clusterLabel(record: ScopedRecord) {
  const name = record.cluster?.display_name || record.cluster?.name
  return name ? `${name} (#${record.cluster_id})` : `集群 #${record.cluster_id}`
}

function scopeCell(record: ScopedRecord) {
  const plan = 'velero_confirmed' in record
  const historical = 'velero_submitted' in record && !record.velero_submitted
  const all = 'backup_id' in record ? '备份内全部空间' : '全部命名空间'
  return (
    <div style={{ overflowWrap: 'anywhere' }}>
      <strong>{clusterLabel(record)}</strong>
      <div>空间 · {scopeLabel(record.namespaces, all, plan, historical)}</div>
      {'resources' in record && (
        <Text type="secondary">资源 · {scopeLabel(record.resources, '全部资源类型', plan, historical)}</Text>
      )}
    </div>
  )
}

const unconfirmed = (plan: BackupScheduleItem) => !plan.velero_confirmed || plan.status === 'unconfirmed'
const restorable = (record: BackupRecordItem) =>
  record.velero_submitted &&
  record.status === 'completed' &&
  record.phase === 'Completed' &&
  record.errors === 0

function statusCell(record: BackupRecordItem | RestoreRecordItem) {
  if (record.phase === 'SubmitFailed') return <Tag color="error">提交失败</Tag>
  if (!record.velero_submitted) {
    return <Tag color="warning">{record.status === 'pending' ? '提交待核验' : '历史记录 · 未核验'}</Tag>
  }
  const completed = record.status === 'completed' && record.phase === 'Completed' && !record.errors
  const failed = record.status === 'failed'
  return (
    <div>
      <Tag title={record.phase} color={completed ? 'success' : failed ? 'error' : 'processing'}>
        {completed ? 'Velero 已完成' : failed ? '失败' : record.phase === 'CheckFailed' ? '核对中断' : '执行中'}
      </Tag>
      {!!record.errors && (
        <div>
          <Text type="danger">错误 {record.errors}</Text>
        </div>
      )}
      {!!record.warnings && (
        <div>
          <Text type="warning">警告 {record.warnings}</Text>
        </div>
      )}
    </div>
  )
}

function coverage(record: BackupRecordItem) {
  const snapshots =
    record.velero_submitted && record.volume_snapshots > 0
      ? `已报告 ${record.volume_snapshots} 个卷快照`
      : '卷快照未核验'
  return (
    <div>
      {snapshots}
      <br />
      <Text type="secondary">文件备份未核验</Text>
    </div>
  )
}

const Backup: React.FC = () => {
  const location = useLocation()
  const [clusters, setClusters] = useState<Cluster[]>([])
  const [backups, setBackups] = useState<BackupRecordItem[]>([])
  const [timezone, setTimezone] = useState('服务端本地时区')
  const [schedules, setSchedules] = useState<BackupScheduleItem[]>([])
  const [restores, setRestores] = useState<RestoreRecordItem[]>([])
  const [loading, setLoading] = useState(false)
  const [deletingBackup, setDeletingBackup] = useState(false)
  const [deletingRestore, setDeletingRestore] = useState(false)
  const [selectedBackupKeys, setSelectedBackupKeys] = useState<React.Key[]>([])
  const [selectedRestoreKeys, setSelectedRestoreKeys] = useState<React.Key[]>([])
  const canDeleteBackups = useAuthStore((state) => state.hasPermission('backups', 'delete'))
  const canCreate = useAuthStore((state) => state.hasPermission('backups', 'create'))
  const canRestore = useAuthStore((state) => state.hasPermission('backups', 'execute'))
  const [project, setProject] = useState<Project>()
  const [targetError, setTargetError] = useState('')
  const [loadingTarget, setLoadingTarget] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [checking, setChecking] = useState<number>()
  const [checked, setChecked] = useState<BackupRecordItem>()
  const [backupModalVisible, setBackupModalVisible] = useState(false)
  const [scheduleModalVisible, setScheduleModalVisible] = useState(false)
  const [restoreModalVisible, setRestoreModalVisible] = useState(false)
  const [restoreBackup, setRestoreBackup] = useState<BackupRecordItem | null>(null)
  const [editingSchedule, setEditingSchedule] = useState<BackupScheduleItem | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [activeTab, setActiveTab] = useQueryTab(BACKUP_TABS, 'schedules')
  const [form] = Form.useForm()
  const [scheduleForm] = Form.useForm()
  const [restoreForm] = Form.useForm()

  useEffect(() => {
    let alive = true
    const state = location.state
    const fromApp = !!state && typeof state === 'object' && ('target' in state || 'app' in state)
    setLoadingTarget(fromApp)
    setTargetError('')
    setProject(undefined)
    setBackupModalVisible(false)
    async function loadTargets() {
      const first = await getClusterList(1, 100)
      const list = [...(first.data || [])]
      for (let page = 2; alive && page <= Math.ceil(first.total / 100); page++) {
        const next = await getClusterList(page, 100)
        list.push(...(next.data || []))
      }
      if (!alive) return
      setClusters(list)
      if (!fromApp) return
      const target = state.target as Project | undefined
      if (!canCreate || !target || !validNamespace(target.ns) || !list.some((c) => c.id === target.cluster)) {
        setTargetError('原集群或项目空间无效，或当前账号无权备份。请回到应用详情核对。')
        return
      }
      const spaces = await getNamespaceNames(target.cluster)
      if (!alive) return
      if (!spaces.data?.includes(target.ns)) {
        setTargetError('原项目空间不存在或未获授权，请回到应用详情核对。')
        return
      }
      const app = String(state.app || 'app')
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, '-')
      setProject({ cluster: target.cluster, ns: target.ns })
      form.setFieldsValue({
        cluster_id: target.cluster,
        namespaces: target.ns,
        backup_name: `kp-${app.slice(0, 36)}-${Math.floor(Date.now() / 1000)}`,
        ttl: '720h',
      })
      setBackupModalVisible(true)
    }
    loadTargets()
      .catch(() => {
        if (alive && fromApp) setTargetError('无法核对集群和项目空间授权，已停止本次备份。')
      })
      .finally(() => {
        if (alive) setLoadingTarget(false)
      })
    return () => {
      alive = false
    }
  }, [location.state, form, canCreate])

  const fetchSchedules = useCallback(async () => {
    try {
      const res = await listBackupSchedules()
      setSchedules(res.data || [])
      if (res.timezone) setTimezone(res.timezone)
    } catch (e) {
      console.error(e)
    }
  }, [])

  const fetchBackups = useCallback(async () => {
    setLoading(true)
    try {
      const res = await listBackupRecords()
      const records = res.data || []
      setBackups(records)
      const selectableIDs = new Set(
        records.filter((record) => !backupRecordActive(record)).map((record) => record.id),
      )
      setSelectedBackupKeys((keys) => keys.filter((key) => selectableIDs.has(Number(key))))
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }, [])

  const fetchRestores = useCallback(async () => {
    try {
      const res = await listRestoreRecords()
      const records = res.data || []
      setRestores(records)
      const selectableIDs = new Set(
        records.filter((record) => !restoreRecordActive(record)).map((record) => record.id),
      )
      setSelectedRestoreKeys((keys) => keys.filter((key) => selectableIDs.has(Number(key))))
    } catch (e) {
      console.error(e)
    }
  }, [])

  const refreshAll = useCallback(() => {
    fetchSchedules()
    fetchBackups()
    fetchRestores()
  }, [fetchSchedules, fetchBackups, fetchRestores])

  useEffect(() => {
    refreshAll()
  }, [refreshAll])

  useInterval(
    () => {
      if (activeTab === 'schedules') fetchSchedules()
      else if (activeTab === 'backups' && !deletingBackup) fetchBackups()
      else if (activeTab === 'restores' && !deletingRestore) fetchRestores()
    },
    REFRESH_MS,
    autoRefresh,
  )

  const openCreateSchedule = () => {
    setEditingSchedule(null)
    scheduleForm.resetFields()
    scheduleForm.setFieldsValue({ ttl: '720h', schedule: '0 2 * * *', status: 'active' })
    setScheduleModalVisible(true)
  }

  const openEditSchedule = (record: BackupScheduleItem) => {
    setEditingSchedule(record)
    scheduleForm.setFieldsValue({
      name: record.name,
      cluster_id: record.cluster_id,
      schedule: record.schedule || '',
      namespaces: parseScope(record.namespaces)?.join(',') ?? record.namespaces,
      ttl: record.ttl || '720h',
      storage_location: record.storage_location || '',
      status: record.status || 'active',
    })
    setScheduleModalVisible(true)
  }

  const handleCreateBackup = async (values: {
    cluster_id: number
    backup_name: string
    namespaces?: string
    ttl?: string
  }) => {
    if (submitting || !canCreate || loadingTarget) return
    const namespaces = namespaceList(values.namespaces)
    if (
      !namespaces.every(validNamespace) ||
      (project &&
        (values.cluster_id !== project.cluster || namespaces.length !== 1 || namespaces[0] !== project.ns))
    ) {
      message.error('请核对项目空间，不能包含空项、通配符或其他空间。')
      return
    }
    setSubmitting(true)
    try {
      if (project) {
        const spaces = await getNamespaceNames(project.cluster)
        if (!spaces.data?.includes(project.ns)) {
          message.error('项目空间不存在或已失去访问权限，已停止本次备份。')
          return
        }
      }
      await createBackupRecord({
        cluster_id: project?.cluster ?? values.cluster_id,
        backup_name: values.backup_name,
        namespaces: project ? [project.ns] : namespaces,
        project_namespace: project?.ns,
        ttl: values.ttl || '720h',
      })
      message.success('已提交给 Velero，请在备份记录中查看进度')
      setBackupModalVisible(false)
      setProject(undefined)
      form.resetFields()
      setActiveTab('backups')
    } catch {
      // The request interceptor reports the server's specific failure.
    } finally {
      setSubmitting(false)
      fetchBackups()
    }
  }

  const checkStorage = async (record: BackupRecordItem) => {
    setChecking(record.id)
    try {
      const result = await getBackupRecord(record.id)
      setChecked(result.data)
    } catch {
      message.error('无法核对备份，请刷新记录后重试')
    } finally {
      setChecking(undefined)
    }
  }

  const handleDeleteBackups = async (ids: number[]) => {
    if (ids.length === 0) return
    setDeletingBackup(true)
    try {
      const res = ids.length === 1 ? await deleteBackupRecord(ids[0]) : await batchDeleteBackupRecords(ids)
      message.success(`已删除 ${res.data.deleted} 条备份记录`)
      setSelectedBackupKeys([])
      await fetchBackups()
    } catch (e) {
      console.error('Failed to delete backup records:', e)
    } finally {
      setDeletingBackup(false)
    }
  }

  const handleDeleteRestores = async (ids: number[]) => {
    if (ids.length === 0) return
    setDeletingRestore(true)
    try {
      const res = ids.length === 1 ? await deleteRestoreRecord(ids[0]) : await batchDeleteRestoreRecords(ids)
      message.success(`已删除 ${res.data.deleted} 条恢复记录`)
      setSelectedRestoreKeys([])
      await Promise.all([fetchRestores(), fetchBackups()])
    } catch (e) {
      console.error('Failed to delete restore records:', e)
    } finally {
      setDeletingRestore(false)
    }
  }

  const handleSaveSchedule = async (values: any) => {
    const namespaces = namespaceList(values.namespaces)
    if (!namespaces.every(validNamespace)) {
      message.error('请核对命名空间，不能包含空项或通配符。')
      return
    }
    try {
      if (editingSchedule) {
        await updateBackupSchedule(editingSchedule.id, {
          name: values.name,
          schedule: values.schedule ?? '',
          namespaces: scheduleForm.isFieldTouched('namespaces') ? namespaces : undefined,
          ttl: values.ttl || '720h',
          storage_location: values.storage_location || '',
          status: unconfirmed(editingSchedule) ? undefined : values.status,
        })
        message.success('备份计划已更新')
      } else {
        await createBackupSchedule({
          name: values.name,
          cluster_id: values.cluster_id,
          schedule: values.schedule,
          namespaces,
          ttl: values.ttl || '720h',
          storage_location: values.storage_location || '',
        })
        message.success('备份计划已创建')
      }
      setScheduleModalVisible(false)
      setEditingSchedule(null)
      scheduleForm.resetFields()
      fetchSchedules()
    } catch (e: any) {
      message.error(e?.message || (editingSchedule ? '更新失败' : '创建计划失败'))
    }
  }

  const openRestore = (record: BackupRecordItem) => {
    setRestoreBackup(record)
    restoreForm.resetFields()
    restoreForm.setFieldsValue({
      backup_id: record.id,
      cluster_id: record.cluster_id,
      namespaces: parseScope(record.namespaces)?.join(',') ?? record.namespaces,
    })
    setRestoreModalVisible(true)
  }

  const handleCreateRestore = async (values: any) => {
    const namespaces = namespaceList(values.namespaces)
    if (!namespaces.every(validNamespace)) {
      message.error('请核对恢复的命名空间，不能包含空项或通配符。')
      return
    }
    try {
      await createRestore({
        backup_id: values.backup_id,
        cluster_id: values.cluster_id,
        namespaces,
      })
      message.success('恢复任务已创建')
      setRestoreModalVisible(false)
      setRestoreBackup(null)
      restoreForm.resetFields()
      fetchRestores()
      setActiveTab('restores')
    } catch (e: any) {
      message.error(e?.message || '创建恢复失败')
    }
  }

  const backupColumns: ColumnsType<BackupRecordItem> = [
    {
      title: '备份名称',
      dataIndex: 'backup_name',
      key: 'name',
      width: 185,
      render: (name, record) => (
        <div style={{ overflowWrap: 'anywhere' }}>
          {name}
          <br />
          <Text type="secondary">
            {record.schedule_id
              ? `计划 #${record.schedule_id}`
              : record.velero_submitted
                ? '手动备份'
                : '来源未知'}
          </Text>
        </div>
      ),
    },
    { title: '集群与备份范围', key: 'scope', width: 220, render: (_, record) => scopeCell(record) },
    { title: '任务状态', key: 'status', width: 145, render: (_, record) => statusCell(record) },
    { title: '卷数据覆盖', key: 'coverage', width: 175, render: (_, record) => coverage(record) },
    {
      title: '存储位置',
      key: 'storage',
      width: 145,
      render: (_, record) =>
        record.velero_submitted ? (
          <Button
            type="link"
            style={{ padding: 0 }}
            loading={checking === record.id}
            disabled={checking !== undefined}
            onClick={() => checkStorage(record)}
          >
            核对存储与快照
          </Button>
        ) : (
          '未知'
        ),
    },
    {
      title: '开始时间',
      dataIndex: 'started_at',
      key: 'started_at',
      render: (t) => (t ? new Date(t).toLocaleString() : '-'),
    },
    {
      title: '操作',
      key: 'action',
      width: 108,
      fixed: 'right',
      render: (_, record) => (
        <Space size={0}>
          {canRestore && (
            <Tooltip title={restorable(record) ? '从此备份恢复' : '仅可恢复经 Velero 核验的备份'}>
              <Button
                type="link"
                icon={<RollbackOutlined />}
                aria-label="恢复备份"
                disabled={!restorable(record)}
                onClick={() => openRestore(record)}
              />
            </Tooltip>
          )}
          {canDeleteBackups && (
            <Tooltip title={backupRecordActive(record) ? '进行中的备份不能删除' : '删除备份记录'}>
              <span>
                <Popconfirm
                  title={`确定删除备份记录「${record.backup_name}」？`}
                  description="仅删除平台记录，不删除外部备份数据；已有恢复记录的备份不能删除。"
                  okText="删除"
                  okButtonProps={{ danger: true, loading: deletingBackup }}
                  cancelText="取消"
                  onConfirm={() => handleDeleteBackups([record.id])}
                >
                  <Button
                    type="link"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={backupRecordActive(record) || deletingBackup}
                  />
                </Popconfirm>
              </span>
            </Tooltip>
          )}
        </Space>
      ),
    },
  ]

  const scheduleColumns: ColumnsType<BackupScheduleItem> = [
    { title: '计划名称', dataIndex: 'name', key: 'name' },
    { title: '集群与计划范围', key: 'scope', width: 220, render: (_, record) => scopeCell(record) },
    {
      title: '存储位置',
      dataIndex: 'storage_location',
      key: 'storage',
      render: (value) => value || '集群默认 Velero 存储',
    },
    {
      title: '调度（默认 ' + timezone + '）',
      dataIndex: 'schedule',
      key: 'schedule',
      render: (s) => (s ? <Tag>{s}</Tag> : <Tag>手动</Tag>),
    },
    { title: '保留时间', dataIndex: 'ttl', key: 'ttl' },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      render: (s, record) => (
        <Tag color={unconfirmed(record) ? 'warning' : s === 'active' ? 'success' : 'default'}>
          {unconfirmed(record) ? '待确认' : s === 'active' ? '已启用' : s === 'paused' ? '已暂停' : s}
        </Tag>
      ),
    },
    {
      title: '最近记录时间',
      dataIndex: 'last_backup',
      key: 'last_backup',
      render: (t, record) => (unconfirmed(record) ? '历史未核验' : t ? new Date(t).toLocaleString() : '暂无'),
    },
    {
      title: '操作',
      key: 'action',
      width: 222,
      fixed: 'right',
      render: (_, record) => (
        <Space size={0} wrap>
          {canCreate && (
            <Tooltip title="编辑">
              <Button type="link" icon={<EditOutlined />} onClick={() => openEditSchedule(record)} />
            </Tooltip>
          )}
          {canCreate &&
            (!unconfirmed(record) && record.status === 'active' ? (
              <Tooltip title="暂停">
                <Button
                  type="link"
                  icon={<PauseCircleOutlined />}
                  onClick={async () => {
                    try {
                      await pauseBackupSchedule(record.id)
                      message.success('已暂停')
                      fetchSchedules()
                    } catch {
                      message.error('暂停失败')
                    }
                  }}
                />
              </Tooltip>
            ) : (
              <Tooltip title={record.schedule ? '确认并启用计划' : '请先设置 cron'}>
                <Button
                  type="link"
                  icon={<PlayCircleOutlined />}
                  disabled={!record.schedule}
                  onClick={() =>
                    Modal.confirm({
                      title: `确认并启用计划「${record.name}」？`,
                      content: (
                        <Space direction="vertical">
                          {scopeCell(record)}
                          <div>
                            调度 · {record.schedule}
                            <br />
                            保留时间 · {record.ttl}
                          </div>
                          <div>存储位置 · {record.storage_location || '集群默认 Velero 存储'}</div>
                          <Text type="warning">
                            启用后将按计划写入备份，可能包含多个应用及其凭据。请另行核查卷快照和文件备份。
                          </Text>
                        </Space>
                      ),
                      okText: '确认并启用计划',
                      cancelText: '取消',
                      onOk: async () => {
                        await resumeBackupSchedule(record.id, record.updated_at)
                        message.success('已启用')
                        fetchSchedules()
                      },
                    })
                  }
                >
                  {unconfirmed(record) ? '确认并启用计划' : '启用计划'}
                </Button>
              </Tooltip>
            ))}
          {canCreate && record.schedule ? (
            <Popconfirm
              title="清空 cron 并暂停？"
              onConfirm={async () => {
                try {
                  await clearBackupCron(record.id)
                  message.success('已清空调度')
                  fetchSchedules()
                } catch {
                  message.error('清空失败')
                }
              }}
            >
              <Tooltip title="清空调度">
                <Button type="link" icon={<ClearOutlined />} />
              </Tooltip>
            </Popconfirm>
          ) : null}
          {canDeleteBackups && (
            <Popconfirm
              title="确定删除？"
              onConfirm={async () => {
                await deleteBackupSchedule(record.id)
                message.success('已删除')
                fetchSchedules()
              }}
            >
              <Button type="link" danger icon={<DeleteOutlined />} />
            </Popconfirm>
          )}
        </Space>
      ),
    },
  ]

  const restoreColumns: ColumnsType<RestoreRecordItem> = [
    { title: '恢复名称', dataIndex: 'restore_name', key: 'name' },
    {
      title: '来源备份',
      key: 'backup_id',
      render: (_, r) => `${r.backup?.backup_name || '未知'} (#${r.backup_id})`,
    },
    { title: '目标集群与恢复范围', key: 'scope', width: 220, render: (_, record) => scopeCell(record) },
    { title: '任务状态', key: 'status', width: 145, render: (_, record) => statusCell(record) },
    {
      title: '开始时间',
      dataIndex: 'started_at',
      key: 'started_at',
      render: (t) => (t ? new Date(t).toLocaleString() : '-'),
    },
    {
      title: '完成时间',
      dataIndex: 'completed_at',
      key: 'completed_at',
      render: (t) => (t ? new Date(t).toLocaleString() : '-'),
    },
    ...(canDeleteBackups
      ? [
          {
            title: '操作',
            key: 'action',
            width: 90,
            render: (_: unknown, record: RestoreRecordItem) => (
              <Popconfirm
                title="删除这条恢复记录？"
                description="仅删除平台记录，不撤销已恢复的资源。"
                okText="删除"
                okButtonProps={{ danger: true, loading: deletingRestore }}
                onConfirm={() => handleDeleteRestores([record.id])}
                disabled={restoreRecordActive(record) || deletingRestore}
              >
                <Tooltip title={restoreRecordActive(record) ? '进行中的恢复不能删除' : '删除恢复记录'}>
                  <Button
                    type="link"
                    danger
                    icon={<DeleteOutlined />}
                    disabled={restoreRecordActive(record) || deletingRestore}
                  />
                </Tooltip>
              </Popconfirm>
            ),
          },
        ]
      : []),
  ]

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 16 }}>
        <Title level={4} style={{ margin: 0 }}>
          <CloudDownloadOutlined /> 备份管理
        </Title>
        <Space>
          <Space size={6}>
            <Text type="secondary" style={{ fontSize: 12 }}>
              自动刷新
            </Text>
            <Switch size="small" checked={autoRefresh} onChange={setAutoRefresh} />
          </Space>
          <Button onClick={refreshAll}>刷新</Button>
        </Space>
      </div>

      <Alert
        style={{ marginBottom: 16 }}
        type="info"
        showIcon
        message="Velero 任务完成后，仍需逐卷核对快照、文件备份和恢复结果。"
        description="旧版未核验记录不能用于恢复。旧计划保留原配置，需确认并启用后才会执行。"
      />
      {targetError && <Alert type="error" showIcon message={targetError} style={{ marginBottom: 16 }} />}
      {loadingTarget && <Alert type="info" showIcon message="正在核对原集群和项目空间授权…" />}
      <ModuleHealthAlert
        module="backup"
        title="备份模块异常"
        fixPath="/system/modules"
        fixLabel="查看模块详情"
      />

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: 'schedules',
            label: (
              <span>
                <ScheduleOutlined /> 备份计划
              </span>
            ),
            children: (
              <Card
                extra={
                  canCreate && (
                    <Button type="primary" icon={<PlusOutlined />} onClick={openCreateSchedule}>
                      创建计划
                    </Button>
                  )
                }
              >
                <Table columns={scheduleColumns} dataSource={schedules} rowKey="id" scroll={{ x: 1220 }} />
              </Card>
            ),
          },
          {
            key: 'backups',
            label: (
              <span>
                <HistoryOutlined /> 备份记录
              </span>
            ),
            children: (
              <Card
                extra={
                  <Space>
                    {canDeleteBackups && (
                      <Popconfirm
                        title={`确定删除选中的 ${selectedBackupKeys.length} 条备份记录？`}
                        description="仅删除平台记录，不删除外部备份数据；进行中或已有恢复记录的备份不能删除。"
                        okText="删除"
                        okButtonProps={{ danger: true, loading: deletingBackup }}
                        cancelText="取消"
                        onConfirm={() => handleDeleteBackups(selectedBackupKeys.map(Number))}
                      >
                        <Button
                          danger
                          icon={<DeleteOutlined />}
                          disabled={selectedBackupKeys.length === 0 || deletingBackup}
                        >
                          删除所选{selectedBackupKeys.length > 0 ? ` (${selectedBackupKeys.length})` : ''}
                        </Button>
                      </Popconfirm>
                    )}
                    {canCreate && (
                      <Button
                        type="primary"
                        icon={<PlusOutlined />}
                        disabled={loadingTarget || submitting}
                        onClick={() => {
                          setTargetError('')
                          setProject(undefined)
                          form.resetFields()
                          setBackupModalVisible(true)
                        }}
                      >
                        创建备份
                      </Button>
                    )}
                  </Space>
                }
              >
                <Table
                  columns={backupColumns}
                  scroll={{ x: 1150 }}
                  dataSource={backups}
                  rowKey="id"
                  loading={loading}
                  rowSelection={
                    canDeleteBackups
                      ? {
                          selectedRowKeys: selectedBackupKeys,
                          preserveSelectedRowKeys: true,
                          onChange: setSelectedBackupKeys,
                          getCheckboxProps: (record) => ({ disabled: backupRecordActive(record) }),
                        }
                      : undefined
                  }
                />
              </Card>
            ),
          },
          {
            key: 'restores',
            label: (
              <span>
                <RollbackOutlined /> 恢复记录
              </span>
            ),
            children: (
              <Card
                extra={
                  canDeleteBackups && (
                    <Popconfirm
                      title={`删除选中的 ${selectedRestoreKeys.length} 条恢复记录？`}
                      description="仅删除平台记录，不撤销已恢复的资源。"
                      okText="删除"
                      okButtonProps={{ danger: true, loading: deletingRestore }}
                      onConfirm={() => handleDeleteRestores(selectedRestoreKeys.map(Number))}
                    >
                      <Button
                        danger
                        icon={<DeleteOutlined />}
                        disabled={selectedRestoreKeys.length === 0 || deletingRestore}
                      >
                        删除所选{selectedRestoreKeys.length > 0 ? ` (${selectedRestoreKeys.length})` : ''}
                      </Button>
                    </Popconfirm>
                  )
                }
              >
                <Table
                  columns={restoreColumns}
                  scroll={{ x: 1050 }}
                  dataSource={restores}
                  rowKey="id"
                  rowSelection={
                    canDeleteBackups
                      ? {
                          selectedRowKeys: selectedRestoreKeys,
                          preserveSelectedRowKeys: true,
                          onChange: setSelectedRestoreKeys,
                          getCheckboxProps: (record) => ({ disabled: restoreRecordActive(record) }),
                        }
                      : undefined
                  }
                />
              </Card>
            ),
          },
        ]}
      />

      <Modal
        title={checked ? `核对存储与快照 · ${checked.backup_name}` : '核对存储与快照'}
        open={!!checked}
        onCancel={() => setChecked(undefined)}
        footer={<Button onClick={() => setChecked(undefined)}>关闭</Button>}
      >
        {checked && (
          <Space direction="vertical" size="middle">
            {scopeCell(checked)}
            {checked.check ? (
              <>
                <div>Velero 当前阶段 · {checked.check.phase || '未知'}</div>
                <div>存储位置 · {checked.check.storage_location || '未知，原备份未返回位置'}</div>
                <div>
                  卷快照 · 已完成 {checked.check.snapshots_completed ?? '未知'}，尝试{' '}
                  {checked.check.snapshots_attempted ?? '未知'}
                </div>
                <div>
                  CSI 快照 · 已完成 {checked.check.csi_completed ?? '未知'}，尝试{' '}
                  {checked.check.csi_attempted ?? '未知'}
                </div>
              </>
            ) : (
              <Alert
                type="warning"
                showIcon
                message="未能核对原始 Velero 备份，存储位置和卷快照未知。请检查是否过期、被替换或无法访问。"
              />
            )}
            <Alert
              type="info"
              showIcon
              message="文件备份未核验。快照数量无法说明哪些卷可恢复，请逐卷检查 Velero 的快照及文件备份结果。"
            />
          </Space>
        )}
      </Modal>

      <Modal
        title={project ? '备份此项目空间' : '创建备份'}
        open={backupModalVisible}
        confirmLoading={submitting}
        cancelButtonProps={{ disabled: submitting }}
        onCancel={() => {
          if (submitting) return
          setBackupModalVisible(false)
          if (project) setActiveTab('backups')
          setProject(undefined)
          form.resetFields()
        }}
        onOk={() => form.submit()}
        okText="提交备份"
        width={500}
      >
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message={
            project
              ? `备份整个项目空间 ${project.ns}，可能包含其他应用和凭据。`
              : '备份范围可能包含多个应用和凭据。'
          }
          description="存储位置使用所选集群的默认 Velero 存储。提交后可在备份记录中核对实际位置和快照，文件备份需另行核查。"
        />
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => {
            if (project || values.namespaces) return handleCreateBackup(values)
            const cluster = clusters.find((item) => item.id === values.cluster_id)
            Modal.confirm({
              title: '确认备份全部命名空间？',
              content: `将备份集群「${cluster?.display_name || cluster?.name || values.cluster_id}」的全部命名空间，可能包含系统资源和凭据。`,
              okText: '备份全部命名空间',
              cancelText: '取消',
              onOk: () => handleCreateBackup(values),
            })
          }}
        >
          <Form.Item name="cluster_id" label="集群" rules={[{ required: true }]}>
            <Select
              disabled={!!project}
              options={clusters.map((c) => ({ label: c.display_name || c.name, value: c.id }))}
            />
          </Form.Item>
          <Form.Item name="backup_name" label="备份名称" rules={[{ required: true }]}>
            <Input placeholder="例如: daily-backup-2024" />
          </Form.Item>
          <Form.Item
            name="namespaces"
            label={project ? '项目空间' : '命名空间（逗号分隔，留空为全量）'}
            rules={project ? [{ required: true, whitespace: true, message: '请核对原项目空间' }] : []}
          >
            <Input readOnly={!!project} placeholder="例如 default,kube-system" />
          </Form.Item>
          <Form.Item name="ttl" label="保留时间" initialValue="720h">
            <Select
              options={[
                { label: '24 小时', value: '24h' },
                { label: '7 天', value: '168h' },
                { label: '30 天', value: '720h' },
                { label: '90 天', value: '2160h' },
              ]}
            />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingSchedule ? '编辑备份计划' : '创建备份计划'}
        open={scheduleModalVisible}
        onCancel={() => {
          setScheduleModalVisible(false)
          setEditingSchedule(null)
          scheduleForm.resetFields()
        }}
        onOk={() => scheduleForm.submit()}
        width={520}
      >
        <Alert
          type="info"
          showIcon
          message={
            editingSchedule && unconfirmed(editingSchedule)
              ? '保存后仍为待确认。请在列表中核对范围，再点击“确认并启用计划”。'
              : '启用的计划会定时将所选数据备份到 Velero 存储。'
          }
        />
        <Form form={scheduleForm} layout="vertical" onFinish={handleSaveSchedule}>
          <Form.Item name="name" label="计划名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="例如: nightly-full" />
          </Form.Item>
          <Form.Item
            name="cluster_id"
            label="集群"
            rules={[{ required: !editingSchedule, message: '请选择集群' }]}
          >
            <Select
              disabled={!!editingSchedule}
              options={clusters.map((c) => ({ label: c.display_name || c.name, value: c.id }))}
            />
          </Form.Item>
          <Form.Item
            name="schedule"
            label="Cron 表达式"
            rules={editingSchedule ? [] : [{ required: true, message: '请输入 cron' }]}
            extra={`未指定时区时按服务端时区 ${timezone} 执行。支持标准五段 cron、@every 1h 或 @daily。编辑时留空会清空调度。`}
          >
            <Input placeholder="0 2 * * *" allowClear={!!editingSchedule} />
          </Form.Item>
          {editingSchedule && !unconfirmed(editingSchedule) ? (
            <Form.Item name="status" label="状态">
              <Select
                options={[
                  { label: '活跃', value: 'active' },
                  { label: '已暂停', value: 'paused' },
                ]}
              />
            </Form.Item>
          ) : null}
          <Form.Item name="namespaces" label="命名空间（逗号分隔，留空为全量）">
            <Input placeholder="例如: default,kube-system" />
          </Form.Item>
          <Form.Item name="ttl" label="保留时间" initialValue="720h">
            <Select
              options={[
                { label: '24 小时', value: '24h' },
                { label: '7 天', value: '168h' },
                { label: '30 天', value: '720h' },
                { label: '90 天', value: '2160h' },
              ]}
            />
          </Form.Item>
          <Form.Item name="storage_location" label="存储位置（可选）">
            <Input placeholder="留空使用集群默认 Velero 存储" />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={restoreBackup ? `恢复：${restoreBackup.backup_name}` : '创建恢复'}
        open={restoreModalVisible}
        onCancel={() => {
          setRestoreModalVisible(false)
          setRestoreBackup(null)
          restoreForm.resetFields()
        }}
        onOk={() => restoreForm.submit()}
        width={500}
      >
        <Alert
          message="恢复会向原集群写入资源。留空将恢复所选备份中的全部命名空间，请先核对卷数据。"
          description={restoreBackup && coverage(restoreBackup)}
          showIcon
          type="warning"
        />
        <Form form={restoreForm} layout="vertical" onFinish={handleCreateRestore}>
          <Form.Item name="backup_id" hidden>
            <Input />
          </Form.Item>
          <Form.Item name="cluster_id" label="目标集群" rules={[{ required: true }]}>
            <Select
              disabled
              options={clusters.map((c) => ({ label: c.display_name || c.name, value: c.id }))}
            />
          </Form.Item>
          <Form.Item name="namespaces" label="命名空间（逗号分隔，留空为全量）">
            <Input placeholder="例如: default" />
          </Form.Item>
        </Form>
      </Modal>
    </div>
  )
}

export default Backup
