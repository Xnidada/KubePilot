import { get, post, put, del } from './request'

export interface AlertRule {
  id: number
  name: string
  cluster_id: number
  cluster?: { name: string; display_name?: string }
  namespace: string
  resource: string
  metric: string
  metric_source?: string
  query?: string
  selector?: string
  group_by?: string
  condition: string
  threshold: number
  recovery_condition?: string
  recovery_threshold?: number | null
  duration: string
  channels: string
  severity?: string
  no_data_state?: string
  labels?: string
  annotations?: string
  version?: number
  enabled: boolean
  last_alert: string | null
  last_eval_at?: string | null
  last_eval_error?: string
  created_at: string
}

export interface AlertHistory {
  id: number
  rule_id: number
  rule?: { name: string }
  cluster_id: number
  cluster?: { name: string; display_name?: string }
  namespace: string
  resource: string
  message: string
  value: number
  status: string
  triggered_at: string
  resolved_at: string | null
  notified?: boolean
}

export interface NotificationChannel {
  id: number
  name: string
  type: string
  config: string
  enabled: boolean
  created_at: string
}

export interface MetricDefinition {
  id: number
  key: string
  name: string
  description: string
  source: string
  query?: string
  resource_types: string
  unit: string
  aggregation: string
  recommended?: string
  enabled: boolean
}

export interface Incident {
  id: number
  cluster_id: number
  title: string
  severity: string
  status: string
  summary: string
  owner_id?: number
  assigned_at?: string | null
  alert_count?: number
  suppressed_count?: number
  escalation_level?: number
  mtta_seconds?: number
  mttr_seconds?: number
  correlation_key?: string
  root_cause?: string
  ai_status?: string
  ai_report?: string
  first_seen_at: string
  last_seen_at: string
  resolved_at?: string | null
}

export const parseChannelIDs = (raw?: string): number[] => {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.map(Number).filter((n) => !Number.isNaN(n)) : []
  } catch {
    return []
  }
}

// Alert Rules
export interface AlertRuleInput {
  name: string
  cluster_id: number
  namespace?: string
  resource?: string
  metric: string
  metric_source?: string
  query?: string
  selector?: string
  group_by?: string
  condition: string
  threshold: number
  recovery_condition?: string
  recovery_threshold?: number
  duration?: string
  severity?: string
  no_data_state?: string
  labels?: string
  annotations?: string
  channels?: number[]
  enabled?: boolean
}

export const getAlertRules = (page = 1, size = 10, clusterId?: number) => {
  const params: Record<string, number> = { page, size }
  if (clusterId) params.cluster_id = clusterId
  return get<{ code: number; data: AlertRule[]; total: number }>('/alerts/rules', { params })
}

export const createAlertRule = (data: AlertRuleInput) => {
  return post('/alerts/rules', data)
}

export const updateAlertRule = (id: number, data: {
  name?: string
  namespace?: string
  resource?: string
  metric?: string
  metric_source?: string
  query?: string
  selector?: string
  group_by?: string
  condition?: string
  threshold?: number
  recovery_condition?: string
  recovery_threshold?: number
  duration?: string
  severity?: string
  no_data_state?: string
  channels?: number[]
  enabled?: boolean
}) => {
  return put(`/alerts/rules/${id}`, data)
}

export const deleteAlertRule = (id: number) => {
  return del(`/alerts/rules/${id}`)
}

// Alert History
export const getAlertHistory = (page = 1, size = 20, status?: string) => {
  const params: Record<string, number | string> = { page, size }
  if (status) params.status = status
  return get<{ code: number; data: AlertHistory[]; total: number }>('/alerts/history', { params })
}

export const deleteAlertHistory = (id: number) =>
  del<{ code: number; data: { deleted: number } }>(`/alerts/history/${id}`)

export const batchDeleteAlertHistory = (ids: number[]) =>
  post<{ code: number; data: { deleted: number } }>('/alerts/history/batch-delete', { ids })

// Notification Channels
export const getNotificationChannels = () => {
  return get<{ code: number; data: NotificationChannel[] }>('/alerts/channels')
}

export const createNotificationChannel = (data: {
  name: string
  type: string
  config: string
  enabled?: boolean
}) => {
  return post('/alerts/channels', data)
}

export const updateNotificationChannel = (id: number, data: {
  name?: string
  type?: string
  config?: string
  enabled?: boolean
}) => {
  return put(`/alerts/channels/${id}`, data)
}

export const deleteNotificationChannel = (id: number) => {
  return del(`/alerts/channels/${id}`)
}

export const getMetricDefinitions = (source?: string) =>
  get<{ code: number; data: MetricDefinition[] }>('/alerts/metrics', { params: source ? { source } : undefined })

export const queryMetric = (query: string, params?: { start?: string; end?: string; step?: string }) =>
  get<any>('/alerts/metrics/query', { params: { query, ...params } })

export const getAlertIncidents = (page = 1, size = 20, params?: { status?: string; severity?: string; cluster_id?: number }) =>
  get<{ code: number; data: Incident[]; total: number }>('/alerts/incidents', { params: { page, size, ...params } })

export const acknowledgeIncident = (id: number) => post(`/alerts/incidents/${id}/ack`)
export const assignIncident = (id: number, owner_id?: number) => post(`/alerts/incidents/${id}/assign`, { owner_id: owner_id || null })
export const escalateIncident = (id: number, data?: { level?: number; reason?: string }) => post(`/alerts/incidents/${id}/escalate`, data || {})
export const getIncidentCorrelation = (id: number) => get<{ code: number; data: any }>(`/alerts/incidents/${id}/correlation`)
export const generateIncidentAIReport = (id: number) => post(`/alerts/incidents/${id}/ai-report`)
export const getAlertOverview = () => get<{ code: number; data: Record<string, number> }>('/alerts/overview')
export const getAlertAnalytics = (hours = 24) => get<{ code: number; data: Record<string, any> }>('/alerts/analytics', { params: { hours } })

export interface AlertSilence {
  id: number
  name: string
  matchers: string
  reason: string
  starts_at: string
  ends_at: string
}

export interface AlertMaintenanceWindow extends AlertSilence {}

export const getAlertSilences = () => get<{ code: number; data: AlertSilence[] }>('/alerts/silences')
export const createAlertSilence = (data: { name: string; matchers: Record<string, string>; reason?: string; starts_at: string; ends_at: string }) => post('/alerts/silences', data)
export const deleteAlertSilence = (id: number) => del(`/alerts/silences/${id}`)
export const getAlertMaintenanceWindows = () => get<{ code: number; data: AlertMaintenanceWindow[] }>('/alerts/maintenance-windows')
export const createAlertMaintenanceWindow = (data: { name: string; matchers: Record<string, string>; reason?: string; starts_at: string; ends_at: string }) => post('/alerts/maintenance-windows', data)
export const deleteAlertMaintenanceWindow = (id: number) => del(`/alerts/maintenance-windows/${id}`)

export interface AlertEscalationPolicy {
  id: number
  name: string
  severity: string
  delay_seconds: number
  channels: string
  max_level: number
  enabled: boolean
}
export const getAlertEscalationPolicies = () => get<{ code: number; data: AlertEscalationPolicy[] }>('/alerts/escalation-policies')
export const createAlertEscalationPolicy = (data: { name: string; severity?: string; delay_seconds: number; channels?: number[]; max_level?: number; enabled?: boolean }) => post('/alerts/escalation-policies', data)
export const deleteAlertEscalationPolicy = (id: number) => del(`/alerts/escalation-policies/${id}`)
