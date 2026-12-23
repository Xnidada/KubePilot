import { get, post, put, del } from './request'

export interface User {
  id: number
  username: string
  email: string
  real_name: string
  phone: string
  status: number
  role_id: number
  role_name: string
  last_login: string
  created_at: string
}

export interface Role {
  id: number
  name: string
  description: string
  permissions: string
  is_system: boolean
}

export type ClusterPermissionLevel = 'read' | 'write' | 'admin'

export interface UserClusterAssignment {
  id?: number
  cluster_id: number
  cluster_name?: string
  cluster_display_name?: string
  namespace: string
  permission_level: ClusterPermissionLevel
}

export interface UserGroup {
  id: number
  name: string
  description: string
  status: number
  member_count?: number
  cluster_count?: number
  created_at: string
  updated_at?: string
}

export interface UserGroupMember {
  user_id: number
  username: string
  email?: string
  real_name?: string
  id?: number
  status?: number
}

export interface UserGroupClusterAssignment {
  id?: number
  group_id?: number
  cluster_id: number
  cluster_name?: string
  cluster_display_name?: string
  namespace: string
  permission_level: ClusterPermissionLevel
}

export interface EffectivePermissionSource {
  source_type: 'direct' | 'user_group'
  source_id?: number
  source_name: string
  permission_level: ClusterPermissionLevel
}

export interface EffectiveUserClusterPermission {
  cluster_id: number
  cluster_name?: string
  cluster_display_name?: string
  namespace: string
  permission_level: ClusterPermissionLevel
  sources?: EffectivePermissionSource[]
}

export interface EffectiveUserClusterPermissionPreview {
  user_id: number
  cluster_ids: number[]
  grants: EffectiveUserClusterPermission[]
}

export interface AuditLog {
  id: number
  user_id: number | null
  username: string
  action: string
  resource_type: string
  resource_name: string
  cluster_id: number | null
  namespace: string
  request_body: string
  response_code: number
  latency: number
  ip: string
  success: boolean
  created_at: string
}

// Users
export const getUsers = (page = 1, size = 10) => {
  return get<{ code: number; data: User[]; total: number; page: number; size: number }>('/system/users', { params: { page, size } })
}

export const getUser = (id: number) => {
  return get<{ code: number; data: User }>(`/system/users/${id}`)
}

export const createUser = (data: {
  username: string
  email: string
  password: string
  real_name?: string
  phone?: string
  role_id: number
}) => {
  return post('/system/users', data)
}

export const updateUser = (id: number, data: {
  email?: string
  real_name?: string
  phone?: string
  role_id?: number
  status?: number
}) => {
  return put(`/system/users/${id}`, data)
}

export const deleteUser = (id: number) => {
  return del(`/system/users/${id}`)
}

export const resetPassword = (id: number, newPassword?: string) => {
  return post(`/system/users/${id}/reset-password`, { new_password: newPassword })
}

export const getUserClusters = (id: number) => {
  return get<{ code: number; data: UserClusterAssignment[] }>(`/system/users/${id}/clusters`)
}

export const replaceUserClusters = (id: number, assignments: UserClusterAssignment[]) => {
  return put<{ code: number; data: UserClusterAssignment[] }>(`/system/users/${id}/clusters`, {
    assignments: assignments.map(({ cluster_id, namespace, permission_level }) => ({
      cluster_id,
      namespace,
      permission_level,
    })),
  })
}

export const getUserEffectiveClusterPermissions = (id: number) => {
  return get<{
    code: number
    data: EffectiveUserClusterPermissionPreview | EffectiveUserClusterPermission[]
  }>(`/system/users/${id}/effective-access`)
}

// User groups
export const getUserGroups = (page = 1, size = 10) => {
  return get<{ code: number; data: UserGroup[]; total: number; page: number; size: number }>(
    '/system/user-groups',
    { params: { page, size } },
  )
}

