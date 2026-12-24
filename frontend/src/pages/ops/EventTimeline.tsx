import { useCallback, useState } from 'react'
import {
  Card, Button, Space, Typography, Select, Tag, Timeline, Row, Col, Statistic, Empty
} from 'antd'
import {
  ReloadOutlined, WarningOutlined, CheckCircleOutlined, ClockCircleOutlined
} from '@ant-design/icons'
import { useMonitorQuery, useMonitorScope } from '../../hooks/useMonitoring'
import { getEventTimeline } from '../../api/ops'

const { Text } = Typography

const EventTimelinePage: React.FC = () => {
  const scope = useMonitorScope('events', 'filter')
  const [hours, setHours] = useState(24)
  const load = useCallback(async (id: number) =>
    (await getEventTimeline(id, scope.namespace, hours)).data, [scope.namespace, hours])
  const { data, loading, refresh, notice } = useMonitorQuery(scope.id, load, '无法读取事件时间线')
  const header = scope.header('📅 事件时间线', (
    <>
      <Select aria-label="事件时间范围" value={hours} onChange={setHours} style={{ width: 135 }}
        options={[1, 6, 12, 24, 72, 168].map(value => ({
          label: value <= 24 ? `最近 ${value} 小时` : `最近 ${value / 24} 天`, value,
        }))} />
      <Button icon={<ReloadOutlined />} loading={loading} onClick={refresh}>刷新</Button>
    </>
  ))
  if (!data) return <>{header}{notice}</>
  const events = data.events || []
  const warningCount = data.warning_count

  const getTimelineDot = (type: string) => {
    if (type === 'Warning') {
      return <WarningOutlined style={{ color: '#ff4d4f', fontSize: 16 }} />
    }
    return <CheckCircleOutlined style={{ color: '#52c41a', fontSize: 16 }} />
  }

  const getTimelineColor = (type: string) => {
    return type === 'Warning' ? 'red' : 'green'
  }

  return (
    <div>
      {header}

      {/* 统计卡片 */}
      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={8}>
          <Card>
            <Statistic title="事件总数" value={events.length} prefix={<ClockCircleOutlined />} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="警告事件" value={warningCount} prefix={<WarningOutlined />}
              valueStyle={{ color: warningCount > 0 ? '#ff4d4f' : '#52c41a' }} />
          </Card>
        </Col>
        <Col span={8}>
          <Card>
            <Statistic title="正常事件" value={events.length - warningCount} prefix={<CheckCircleOutlined />}
              valueStyle={{ color: '#52c41a' }} />
          </Card>
        </Col>
      </Row>

      <Card title={events.length > 100 ? "事件时间线（显示最新 100 条）" : "事件时间线"}>
        {events.length === 0 ? (
          <Empty description="暂无事件" />
        ) : (
          <Timeline
            items={events.slice(0, 100).map((event) => ({
              dot: getTimelineDot(event.type),
              color: getTimelineColor(event.type),
              children: (
                <div style={{ marginBottom: 16 }}>
                  <Space style={{ marginBottom: 8 }}>
                    <Tag color={event.type === 'Warning' ? 'error' : 'default'}>{event.type}</Tag>
                    <Tag>{event.reason}</Tag>
                    <Tag color="blue">{event.resource_kind}/{event.resource_name}</Tag>
                    {event.namespace && <Tag>{event.namespace}</Tag>}
                    {event.count > 1 && <Tag>×{event.count}</Tag>}
                  </Space>
                  <div>
                    <Text>{event.message}</Text>
                  </div>
                  <div style={{ marginTop: 4 }}>
                    <Text type="secondary" style={{ fontSize: 12 }}>{event.time}</Text>
                  </div>
                </div>
              )
            }))}
          />
        )}
      </Card>
    </div>
  )
}

export default EventTimelinePage
