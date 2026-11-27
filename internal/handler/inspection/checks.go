package inspection

import "strings"

// CheckDefinition is a deterministic, evidence-producing inspection control.
// The AI layer may explain its output, but never changes the control result.
type CheckDefinition struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Category    string `json:"category"`
	Resource    string `json:"resource"`
	Severity    string `json:"severity"`
	Description string `json:"description"`
	Remediation string `json:"remediation"`
}

var builtinChecks = []CheckDefinition{
	{ID: "node.health", Name: "节点健康", Category: "reliability", Resource: "node", Severity: "critical", Description: "检查节点 Ready、压力和不可调度状态", Remediation: "检查 kubelet、节点资源和 taint，恢复节点 Ready 后复测。"},
	{ID: "node.capacity", Name: "节点容量", Category: "capacity", Resource: "node", Severity: "high", Description: "检查 CPU、内存和 Pod 容量分配率", Remediation: "扩容节点或降低 requests，避免资源分配率持续过高。"},
	{ID: "pod.health", Name: "Pod 健康", Category: "reliability", Resource: "pod", Severity: "high", Description: "检查 Pod 阶段、Ready、重启和容器状态", Remediation: "结合事件、日志和探针配置处理 Pending、CrashLoop 或未就绪容器。"},
	{ID: "pod.resources", Name: "Pod 资源治理", Category: "capacity", Resource: "pod", Severity: "medium", Description: "检查容器 requests/limits 和资源配置完整性", Remediation: "为生产容器补充合理的 CPU、内存 requests/limits。"},
	{ID: "pod.security", Name: "Pod 安全基线", Category: "security", Resource: "pod", Severity: "high", Description: "检查 privileged、root、hostNetwork、hostPath 等高风险配置", Remediation: "遵循 Pod Security Standards，去除不必要的特权和宿主机访问。"},
	{ID: "deployment.rollout", Name: "Deployment 发布健康", Category: "reliability", Resource: "deployment", Severity: "high", Description: "检查期望、副本、更新和可用状态", Remediation: "检查 ReplicaSet、事件、镜像和探针，完成失败发布的回滚或修复。"},
	{ID: "deployment.probes", Name: "Deployment 探针", Category: "reliability", Resource: "deployment", Severity: "medium", Description: "检查容器是否配置 readiness/liveness 探针", Remediation: "为长期运行服务配置可验证的 readiness 和 liveness 探针。"},
	{ID: "service.backends", Name: "Service 后端", Category: "network", Resource: "service", Severity: "high", Description: "检查 Service selector 和 EndpointSlice 后端", Remediation: "核对 selector、Pod labels 和端口，确保 Service 存在可用后端。"},
	{ID: "service.exposure", Name: "Service 暴露面", Category: "security", Resource: "service", Severity: "medium", Description: "识别 NodePort/LoadBalancer 等外部暴露服务", Remediation: "确认外部暴露是否必要，并使用访问控制和 TLS。"},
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