export const getUserGroup = (id: number) => {
  return get<{ code: number; data: UserGroup }>(`/system/user-groups/${id}`)
}

export const createUserGroup = (data: { name: string; description?: string; status?: number }) => {
  return post<{ code: number; data: UserGroup }>('/system/user-groups', data)
}

export const updateUserGroup = (id: number, data: { name?: string; description?: string; status?: number }) => {
  return put<{ code: number; data: UserGroup }>(`/system/user-groups/${id}`, data)
}

export const deleteUserGroup = (id: number) => {
  return del(`/system/user-groups/${id}`)
}

export const getUserGroupMembers = (id: number) => {
  return get<{ code: number; data: UserGroupMember[] }>(`/system/user-groups/${id}/members`)
}

export const replaceUserGroupMembers = (id: number, userIds: number[]) => {
  return put<{ code: number; data: UserGroupMember[] }>(`/system/user-groups/${id}/members`, {
    user_ids: userIds,
  })
}

export const getUserGroupClusters = (id: number) => {
  return get<{ code: number; data: UserGroupClusterAssignment[] }>(
    `/system/user-groups/${id}/clusters`,
  )
}

export const replaceUserGroupClusters = (
  id: number,
  assignments: UserGroupClusterAssignment[],
) => {
  return put<{ code: number; data: UserGroupClusterAssignment[] }>(
    `/system/user-groups/${id}/clusters`,
    {
      assignments: assignments.map(({ cluster_id, namespace, permission_level }) => ({
        cluster_id,
        namespace,
        permission_level,
      })),
    },
  )
}

// Roles
export const getRoles = () => {
  return get<{ code: number; data: Role[] }>('/system/roles')
}

export const getRole = (id: number) => {
  return get<{ code: number; data: Role }>(`/system/roles/${id}`)
}

export const createRole = (data: {
  name: string
  description?: string
  permissions: Permission[]
}) => {
  return post('/system/roles', data)
}

export const updateRole = (id: number, data: {
  name?: string
  description?: string
  permissions?: Permission[]
}) => {
  return put(`/system/roles/${id}`, data)
}

export const deleteRole = (id: number) => {
  return del(`/system/roles/${id}`)
}

export interface Permission {
  resource: string
  actions: string[]
}

// Resource and Action types
export const getResourceTypes = () => {
  return get<{ code: number; data: string[] }>('/system/resources')
}

export const getActionTypes = () => {
  return get<{ code: number; data: string[] }>('/system/actions')
}

export const getRoleTemplates = () => {
  return get<{ code: number; data: Record<string, Permission[]> }>('/system/role-templates')
}

// Audit Logs
export const getAuditLogs = (params?: {
  page?: number
  size?: number
  username?: string
  action?: string
  resource?: string
}) => {
  return get<{ code: number; data: AuditLog[]; total: number }>('/system/audit-logs', { params })
}

// Login Logs
export interface LoginLog {
  id: number
  user_id: number
  username: string
  ip: string
  user_agent: string
  success: boolean
  created_at: string
}

export const getLoginLogs = (params?: {
  page?: number
  size?: number
  username?: string
  ip?: string
}) => {
  return get<{ code: number; data: LoginLog[]; total: number }>('/system/login-logs', { params })
}

export const deleteLoginLog = (id: number) =>
  del<{ code: number; data: { deleted: number } }>(`/system/login-logs/${id}`)

export const batchDeleteLoginLogs = (ids: number[]) =>
  post<{ code: number; data: { deleted: number } }>('/system/login-logs/batch-delete', { ids })

// ==================== 两步验证 ====================

export const get2FAStatus = () => {
  return get<{ code: number; data: { configured: boolean; enabled: boolean } }>('/2fa/status')
}

export const setup2FA = () => {
  return post<{ code: number; data: { secret: string; qr_code_url: string; backup_codes: string[] } }>('/2fa/setup')
}

export const verifyAndEnable2FA = (code: string) => {
  return post('/2fa/verify-enable', { code })
}

