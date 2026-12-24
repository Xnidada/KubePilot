interface ResourceFields {
  cpuRequest?: string
  cpuLimit?: string
  memoryRequest?: string
  memoryLimit?: string
}

export function formResources(values: ResourceFields) {
  return {
    cpu_request: values.cpuRequest?.trim() || undefined,
    cpu_limit: values.cpuLimit?.trim() || undefined,
    memory_request: values.memoryRequest?.trim() || undefined,
    memory_limit: values.memoryLimit?.trim() || undefined,
  }
}

export interface SetFields extends ResourceFields {
  name: string
  namespace: string
  image: string
  port?: number
  serviceName?: string
  replicas?: number
}

export function setPayload(kind: 'statefulsets' | 'daemonsets', values: SetFields) {
  const { name, namespace, image, port } = values
  return {
    name, namespace, image,
    ports: [{ containerPort: port ?? 80 }],
    resources: formResources(values),
    ...(kind === 'statefulsets' ? {
      replicas: values.replicas ?? 1,
      service_name: values.serviceName?.trim() || name,
    } : {}),
  }
}
