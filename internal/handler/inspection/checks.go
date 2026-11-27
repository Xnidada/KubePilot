package inspection

import "strings"

// CheckDefinition is a deterministic, evidence-producing inspection control.
// The AI layer may explain its output, but never changes the control result.
type CheckDefinition struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Category    string `json:"category"`
	Resource    string `json:"resource"`
	CheckType   string `json:"check_type"`
	Severity    string `json:"severity"`
	Description string `json:"description"`
	Remediation string `json:"remediation"`
}

var builtinChecks = []CheckDefinition{
	{ID: "node.health", Name: "节点健康", Category: "reliability", Resource: "node", CheckType: "health", Severity: "critical", Description: "检查节点 Ready、压力和不可调度状态", Remediation: "检查 kubelet、节点资源和 taint，恢复节点 Ready 后复测。"},
	{ID: "node.capacity", Name: "节点容量", Category: "capacity", Resource: "node", CheckType: "capacity", Severity: "high", Description: "检查 CPU、内存和 Pod 容量分配率", Remediation: "扩容节点或降低 requests，避免资源分配率持续过高。"},
	{ID: "pod.health", Name: "Pod 健康", Category: "reliability", Resource: "pod", CheckType: "health", Severity: "high", Description: "检查 Pod 阶段、Ready、重启和容器状态", Remediation: "结合事件、日志和探针配置处理 Pending、CrashLoop 或未就绪容器。"},
	{ID: "pod.resources", Name: "Pod 资源治理", Category: "capacity", Resource: "pod", CheckType: "capacity", Severity: "medium", Description: "检查容器 requests/limits 和资源配置完整性", Remediation: "为生产容器补充合理的 CPU、内存 requests/limits。"},
	{ID: "pod.security", Name: "Pod 安全基线", Category: "security", Resource: "pod", CheckType: "security", Severity: "high", Description: "检查 privileged、root、hostNetwork、hostPath 等高风险配置", Remediation: "遵循 Pod Security Standards，去除不必要的特权和宿主机访问。"},
	{ID: "deployment.rollout", Name: "Deployment 发布健康", Category: "reliability", Resource: "deployment", CheckType: "rollout", Severity: "high", Description: "检查期望、副本、更新和可用状态", Remediation: "检查 ReplicaSet、事件、镜像和探针，完成失败发布的回滚或修复。"},
	{ID: "deployment.probes", Name: "Deployment 探针", Category: "reliability", Resource: "deployment", CheckType: "configuration", Severity: "medium", Description: "检查容器是否配置 readiness/liveness 探针", Remediation: "为长期运行服务配置可验证的 readiness 和 liveness 探针。"},
	{ID: "service.backends", Name: "Service 后端", Category: "network", Resource: "service", CheckType: "network", Severity: "high", Description: "检查 Service selector 和 EndpointSlice 后端", Remediation: "核对 selector、Pod labels 和端口，确保 Service 存在可用后端。"},
	{ID: "service.exposure", Name: "Service 暴露面", Category: "security", Resource: "service", CheckType: "security", Severity: "medium", Description: "识别 NodePort/LoadBalancer 等外部暴露服务", Remediation: "确认外部暴露是否必要，并使用访问控制和 TLS。"},
	{ID: "namespace.health", Name: "Namespace 健康", Category: "reliability", Resource: "namespace", CheckType: "health", Severity: "medium", Description: "检查命名空间 Active/Terminating 状态", Remediation: "排查阻塞命名空间删除的 finalizer 和残留资源。"},
	{ID: "namespace.quotas", Name: "Namespace 配额", Category: "capacity", Resource: "namespace", CheckType: "capacity", Severity: "medium", Description: "检查生产命名空间是否配置 ResourceQuota/LimitRange", Remediation: "为多租户或生产命名空间设置 ResourceQuota 与 LimitRange。"},
	{ID: "statefulset.rollout", Name: "StatefulSet 发布健康", Category: "reliability", Resource: "statefulset", CheckType: "rollout", Severity: "high", Description: "检查 StatefulSet 副本、更新和就绪状态", Remediation: "检查有序发布、PVC、探针和 Pod 事件，恢复期望副本。"},
	{ID: "daemonset.rollout", Name: "DaemonSet 节点覆盖", Category: "reliability", Resource: "daemonset", CheckType: "rollout", Severity: "high", Description: "检查 DaemonSet 是否覆盖目标节点并完成更新", Remediation: "检查节点 taint、selector、镜像和更新状态。"},
	{ID: "ingress.backends", Name: "Ingress 后端", Category: "network", Resource: "ingress", CheckType: "network", Severity: "high", Description: "检查 Ingress 规则是否引用存在的 Service 后端", Remediation: "核对 host、path、Service 名称和端口，确保入口路由可达。"},
	{ID: "ingress.tls", Name: "Ingress TLS", Category: "security", Resource: "ingress", CheckType: "security", Severity: "medium", Description: "检查 Ingress 是否配置 TLS 覆盖业务域名", Remediation: "为生产域名配置有效 TLS Secret，并定期轮换证书。"},
	{ID: "pvc.health", Name: "PVC 存储健康", Category: "storage", Resource: "pvc", CheckType: "storage", Severity: "high", Description: "检查 PersistentVolumeClaim 是否 Bound", Remediation: "检查 StorageClass、PV 容量和 provisioner，处理 Pending/Lost PVC。"},
	{ID: "job.completion", Name: "Job 完成状态", Category: "reliability", Resource: "job", CheckType: "availability", Severity: "medium", Description: "检查 Job 成功、失败和活动 Pod 状态", Remediation: "查看 Job 事件和 Pod 日志，处理失败重试或超时。"},
	{ID: "cronjob.schedule", Name: "CronJob 调度", Category: "reliability", Resource: "cronjob", CheckType: "availability", Severity: "medium", Description: "检查 CronJob 调度表达式、暂停和最近执行状态", Remediation: "核对 schedule、suspend 和最近 Job，修复未触发的任务。"},
	{ID: "configmap.health", Name: "ConfigMap 配置", Category: "configuration", Resource: "configmap", CheckType: "configuration", Severity: "low", Description: "检查 ConfigMap 是否为空以及配置对象是否可读取", Remediation: "删除空配置对象并核对应用引用的 key。"},
	{ID: "secret.health", Name: "Secret 配置", Category: "security", Resource: "secret", CheckType: "security", Severity: "medium", Description: "检查 Secret 是否为空，不读取或输出 Secret 值", Remediation: "删除空 Secret，使用最小权限和轮换策略管理凭据。"},
}

func builtinCheck(id string) (CheckDefinition, bool) {
	id = strings.TrimSpace(id)
	for _, check := range builtinChecks {
		if check.ID == id {
			return check, true
		}
	}
	return CheckDefinition{}, false
}

func checksForResource(resource string) []CheckDefinition {
	resource = strings.ToLower(strings.TrimSpace(resource))
	result := make([]CheckDefinition, 0)
	for _, check := range builtinChecks {
		if check.Resource == resource {
			result = append(result, check)
		}
	}
	return result
}