export const disable2FA = (code: string) => {
  return post('/2fa/disable', { code })
}

export const verify2FALogin = (userId: number, code: string) => {
  return post<{ code: number; data: { verified: boolean; user_id: number } }>('/auth/2fa/verify', { user_id: userId, code })
}

// ==================== 集群巡检 ====================

export interface InspectionRule {
  id: number
  cluster_id: number
  name: string
  description: string
  resource: string
  resources?: string
  check_type: string
  condition: string
  threshold: string
  script: string
  check_id?: string
  category?: string
  severity?: string
  namespaces?: string
  labels?: string
  version?: number
  remediation?: string
  owner?: string
  schedule: string
  enabled: boolean
  created_at: string
}

export interface InspectionReport {
  id: number
  rule_id: number
  cluster_id: number
  status: string
  total_checks: number
  passed: number
  failed: number
  warnings: number
  error: string
  started_at: string
  completed_at: string
  created_at: string
  trigger?: string
  scope?: string
  phase?: string
  progress?: number
  risk_score?: number
  ai_status?: string
  ai_provider?: string
  ai_model?: string
  ai_report?: string
  ai_error?: string
  ai_tokens?: number
}

export interface InspectionResult {
  id: number
  report_id: number
  resource_type: string
  resource_name: string
  namespace: string
  status: string
  message: string
  details: string
  check_id?: string
  category?: string
  severity?: string
  fingerprint?: string
  evidence?: string
  remediation?: string
  occurrence?: number
  acknowledged?: boolean
  created_at: string
}

export interface InspectionCheck {
  id: string
  name: string
  category: string
  resource: string
  check_type: string
  severity: string
  description: string
  remediation: string
}

export const listInspectionRules = (clusterId?: number) => {
  const params = clusterId ? `?cluster_id=${clusterId}` : ''
  return get<{ code: number; data: InspectionRule[] }>(`/inspection/rules${params}`)
}

export const listInspectionChecks = (resource?: string) => {
  const params = resource ? `?resource=${encodeURIComponent(resource)}` : ''
  return get<{ code: number; data: InspectionCheck[] }>(`/inspection/checks${params}`)
}

export const createInspectionRule = (data: Partial<InspectionRule>) => {
  return post<{ code: number; data: InspectionRule }>('/inspection/rules', data)
}

export const updateInspectionRule = (id: number, data: Partial<InspectionRule>) => {
  return put(`/inspection/rules/${id}`, data)
}

export const updateInspectionRuleStatus = (id: number, enabled: boolean) => {
  return put<{ code: number; data: InspectionRule }>(`/inspection/rules/${id}/status`, { enabled })
}

export const deleteInspectionRule = (id: number) => {
  return del(`/inspection/rules/${id}`)
}

export const clearInspectionSchedule = (id: number) => {
  return del<{ code: number; data: InspectionRule }>(`/inspection/rules/${id}/schedule`)
}

export const runInspection = (ruleId: number) => {
  return post<{ code: number; data: { report_id: number; status: string } }>(`/inspection/rules/${ruleId}/run`)
}

export const listInspectionReports = (clusterId?: number, ruleId?: number) => {
  let params = '?'
  if (clusterId) params += `cluster_id=${clusterId}&`
  if (ruleId) params += `rule_id=${ruleId}&`
  return get<{ code: number; data: InspectionReport[] }>(`/inspection/reports${params}`)
}

export const getInspectionReport = (id: number) => {
  return get<{ code: number; data: InspectionReport }>(`/inspection/reports/${id}`)
}

export const getInspectionResults = (reportId: number) => {
  return get<{ code: number; data: InspectionResult[] }>(`/inspection/reports/${reportId}/results`)
}

export const generateInspectionAIReport = (reportId: number) =>
  post<{ code: number; data: { report_id: number; status: string } }>(`/inspection/reports/${reportId}/ai-report`)

