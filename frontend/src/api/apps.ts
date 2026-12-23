import { get, post, put } from './request'

interface Reply<T> {
  code: number
  message: string
  data: T
}
export interface Target {
  cluster: number
  ns: string
}
export interface Identity {
  uid: string
  generation: number
}
export interface Capacity {
  cpu: number
  memory: number
}
export interface ScalePolicy {
  min: number
  max: number
  cpu: number
}
export interface Volume {
  uid?: string
  mount: string
  size?: number
  existing?: string
  class?: string
}
export interface Variable {
  name: string
  value: string
  secret?: boolean
  remove?: boolean
}
export interface CatalogItem {
  id: string
  name: string
  category: string
  image: string
  port: number
  memory: number
  description: string
  inputs?: (Variable & { label: string })[]
  internal?: boolean
  mount?: string
}
export interface Options {
  classes: { name: string; default: boolean; reclaim: string; local: boolean }[]
  ingresses: string[]
  claims: { uid?: string; class?: string; sourceApp?: string; name: string; size: string; status: string }[]
  registries: string[]
  certs: string[]
  warnings: string[] | null
  grants: Record<string, boolean>
}
export type Access = 'internal' | 'node' | 'domain' | 'external'
export interface Install {
  name: string
  image: string
  port: number
  access: Access
  replicas: number
  resources: Capacity
  env?: Variable[]
  storage?: Volume
  scale?: ScalePolicy
  pullSecret?: string
  template?: string
  domain?: string
  ingressClass?: string
  tls?: string
  healthPath?: string
}
export interface Update extends Identity {
  container: string
  image?: string
  restart?: boolean
  env?: Variable[]
  resources?: Capacity
  storage?: Volume
  pullSecret?: string
}
export interface ContainerInfo extends Capacity {
  name: string
  image: string
  env: { name: string; source: string }[]
  ports?: number[]
  requestCPU: number
  requestMemory: number
}
export interface PodInfo {
  name: string
  status: string
  reason: string
  revision: string
  ready: number
  total: number
  restarts: number
  containers: string[]
  cpu?: number
  memory?: number
}
interface Related {
  resourceVersion?: string
  name: string
  uid: string
  managed: boolean
}
export interface Entry extends Related {
  type: string
  endpoints?: number
  ports: {
    port: number
    target: string
    nodePort: number
    internal: string
    external: string
    appProtocol?: string
    protocol: string
  }[]
}
export interface Domain {
  backendValid?: boolean
  resourceVersion?: string
  host: string
  ingress: string
  uid: string
  class: string
  tls: string
  managed: boolean
  addresses: string[]
}
export interface Details extends Identity {
  name: string
  namespace: string
  created: string
  status: string
  desired: number
  ready: number
  updated: number
  observed: number
  available: number
  managed: boolean
  template?: string
  access?: Access
  revision: string
  reason?: string
  strategy: string
  containers: ContainerInfo[]
  services?: Entry[]
  domains?: Domain[]
  pods?: PodInfo[]
  volumes: { name: string; type: string; mounts: string[]; status?: string; size?: string; class?: string }[]
  policies?: (Related & { min: number; max: number })[]
  warnings?: string[]
  usage?: Capacity & { measured: number }
}
export interface Check {
  steps: string[]
  warnings?: string[]
}
interface Result {
  resume?: Record<string, unknown>
  uid?: string
  partial?: boolean
  completed: string[]
  remaining?: string[]
}
const base = (t: Target) => `/clusters/${t.cluster}/workloads/apps/${encodeURIComponent(t.ns)}`
const detail = (t: Target, name: string) => `${base(t)}/detail/${encodeURIComponent(name)}`
export const catalog = () => get<Reply<CatalogItem[]>>('/appstore/templates')
export const options = (t: Target) => get<Reply<Options>>(`${base(t)}/options`)
export const preview = (t: Target, data: Install) => post<Reply<Check>>(`${base(t)}/preview`, data)
export const deploy = (t: Target, data: Install & { resume?: Record<string, unknown> }) =>
  post<Reply<Result>>(`${base(t)}/deploy`, data)
export const saveCredential = (t: Target, data: Record<string, string>) =>
  post<Reply<{ name: string }>>(`${base(t)}/credentials`, data)
export const inspect = (t: Target, name: string, signal?: AbortSignal) =>
  get<Reply<Details>>(detail(t, name), { signal })
export const update = (t: Target, name: string, data: Update) => put<Reply<Identity>>(detail(t, name), data)
export const addEntry = (t: Target, name: string, data: Record<string, unknown>) =>
  post<Reply<unknown>>(`${detail(t, name)}/network`, data)
export const addScale = (t: Target, name: string, data: ScalePolicy & Identity) =>
  post<Reply<unknown>>(`${detail(t, name)}/scale-policy`, data)
export const checkDNS = (t: Target, name: string, d: Domain) =>
  get<Reply<{ status: string; ips: string[] }>>(`${detail(t, name)}/dns`, {
    params: { ingress: d.ingress, host: d.host },
  })
export const remove = (t: Target, name: string, data: Identity & { confirm: string; related: string[] }) =>
  post<Reply<Result>>(`${detail(t, name)}/remove`, data)
export const checkReach = (t: Target, name: string, uid: string, serviceUID: string) =>
  get<Reply<{ status: string; reason?: string; code?: number; address?: string }>>(`${detail(t, name)}/reach`, {
    params: { uid, serviceUID },
    timeout: 10000,
  })
