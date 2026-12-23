import { lazy, type ComponentType } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { Button } from 'antd'
import { useExpert } from './stores/mode'
import MainLayout from './layouts/MainLayout'
import Login from './pages/Login'
import { useAuthStore } from './stores/auth'

function PageLoadFailed() {
  return (
    <div role="alert">
      <p>页面加载失败。请检查网络连接，或刷新页面以获取最新版本。</p>
      <Button onClick={() => window.location.reload()}>刷新重试</Button>
    </div>
  )
}

function lazyPage(load: () => Promise<{ default: ComponentType }>) {
  return lazy(() => load().catch(() => ({ default: PageLoadFailed })))
}

const ApplicationCenter = lazyPage(() => import('./pages/apps/Index'))
function Home() {
  const expert = useExpert()
  return <Navigate to={expert ? '/dashboard' : '/apps'} replace />
}
const Dashboard = lazyPage(() => import('./pages/dashboard/Index'))
const ClusterList = lazyPage(() => import('./pages/cluster/List'))
const ClusterDetail = lazyPage(() => import('./pages/cluster/Detail'))
const WorkloadDeployments = lazyPage(() => import('./pages/workload/Deployments'))
const CreateDeployment = lazyPage(() => import('./pages/workload/CreateDeployment'))
const WorkloadPods = lazyPage(() => import('./pages/workload/Pods'))
const WorkloadServices = lazyPage(() => import('./pages/workload/Services'))
const ConfigMaps = lazyPage(() => import('./pages/workload/ConfigMaps'))
const Secrets = lazyPage(() => import('./pages/workload/Secrets'))
const Ingresses = lazyPage(() => import('./pages/workload/Ingresses'))
const GatewayAPI = lazyPage(() => import('./pages/workload/GatewayAPI'))
const Namespaces = lazyPage(() => import('./pages/workload/Namespaces'))
const StatefulSets = lazyPage(() => import('./pages/workload/StatefulSets'))
const DaemonSets = lazyPage(() => import('./pages/workload/DaemonSets'))
const Jobs = lazyPage(() => import('./pages/workload/Jobs'))
const CronJobs = lazyPage(() => import('./pages/workload/CronJobs'))
const ReplicaSets = lazyPage(() => import('./pages/workload/ReplicaSets'))
const CRDs = lazyPage(() => import('./pages/workload/CRDs'))
const PersistentVolumes = lazyPage(() => import('./pages/storage/PersistentVolumes'))
const PersistentVolumeClaims = lazyPage(() => import('./pages/storage/PersistentVolumeClaims'))
const StorageClasses = lazyPage(() => import('./pages/storage/StorageClasses'))
const MonitorOverview = lazyPage(() => import('./pages/monitor/Overview'))
const MonitorDashboard = lazyPage(() => import('./pages/monitor/Dashboard'))
const MonitorAlerts = lazyPage(() => import('./pages/monitor/Alerts'))
const AppStoreList = lazyPage(() => import('./pages/appstore/List'))
const AIDiagnosis = lazyPage(() => import('./pages/aiops/Diagnosis'))
const AISettings = lazyPage(() => import('./pages/aiops/Settings'))
const AIAgent = lazyPage(() => import('./pages/aiops/Agent'))
const AIChanges = lazyPage(() => import('./pages/aiops/Changes'))
const AITools = lazyPage(() => import('./pages/aiops/AITools'))
const MemoryCenter = lazyPage(() => import('./pages/aiops/MemoryCenter'))
const SystemUsers = lazyPage(() => import('./pages/system/Users'))
const SystemUserGroups = lazyPage(() => import('./pages/system/UserGroups'))
const SystemRoles = lazyPage(() => import('./pages/system/Roles'))
const TwoFactorAuth = lazyPage(() => import('./pages/system/TwoFactorAuth'))
const Backup = lazyPage(() => import('./pages/system/Backup'))
const Webhooks = lazyPage(() => import('./pages/system/Webhooks'))
const Modules = lazyPage(() => import('./pages/system/Modules'))
const LoginLogs = lazyPage(() => import('./pages/system/LoginLogs'))
const SSOSettings = lazyPage(() => import('./pages/system/SSO'))
const Profile = lazyPage(() => import('./pages/Profile'))
const Inspection = lazyPage(() => import('./pages/cluster/Inspection'))
const EventForward = lazyPage(() => import('./pages/cluster/EventForward'))
const SchedulerTasks = lazyPage(() => import('./pages/scheduler/Tasks'))
const SchedulerQueues = lazyPage(() => import('./pages/scheduler/Queues'))
const HPAs = lazyPage(() => import('./pages/workload/HPAs'))
const NodePressurePage = lazyPage(() => import('./pages/ops/NodePressure'))
const EventTimelinePage = lazyPage(() => import('./pages/ops/EventTimeline'))
const ResourceGraphPage = lazyPage(() => import('./pages/ops/ResourceGraph'))
const IdleResourcesPage = lazyPage(() => import('./pages/ops/IdleResources'))
const NetworkPolicies = lazyPage(() => import('./pages/workload/NetworkPolicies'))
const ResourceCost = lazyPage(() => import('./pages/monitor/ResourceCost'))
const EnvClone = lazyPage(() => import('./pages/workload/EnvClone'))
const GPUScheduling = lazyPage(() => import('./pages/workload/GPUScheduling'))

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated)
  return isAuthenticated ? <>{children}</> : <Navigate to="/login" replace />
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/"
        element={
          <PrivateRoute>
            <MainLayout />
          </PrivateRoute>
        }
      >
        <Route index element={<Home />} />
        <Route path="apps/*" element={<ApplicationCenter />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="clusters" element={<ClusterList />} />
        <Route path="clusters/:id" element={<ClusterDetail />} />
        <Route path="workloads/deployments" element={<WorkloadDeployments />} />
        <Route path="workloads/deployments/create" element={<CreateDeployment />} />
        <Route path="workloads/pods" element={<WorkloadPods />} />
        <Route path="workloads/services" element={<WorkloadServices />} />
        <Route path="workloads/configmaps" element={<ConfigMaps />} />
        <Route path="workloads/secrets" element={<Secrets />} />
        <Route path="workloads/ingresses" element={<Ingresses />} />
        <Route path="workloads/gateway-api" element={<GatewayAPI />} />
        <Route path="workloads/namespaces" element={<Namespaces />} />
        <Route path="workloads/statefulsets" element={<StatefulSets />} />
        <Route path="workloads/daemonsets" element={<DaemonSets />} />
        <Route path="workloads/jobs" element={<Jobs />} />
        <Route path="workloads/cronjobs" element={<CronJobs />} />
        <Route path="workloads/replicasets" element={<ReplicaSets />} />
        <Route path="workloads/crds" element={<CRDs />} />
        <Route path="storage/pvs" element={<PersistentVolumes />} />
        <Route path="storage/pvcs" element={<PersistentVolumeClaims />} />
        <Route path="storage/storageclasses" element={<StorageClasses />} />
        <Route path="monitor" element={<MonitorOverview />} />
        <Route path="monitor/dashboard" element={<MonitorDashboard />} />
        <Route path="monitor/alerts" element={<MonitorAlerts />} />
        <Route path="appstore" element={<AppStoreList />} />
        <Route path="aiops/agent" element={<AIAgent />} />
        <Route path="aiops/changes" element={<AIChanges />} />
        <Route path="aiops/diagnosis" element={<AIDiagnosis />} />
        <Route path="aiops/tools" element={<AITools />} />
        <Route path="aiops/memories" element={<MemoryCenter />} />
        <Route path="aiops/settings" element={<AISettings />} />
        <Route path="system/users" element={<SystemUsers />} />
        <Route path="system/user-groups" element={<SystemUserGroups />} />
        <Route path="system/roles" element={<SystemRoles />} />
        <Route path="system/2fa" element={<TwoFactorAuth />} />
        <Route path="system/backup" element={<Backup />} />
        <Route path="system/webhooks" element={<Webhooks />} />
        <Route path="system/modules" element={<Modules />} />
        <Route path="system/login-logs" element={<LoginLogs />} />
        <Route path="system/sso" element={<SSOSettings />} />
        <Route path="profile" element={<Profile />} />
        <Route path="cluster/inspection" element={<Inspection />} />
        <Route path="cluster/event-forward" element={<EventForward />} />
        <Route path="scheduler/tasks" element={<SchedulerTasks />} />
        <Route path="scheduler/queues" element={<SchedulerQueues />} />
        <Route path="workloads/hpas" element={<HPAs />} />
        <Route path="monitor/node-pressure" element={<NodePressurePage />} />
        <Route path="ops/events" element={<EventTimelinePage />} />
        <Route path="ops/resource-graph" element={<ResourceGraphPage />} />
        <Route path="ops/idle-resources" element={<IdleResourcesPage />} />
        <Route path="workloads/networkpolicies" element={<NetworkPolicies />} />
        <Route path="monitor/cost" element={<ResourceCost />} />
        <Route path="workloads/env-clone" element={<EnvClone />} />
        <Route path="workloads/gpu" element={<GPUScheduling />} />
      </Route>
    </Routes>
  )
}

export default App