export const deleteInspectionReport = (id: number) =>
  del<{ code: number; data: { deleted: number } }>(`/inspection/reports/${id}`)

export const batchDeleteInspectionReports = (ids: number[]) =>
  post<{ code: number; data: { deleted: number } }>('/inspection/reports/batch-delete', { ids })

// ==================== Event 转发 ====================

export interface EventForwardRule {
  id: number
  cluster_id: number
  name: string
  description: string
  webhook_url: string
  namespaces: string
  resources: string
  event_types: string
  reasons: string
  headers: string
  template: string
  enabled: boolean
  created_at: string
}

export interface EventForwardLog {
  id: number
  rule_id: number
  cluster_id: number
  namespace: string
  resource: string
  event_type: string
  reason: string
  message: string
  status: string
  status_code: number
  error: string
  created_at: string
}

export const listEventForwardRules = (clusterId?: number) => {
  const params = clusterId ? `?cluster_id=${clusterId}` : ''
  return get<{ code: number; data: EventForwardRule[] }>(`/event-forward/rules${params}`)
}

export const createEventForwardRule = (data: Partial<EventForwardRule>) => {
  return post<{ code: number; data: EventForwardRule }>('/event-forward/rules', data)
}

export const updateEventForwardRule = (id: number, data: Partial<EventForwardRule>) => {
  return put(`/event-forward/rules/${id}`, data)
}

export const deleteEventForwardRule = (id: number) => {
  return del(`/event-forward/rules/${id}`)
}

export const testEventForwardRule = (id: number) => {
  return post(`/event-forward/rules/${id}/test`)
}

export const listEventForwardLogs = (clusterId: number, page = 1, size = 20) =>
  get<{ code: number; data: EventForwardLog[]; total: number }>('/event-forward/logs', { params: { cluster_id: clusterId, page, size } })

export const deleteEventForwardLog = (id: number) =>
  del<{ code: number; data: { deleted: number } }>(`/event-forward/logs/${id}`)

export const batchDeleteEventForwardLogs = (ids: number[]) =>
  post<{ code: number; data: { deleted: number } }>('/event-forward/logs/batch-delete', { ids })

export interface EventForwardStats {
  watchers_active: number
  events_seen: number
  events_matched: number
  forward_ok: number
  forward_fail: number
}

export const getEventForwardStats = () => {
  return get<{ code: number; data: EventForwardStats }>('/event-forward/stats')
}

export const resetEventForwardStats = () => {
  return post<{ code: number; data: EventForwardStats }>('/event-forward/stats/reset')
}

// ==================== 备份 ====================

interface BackupCluster {
  id: number
  name: string
  display_name: string
}

export interface BackupScheduleItem {
  velero_confirmed: boolean
  id: number
  name: string
  cluster_id: number
  cluster?: BackupCluster
  namespaces: string
  resources: string
  schedule: string
  ttl: string
  status: string
  storage_location?: string
  last_backup: string | null
  created_at: string
  updated_at: string
}

export interface BackupRecordItem {
  phase?: string
  velero_submitted: boolean
  check?: {
    phase: string
    storage_location: string
    snapshots_attempted: number | null
    snapshots_completed: number | null
    csi_attempted: number | null
    csi_completed: number | null
  }
  id: number
  backup_name: string
  cluster_id: number
  cluster?: BackupCluster
  schedule_id?: number | null
  namespaces: string
  resources: string
  status: string
  volume_snapshots: number
  errors: number
  warnings: number
  started_at: string
  completed_at: string
  created_at: string
}

export interface RestoreRecordItem {
  phase?: string
  velero_submitted: boolean
  id: number
  backup_id: number
  backup?: Pick<BackupRecordItem, 'backup_name' | 'namespaces' | 'cluster_id'>
  cluster_id: number
  cluster?: BackupCluster
  restore_name: string
  namespaces: string
  status: string
  errors: number
  warnings: number
  started_at: string
  completed_at: string
  created_at: string
}

