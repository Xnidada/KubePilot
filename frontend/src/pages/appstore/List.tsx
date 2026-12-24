import { useEffect, useState } from 'react'
import { Button, Card, Empty, Alert, Spin, Tag, Input, Select } from 'antd'
import {
  CloudServerOutlined,
  DatabaseOutlined,
  GlobalOutlined,
  ToolOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { catalog, type CatalogItem } from '../../api/apps'
import { useAuthStore } from '../../stores/auth'
import { errorText } from '../apps/scope'
import { useFeature } from '../apps/Shared'

export default function AppStoreList() {
  const nav = useNavigate()
  const location = useLocation()
  const [params] = useSearchParams()
  const [items, set] = useState<CatalogItem[]>()
  const [error, setError] = useState('')
  const enabled = useFeature('appstore')
  const allowed = useAuthStore(
    (s) => s.hasPermission('appstore', 'create') && s.hasPermission('deployments', 'create'),
  )
  useEffect(() => {
    if (enabled)
      catalog()
        .then((res) => set(res.data))
        .catch((e) => setError(errorText(e)))
  }, [enabled])
  if (!enabled)
    return <Alert showIcon type="info" message="应用商店未启用或当前账号没有查看权限，请联系管理员。" />
  if (error) return <Alert type="error" message={error} />
  if (!items) return <Spin />
  const categories = ['全部', ...new Set(items.map((v) => v.category))]
  const saved = location.state?.catalog
  const search = typeof saved?.search === 'string' ? saved.search : ''
  const category = categories.includes(saved?.category) ? saved.category : '全部'
  // Keep the filters on this history entry, including when the wizard navigates back.
  const change = (patch: { search?: string; category?: string }) =>
    nav({ search: location.search }, {
      replace: true,
      state: { ...location.state, catalog: { search, category, ...patch } },
    })
  const list = items.filter(
    (v) =>
      (category === '全部' || v.category === category) &&
      [v.name, v.category, v.description].join(' ').toLowerCase().includes(search.toLowerCase()),
  )
  return (
    <div className="kp-apps">
      <div className="kp-title">
        <div>
          <h2>应用商店</h2>
          <p>选一个模板开始，安装后可在“我的应用”查看运行状态、调整配置和更新版本。</p>
        </div>
        <Button onClick={() => nav('/apps?' + params)}>已安装应用</Button>
      </div>
      <div className="kp-toolbar">
        <Input
          style={{ width: 240, maxWidth: '100%' }}
          prefix={<SearchOutlined />}
          placeholder="查找模板"
          allowClear
          value={search}
          onChange={(e) => change({ search: e.target.value })}
        />
        <Select
          aria-label="应用分类"
          style={{ minWidth: 140 }}
          options={categories.map((value) => ({ label: value, value }))}
          value={category}
          onChange={(category) => change({ category })}
        />
        <span className="kp-muted">{list.length} 个模板</span>
      </div>
      {!allowed && (
        <Alert type="info" message="当前账号可以浏览模板。如需安装，请申请应用商店和应用创建权限。" />
      )}
      {!list.length && <Empty description="没有符合筛选条件的模板" />}
      <div className="kp-grid">
        {list.map((v) => (
          <Card key={v.id}>
            <div className="kp-row">
              <span className="kp-symbol">
                {v.category === '数据库' ? (
                  <DatabaseOutlined />
                ) : v.category === '网站' ? (
                  <GlobalOutlined />
                ) : v.category === '开发工具' ? (
                  <ToolOutlined />
                ) : (
                  <CloudServerOutlined />
                )}
              </span>
              <div className="kp-flex" style={{ minWidth: 'min(100px, 100%)' }}>
                <div className="kp-item-title">{v.name}</div>
                <span className="kp-muted">{v.category}</span>
              </div>
              {v.internal && <Tag>仅内部访问</Tag>}
            </div>
            <p>{v.description}</p>
            <span className="kp-muted" style={{ overflowWrap: 'anywhere' }}>
              {v.image}
            </span>
            <div className="kp-row kp-meta">
              <span className="kp-muted">
                {v.mount ? '持久化存储' : '存储可选'} · {v.memory} MiB
              </span>
              <Button
                type="primary"
                disabled={!allowed}
                onClick={() => {
                  const next = new URLSearchParams(params)
                  next.set('template', v.id)
                  nav('/apps/new?' + next, { state: { source: 'appstore' } })
                }}
              >
                配置安装
              </Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  )
}
