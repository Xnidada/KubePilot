import { get } from '../api/request'
import { useState, useEffect, useRef, useMemo } from 'react'
import { Modal, Button, Space, Input, Spin, Switch, Select } from 'antd'
import {
  DownloadOutlined,
  SearchOutlined,
  SyncOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
} from '@ant-design/icons'

interface LogViewerProps {
  visible: boolean
  onClose: () => void
  clusterId: number
  namespace: string
  podName: string
  containerName?: string
}

const LogViewer: React.FC<LogViewerProps> = ({
  visible,
  onClose,
  clusterId,
  namespace,
  podName,
  containerName,
}) => {
  const [logs, setLogs] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [searchText, setSearchText] = useState('')
  const [tailLines, setTailLines] = useState(100)
  const [autoRefresh, setAutoRefresh] = useState(false)
  const [previous, setPrevious] = useState(false)
  const [revision, bump] = useState(0)
  const logContainerRef = useRef<HTMLPreElement>(null)

  useEffect(() => {
    if (!visible) return
    const cancel = new AbortController()
    let timer: number | undefined
    const load = async () => {
      try {
        const raw = await get<string>(`/clusters/${clusterId}/workloads/pods/${namespace}/${podName}/logs`, {
          params: { tail: tailLines, container: containerName, previous },
          signal: cancel.signal,
          responseType: 'text',
          transformResponse: [(text) => text],
        })
        if (!cancel.signal.aborted) setLogs(raw || '此容器还没有输出日志')
      } catch {
        if (!cancel.signal.aborted)
          setLogs(
            previous ? '无法读取上次日志，可能没有重启或记录已过期。' : '无法读取日志，请核对实例和容器。',
          )
      } finally {
        if (!cancel.signal.aborted) {
          setLoading(false)
          if (autoRefresh && !previous) timer = window.setTimeout(load, 5000)
        }
      }
    }
    setLoading(true)
    setLogs('')
    void load()
    return () => {
      cancel.abort()
      window.clearTimeout(timer)
    }
  }, [visible, clusterId, namespace, podName, containerName, tailLines, autoRefresh, previous, revision])

  const highlightedLogs = useMemo(() => {
    if (!searchText) return logs
    const escaped = searchText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return logs
      .split(new RegExp('(' + escaped + ')', 'gi'))
      .map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part))
  }, [logs, searchText])

  const handleDownload = () => {
    const blob = new Blob([logs], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${podName}-${new Date().toISOString()}.log`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const scrollToTop = () => {
    logContainerRef.current?.scrollTo(0, 0)
  }

  const scrollToBottom = () => {
    logContainerRef.current?.scrollTo(0, logContainerRef.current.scrollHeight)
  }

  return (
    <Modal
      title={`日志 - ${podName}${containerName ? ` (${containerName})` : ''}`}
      open={visible}
      onCancel={onClose}
      footer={null}
      width={1000}
      style={{ top: 20 }}
    >
      <div style={{ marginBottom: 16 }}>
        <Space wrap>
          <Select
            aria-label="日志来源"
            value={previous ? 'previous' : 'current'}
            onChange={(v) => setPrevious(v === 'previous')}
            options={[
              { label: '当前容器', value: 'current' },
              { label: '上次退出的容器', value: 'previous' },
            ]}
          />
          <Select
            value={tailLines}
            onChange={setTailLines}
            style={{ width: 120 }}
            options={[
              { label: '100 行', value: 100 },
              { label: '500 行', value: 500 },
              { label: '1000 行', value: 1000 },
              { label: '5000 行', value: 5000 },
            ]}
          />
          <Input
            placeholder="搜索..."
            prefix={<SearchOutlined />}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            style={{ width: 200 }}
          />
          <Switch
            disabled={previous}
            checked={autoRefresh && !previous}
            onChange={setAutoRefresh}
            checkedChildren="自动刷新"
            unCheckedChildren="手动"
          />
          <Button icon={<SyncOutlined />} onClick={() => bump((n) => n + 1)}>
            刷新
          </Button>
          <Button icon={<DownloadOutlined />} onClick={handleDownload}>
            下载
          </Button>
          <Button icon={<ArrowUpOutlined />} onClick={scrollToTop}>
            顶部
          </Button>
          <Button icon={<ArrowDownOutlined />} onClick={scrollToBottom}>
            底部
          </Button>
        </Space>
      </div>

      {loading ? (
        <div style={{ textAlign: 'center', padding: 50 }}>
          <Spin size="large" />
        </div>
      ) : (
        <pre
          ref={logContainerRef}
          style={{
            background: '#1e1e1e',
            color: '#d4d4d4',
            padding: 16,
            borderRadius: 8,
            height: 500,
            overflow: 'auto',
            fontSize: 13,
            fontFamily: 'Consolas, Monaco, monospace',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-all',
          }}
        >
          {highlightedLogs}
        </pre>
      )}
    </Modal>
  )
}

export default LogViewer