export const listBackupSchedules = () =>
  get<{ code: number; data: BackupScheduleItem[]; timezone?: string }>('/backups/schedules')

export const createBackupSchedule = (data: {
  name: string
  cluster_id: number
  schedule: string
  namespaces?: string[]
  resources?: string[]
  ttl?: string
  storage_location?: string
}) => post<{ code: number; data: BackupScheduleItem }>('/backups/schedules', data)

export const updateBackupSchedule = (id: number, data: Record<string, unknown>) =>
  put<{ code: number; data: BackupScheduleItem }>(`/backups/schedules/${id}`, data)

export const deleteBackupSchedule = (id: number) => del(`/backups/schedules/${id}`)

export const pauseBackupSchedule = (id: number) =>
  post<{ code: number; data: BackupScheduleItem }>(`/backups/schedules/${id}/pause`)

export const resumeBackupSchedule = (id: number, updated_at: string) =>
  post<{ code: number; data: BackupScheduleItem }>(`/backups/schedules/${id}/resume`, { confirm_velero: true, updated_at })

export const clearBackupCron = (id: number) =>
  del<{ code: number; data: BackupScheduleItem }>(`/backups/schedules/${id}/cron`)

export const listBackupRecords = () =>
  get<{ code: number; data: BackupRecordItem[] }>('/backups')

export const getBackupRecord = (id: number) =>
  get<{ code: number; data: BackupRecordItem }>(`/backups/${id}`)

export const createBackupRecord = (data: {
  cluster_id: number
  backup_name: string
  namespaces?: string[]
  project_namespace?: string
  resources?: string[]
  ttl?: string
}) => post<{ code: number; data: BackupRecordItem }>('/backups', data)

export const deleteBackupRecord = (id: number) =>
  del<{ code: number; data: { deleted: number } }>(`/backups/${id}`)

export const batchDeleteBackupRecords = (ids: number[]) =>
  post<{ code: number; data: { deleted: number } }>('/backups/batch-delete', { ids })

export const listRestoreRecords = () =>
  get<{ code: number; data: RestoreRecordItem[] }>('/backups/restores')

export const deleteRestoreRecord = (id: number) =>
  del<{ code: number; data: { deleted: number } }>(`/backups/restores/${id}`)

export const batchDeleteRestoreRecords = (ids: number[]) =>
  post<{ code: number; data: { deleted: number } }>('/backups/restores/batch-delete', { ids })

export const createRestore = (data: {
  backup_id: number
  cluster_id: number
  namespaces?: string[]
}) => post<{ code: number; data: RestoreRecordItem }>('/backups/restore', data)

// ==================== SSO/OAuth ====================

export interface OAuthProvider {
  id: number
  provider: string
  name: string
  enabled: boolean
}

export interface OAuthConfigItem {
  id: number
  provider: string
  name: string
  client_id: string
  redirect_url: string
  auth_url: string
  token_url: string
  userinfo_url: string
  scopes: string
  enabled: boolean
  default_role: number
  has_secret?: boolean
  created_at?: string
  updated_at?: string
}

export const listOAuthProviders = () => {
  return get<{ code: number; data: OAuthProvider[] }>('/oauth/providers')
}

export const initiateOAuthLogin = (provider: string) => {
  return get<{ code: number; data: { auth_url: string; state: string } }>(`/oauth/${provider}/login`)
}

export const listOAuthConfigs = () =>
  get<{ code: number; data: OAuthConfigItem[] }>('/system/oauth/configs')

export const createOAuthConfig = (data: Record<string, unknown>) =>
  post<{ code: number; data: OAuthConfigItem }>('/system/oauth/configs', data)

export const updateOAuthConfig = (id: number, data: Record<string, unknown>) =>
  put<{ code: number; data: OAuthConfigItem }>(`/system/oauth/configs/${id}`, data)

export const deleteOAuthConfig = (id: number) =>
  del(`/system/oauth/configs/${id}`)
