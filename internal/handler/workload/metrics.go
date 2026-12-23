package workload

import (
	"context"
	"math"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	metricsv1beta1 "k8s.io/metrics/pkg/apis/metrics/v1beta1"
)

// roundTo2 保留两位小数
func roundTo2(f float64) float64 {
	return math.Round(f*100) / 100
}

// GetPodMetrics 获取Pod资源使用指标
func (h *Handler) GetPodMetrics(c *gin.Context) {
	clusterID, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}
	namespace := c.Query("ns")

	client, err := k8s.Manager.GetClient(uint(clusterID))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	ctx := context.Background()

	// 尝试从 metrics API 获取数据
	var podMetrics []PodMetricInfo

	if client.MetricsClient != nil {
		metrics, err := client.MetricsClient.MetricsV1beta1().PodMetricses(namespace).List(ctx, metav1.ListOptions{})
		if err == nil && len(metrics.Items) > 0 {
			// 成功获取到metrics数据
			for _, m := range metrics.Items {
				podMetric := PodMetricInfo{
					Name:      m.Name,
					Namespace: m.Namespace,
					Containers: make([]ContainerMetricInfo, 0),
				}

				var totalCPU, totalMemory int64
				for _, c := range m.Containers {
					cpu := c.Usage.Cpu().MilliValue()
					mem := c.Usage.Memory().Value() / (1024 * 1024) // Convert to Mi
					totalCPU += cpu
					totalMemory += mem

					podMetric.Containers = append(podMetric.Containers, ContainerMetricInfo{
						Name:        c.Name,
						CPUMillis:   cpu,
						MemoryMi:    mem,
					})
				}
				podMetric.TotalCPUMillis = totalCPU
				podMetric.TotalMemoryMi = totalMemory

				podMetrics = append(podMetrics, podMetric)
			}

			response.Success(c, podMetrics)
			return
		}
	}

	// 如果metrics API不可用，返回Pod的requests/limits
	pods, err := client.Clientset.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	for _, pod := range pods.Items {
		podMetric := PodMetricInfo{
			Name:      pod.Name,
			Namespace: pod.Namespace,
			Status:    string(pod.Status.Phase),
			Node:      pod.Spec.NodeName,
			Containers: make([]ContainerMetricInfo, 0),
		}

		var totalCPURequest, totalCPULimit, totalMemRequest, totalMemLimit int64
		for _, c := range pod.Spec.Containers {
			cpuReq := c.Resources.Requests.Cpu().MilliValue()
			cpuLim := c.Resources.Limits.Cpu().MilliValue()
			memReq := c.Resources.Requests.Memory().Value() / (1024 * 1024)
			memLim := c.Resources.Limits.Memory().Value() / (1024 * 1024)

			totalCPURequest += cpuReq
			totalCPULimit += cpuLim
			totalMemRequest += memReq
			totalMemLimit += memLim

			podMetric.Containers = append(podMetric.Containers, ContainerMetricInfo{
				Name:           c.Name,
				Image:          c.Image,
				CPURequestM:    cpuReq,
				CPULimitM:      cpuLim,
				MemoryRequestMi: memReq,
				MemoryLimitMi:  memLim,
			})
		}

		podMetric.CPURequestM = totalCPURequest
		podMetric.CPULimitM = totalCPULimit
		podMetric.MemoryRequestMi = totalMemRequest
		podMetric.MemoryLimitMi = totalMemLimit

		podMetrics = append(podMetrics, podMetric)
	}

	response.Success(c, podMetrics)
}

// GetDeploymentMetrics 获取Deployment资源使用概览
func (h *Handler) GetDeploymentMetrics(c *gin.Context) {
	clusterID, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}
	namespace := c.Query("ns")

	client, err := k8s.Manager.GetClient(uint(clusterID))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	ctx := c.Request.Context()

	// 获取所有Deployments
	deployments, err := client.Clientset.AppsV1().Deployments(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	replicaSets, podMetrics, err := listDeploymentSources(ctx, client, namespace)
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	pods, err := client.Clientset.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Success(c, aggregateDeploymentMetrics(deployments.Items, replicaSets, pods.Items, podMetrics))
}

func listDeploymentSources(ctx context.Context, client *k8s.ClusterClient, namespace string) ([]appsv1.ReplicaSet, []metricsv1beta1.PodMetrics, error) {
	sets, err := client.Clientset.AppsV1().ReplicaSets(namespace).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, nil, err
	}
	// Metrics Server 不可用时仍统计 Pod 数和资源配置。
	var podMetrics []metricsv1beta1.PodMetrics
	if client.MetricsClient != nil {
		metrics, err := client.MetricsClient.MetricsV1beta1().PodMetricses(namespace).List(ctx, metav1.ListOptions{})
		if err == nil {
			podMetrics = metrics.Items
		}
	}

	return sets.Items, podMetrics, nil
}

func aggregateDeploymentMetrics(deployments []appsv1.Deployment, replicaSets []appsv1.ReplicaSet, pods []corev1.Pod, podMetrics []metricsv1beta1.PodMetrics) []DeploymentMetricInfo {
	// 结果按 Deployment 列表顺序固定位置。所有关联都带命名空间，避免跨命名空间同名资源串算。
	result := make([]DeploymentMetricInfo, len(deployments))
	byDeployment := make(map[types.NamespacedName]*DeploymentMetricInfo, len(deployments))
	for i := range deployments {
		deploy := &deployments[i]
		metric := &result[i]
		metric.Name = deploy.Name
		metric.Namespace = deploy.Namespace
		metric.Ready = deploy.Status.ReadyReplicas
		metric.Available = deploy.Status.AvailableReplicas
		if deploy.Spec.Replicas != nil {
			metric.Replicas = *deploy.Spec.Replicas
		}
		byDeployment[types.NamespacedName{Namespace: deploy.Namespace, Name: deploy.Name}] = metric
	}

	// 同一个 Deployment 的新旧 ReplicaSet 指向同一条结果，每个 Pod 只处理一次。
	byReplicaSet := make(map[types.NamespacedName]*DeploymentMetricInfo, len(replicaSets))
	for i := range replicaSets {
		rs := &replicaSets[i]
		for _, owner := range rs.OwnerReferences {
			if owner.Kind == "Deployment" {
				metric := byDeployment[types.NamespacedName{Namespace: rs.Namespace, Name: owner.Name}]
				if metric != nil {
					byReplicaSet[types.NamespacedName{Namespace: rs.Namespace, Name: rs.Name}] = metric
				}
				break
			}
		}
	}
	if len(byReplicaSet) == 0 {
		return result
	}

	usage := make(map[types.NamespacedName]*metricsv1beta1.PodMetrics, len(podMetrics))
	for i := range podMetrics {
		pm := &podMetrics[i]
		usage[types.NamespacedName{Namespace: pm.Namespace, Name: pm.Name}] = pm
	}
	for i := range pods {
		pod := &pods[i]
		var metric *DeploymentMetricInfo
		for _, owner := range pod.OwnerReferences {
			if owner.Kind == "ReplicaSet" {
				metric = byReplicaSet[types.NamespacedName{Namespace: pod.Namespace, Name: owner.Name}]
				break
			}
		}
		if metric == nil {
			continue
		}

		metric.PodCount++
		for j := range pod.Spec.Containers {
			resources := &pod.Spec.Containers[j].Resources
			metric.CPURequestM += resources.Requests.Cpu().MilliValue()
			metric.CPULimitM += resources.Limits.Cpu().MilliValue()
			metric.MemoryRequestMi += resources.Requests.Memory().Value() / (1024 * 1024)
			metric.MemoryLimitMi += resources.Limits.Memory().Value() / (1024 * 1024)
		}
		if pm := usage[types.NamespacedName{Namespace: pod.Namespace, Name: pod.Name}]; pm != nil {
			for j := range pm.Containers {
				metric.CPUUsageM += pm.Containers[j].Usage.Cpu().MilliValue()
				metric.MemoryUsageMi += pm.Containers[j].Usage.Memory().Value() / (1024 * 1024)
			}
		}
	}

	for i := range result {
		metric := &result[i]
		if metric.CPURequestM > 0 {
			metric.CPUUsagePercent = roundTo2(float64(metric.CPUUsageM) / float64(metric.CPURequestM) * 100)
		}
		if metric.MemoryRequestMi > 0 {
			metric.MemoryUsagePercent = roundTo2(float64(metric.MemoryUsageMi) / float64(metric.MemoryRequestMi) * 100)
		}
	}
	return result
}

// podRequests 按容器换算 Mi 后再累加，保持节点、成本和概览的统计口径一致。
type podRequests struct {
	count    int
	cpuM     int64
	memoryMi int64
}

func (r *podRequests) add(pod *corev1.Pod) {
	r.count++
	for i := range pod.Spec.Containers {
		requests := pod.Spec.Containers[i].Resources.Requests
		if cpu, ok := requests[corev1.ResourceCPU]; ok {
			r.cpuM += cpu.MilliValue()
		}
		if memory, ok := requests[corev1.ResourceMemory]; ok {
			r.memoryMi += memory.Value() / (1024 * 1024)
		}
	}
}

// groupedPodRequests 只保留各组汇总数据。任意页失败时丢弃部分统计，由调用方回退到按组读取。
func groupedPodRequests(ctx context.Context, client *k8s.ClusterClient, selector string, group func(*corev1.Pod) string) map[string]podRequests {
	totals := make(map[string]podRequests)
	pods := client.Clientset.CoreV1().Pods("")
	opts := metav1.ListOptions{Limit: 500, FieldSelector: selector}
	for ctx.Err() == nil {
		page, err := pods.List(ctx, opts)
		if err != nil {
			return nil
		}
		for i := range page.Items {
			pod := &page.Items[i]
			key := group(pod)
			if key == "" {
				continue
			}
			r := totals[key]
			r.add(pod)
			totals[key] = r
		}
		if page.Continue == "" {
			return totals
		}
		opts.Continue = page.Continue
	}
	return nil
}

// GetNodeMetrics 获取节点资源使用指标
func (h *Handler) GetNodeMetrics(c *gin.Context) {
	clusterID, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	client, err := k8s.Manager.GetClient(uint(clusterID))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	ctx := c.Request.Context()
	nodes, err := client.Clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Success(c, collectNodeMetrics(ctx, client, nodes.Items))
}

func collectNodeMetrics(ctx context.Context, client *k8s.ClusterClient, nodes []corev1.Node) []NodeMetricInfo {
	var requests map[string]podRequests
	var metrics *metricsv1beta1.NodeMetricsList
	if len(nodes) > 1 {
		requests = groupedPodRequests(ctx, client, "", func(pod *corev1.Pod) string { return pod.Spec.NodeName })
		metrics = listNodeUsage(ctx, client)
	}
	return nodeMetricDetails(ctx, client, nodes, requests, metrics)
}

func listNodeUsage(ctx context.Context, client *k8s.ClusterClient) *metricsv1beta1.NodeMetricsList {
	if client.MetricsClient == nil || ctx.Err() != nil {
		return nil
	}
	metrics, err := client.MetricsClient.MetricsV1beta1().NodeMetricses().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil
	}
	return metrics
}

func nodeMetricDetails(ctx context.Context, client *k8s.ClusterClient, nodes []corev1.Node, requests map[string]podRequests, metrics *metricsv1beta1.NodeMetricsList) []NodeMetricInfo {
	result := make([]NodeMetricInfo, 0, len(nodes))
	var usage map[string]corev1.ResourceList
	if metrics != nil {
		usage = make(map[string]corev1.ResourceList, len(metrics.Items))
		for i := range metrics.Items {
			usage[metrics.Items[i].Name] = metrics.Items[i].Usage
		}
	}

	for i := range nodes {
		if ctx.Err() != nil {
			break
		}
		node := &nodes[i]
		metric := NodeMetricInfo{
			Name:             node.Name,
			IP:               getNodeIP(node.Status.Addresses),
			CPUCapacityM:     node.Status.Capacity.Cpu().MilliValue(),
			MemoryCapacityMi: node.Status.Capacity.Memory().Value() / (1024 * 1024),
			PodCapacity:      int(node.Status.Capacity.Pods().Value()),
		}
		for _, cond := range node.Status.Conditions {
			if cond.Type == corev1.NodeReady {
				metric.Ready = cond.Status == corev1.ConditionTrue
			}
		}

		// 单节点及批量读取失败时保留原有查询方式，两类请求独立回退。
		allocated := requests[node.Name]
		if requests == nil {
			pods, err := client.Clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{
				FieldSelector: "spec.nodeName=" + node.Name,
			})
			if err == nil {
				for j := range pods.Items {
					allocated.add(&pods.Items[j])
				}
			}
		}
		metric.PodCount = allocated.count
		metric.CPUAllocatedM = allocated.cpuM
		metric.MemoryAllocatedMi = allocated.memoryMi

		actual := usage[node.Name]
		if usage == nil && client.MetricsClient != nil && ctx.Err() == nil {
			nm, err := client.MetricsClient.MetricsV1beta1().NodeMetricses().Get(ctx, node.Name, metav1.GetOptions{})
			if err == nil {
				actual = nm.Usage
			}
		}
		if actual != nil {
			metric.CPUUsageM = actual.Cpu().MilliValue()
			metric.MemoryUsageMi = actual.Memory().Value() / (1024 * 1024)
		}
		if metric.CPUCapacityM > 0 {
			metric.CPUAllocatedPercent = roundTo2(float64(metric.CPUAllocatedM) / float64(metric.CPUCapacityM) * 100)
			metric.CPUUsagePercent = roundTo2(float64(metric.CPUUsageM) / float64(metric.CPUCapacityM) * 100)
		}
		if metric.MemoryCapacityMi > 0 {
			metric.MemoryAllocatedPercent = roundTo2(float64(metric.MemoryAllocatedMi) / float64(metric.MemoryCapacityMi) * 100)
			metric.MemoryUsagePercent = roundTo2(float64(metric.MemoryUsageMi) / float64(metric.MemoryCapacityMi) * 100)
		}
		result = append(result, metric)
	}
	return result
}

// GetClusterOverview 获取集群资源概览
func (h *Handler) GetClusterOverview(c *gin.Context) {
	clusterID, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	client, err := k8s.Manager.GetClient(uint(clusterID))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	ctx := c.Request.Context()
	nodes, err := client.Clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	pods, err := client.Clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	deployments, err := client.Clientset.AppsV1().Deployments("").List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	nodeMetrics := listNodeUsage(ctx, client)
	if c.Query("dashboard") != "1" {
		response.Success(c, aggregateClusterOverview(nodes.Items, pods.Items, len(deployments.Items), nodeMetrics, nil))
		return
	}

	// 监控页在同一请求内复用概览已读取的资源，无需再次拉取节点、Pod 和 Deployment。
	sets, podMetrics, err := listDeploymentSources(ctx, client, "")
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}
	byNode := make(map[string]podRequests, len(nodes.Items))
	overview := aggregateClusterOverview(nodes.Items, pods.Items, len(deployments.Items), nodeMetrics, byNode)
	response.Success(c, struct {
		ClusterOverview
		Deployments []DeploymentMetricInfo `json:"deployments"`
		Nodes       []NodeMetricInfo       `json:"nodes"`
	}{
		ClusterOverview: overview,
		Deployments:     aggregateDeploymentMetrics(deployments.Items, sets, pods.Items, podMetrics),
		Nodes:           nodeMetricDetails(ctx, client, nodes.Items, byNode, nodeMetrics),
	})
}

func aggregateClusterOverview(nodes []corev1.Node, pods []corev1.Pod, deploymentCount int, metrics *metricsv1beta1.NodeMetricsList, byNode map[string]podRequests) ClusterOverview {
	overview := ClusterOverview{NodeCount: len(nodes), DeploymentCount: deploymentCount, PodCount: len(pods)}
	for i := range nodes {
		capacity := nodes[i].Status.Capacity
		overview.CPUCapacityM += capacity.Cpu().MilliValue()
		overview.MemoryCapacityMi += capacity.Memory().Value() / (1024 * 1024)
	}

	for i := range pods {
		pod := &pods[i]
		var allocated podRequests
		allocated.add(pod)
		overview.CPUAllocatedM += allocated.cpuM
		overview.MemoryAllocatedMi += allocated.memoryMi
		if name := pod.Spec.NodeName; byNode != nil && name != "" {
			total := byNode[name]
			total.count++
			total.cpuM += allocated.cpuM
			total.memoryMi += allocated.memoryMi
			byNode[name] = total
		}
		switch pod.Status.Phase {
		case corev1.PodRunning:
			overview.PodRunning++
		case corev1.PodPending:
			overview.PodPending++
		case corev1.PodSucceeded:
			overview.PodSucceeded++
		case corev1.PodFailed:
			overview.PodFailed++
		}
	}

	if metrics != nil {
		for i := range metrics.Items {
			usage := metrics.Items[i].Usage
			overview.CPUUsageM += usage.Cpu().MilliValue()
			overview.MemoryUsageMi += usage.Memory().Value() / (1024 * 1024)
		}
	}
	if overview.CPUCapacityM > 0 {
		overview.CPUAllocatedPercent = roundTo2(float64(overview.CPUAllocatedM) / float64(overview.CPUCapacityM) * 100)
		overview.CPUUsagePercent = roundTo2(float64(overview.CPUUsageM) / float64(overview.CPUCapacityM) * 100)
	}
	if overview.MemoryCapacityMi > 0 {
		overview.MemoryAllocatedPercent = roundTo2(float64(overview.MemoryAllocatedMi) / float64(overview.MemoryCapacityMi) * 100)
		overview.MemoryUsagePercent = roundTo2(float64(overview.MemoryUsageMi) / float64(overview.MemoryCapacityMi) * 100)
	}
	return overview
}

// 辅助函数
func getNodeIP(addresses []corev1.NodeAddress) string {
	for _, addr := range addresses {
		if addr.Type == "InternalIP" {
			return addr.Address
		}
	}
	return ""
}

// 数据结构定义
type PodMetricInfo struct {
	Name            string               `json:"name"`
	Namespace       string               `json:"namespace"`
	Status          string               `json:"status,omitempty"`
	Node            string               `json:"node,omitempty"`
	TotalCPUMillis  int64                `json:"total_cpu_millis,omitempty"`
	TotalMemoryMi   int64                `json:"total_memory_mi,omitempty"`
	CPURequestM     int64                `json:"cpu_request_m,omitempty"`
	CPULimitM       int64                `json:"cpu_limit_m,omitempty"`
	MemoryRequestMi int64                `json:"memory_request_mi,omitempty"`
	MemoryLimitMi   int64                `json:"memory_limit_mi,omitempty"`
	Containers      []ContainerMetricInfo `json:"containers"`
}

type ContainerMetricInfo struct {
	Name            string `json:"name"`
	Image           string `json:"image,omitempty"`
	CPUMillis       int64  `json:"cpu_millis,omitempty"`
	MemoryMi        int64  `json:"memory_mi,omitempty"`
	CPURequestM     int64  `json:"cpu_request_m,omitempty"`
	CPULimitM       int64  `json:"cpu_limit_m,omitempty"`
	MemoryRequestMi int64  `json:"memory_request_mi,omitempty"`
	MemoryLimitMi   int64  `json:"memory_limit_mi,omitempty"`
}

type DeploymentMetricInfo struct {
	Name                 string  `json:"name"`
	Namespace            string  `json:"namespace"`
	Replicas             int32   `json:"replicas"`
	Ready                int32   `json:"ready"`
	Available            int32   `json:"available"`
	PodCount             int     `json:"pod_count"`
	CPURequestM          int64   `json:"cpu_request_m"`
	CPULimitM            int64   `json:"cpu_limit_m"`
	MemoryRequestMi      int64   `json:"memory_request_mi"`
	MemoryLimitMi        int64   `json:"memory_limit_mi"`
	CPUUsageM            int64   `json:"cpu_usage_m"`
	MemoryUsageMi        int64   `json:"memory_usage_mi"`
	CPUUsagePercent      float64 `json:"cpu_usage_percent"`
	MemoryUsagePercent   float64 `json:"memory_usage_percent"`
}

type NodeMetricInfo struct {
	Name                    string  `json:"name"`
	IP                      string  `json:"ip"`
	Ready                   bool    `json:"ready"`
	CPUCapacityM            int64   `json:"cpu_capacity_m"`
	MemoryCapacityMi        int64   `json:"memory_capacity_mi"`
	PodCapacity             int     `json:"pod_capacity"`
	PodCount                int     `json:"pod_count"`
	CPUAllocatedM           int64   `json:"cpu_allocated_m"`
	MemoryAllocatedMi       int64   `json:"memory_allocated_mi"`
	CPUAllocatedPercent     float64 `json:"cpu_allocated_percent"`
	MemoryAllocatedPercent  float64 `json:"memory_allocated_percent"`
	CPUUsageM               int64   `json:"cpu_usage_m"`
	MemoryUsageMi           int64   `json:"memory_usage_mi"`
	CPUUsagePercent         float64 `json:"cpu_usage_percent"`
	MemoryUsagePercent      float64 `json:"memory_usage_percent"`
}

type ClusterOverview struct {
	NodeCount              int     `json:"node_count"`
	DeploymentCount        int     `json:"deployment_count"`
	PodCount               int     `json:"pod_count"`
	PodRunning             int     `json:"pod_running"`
	PodPending             int     `json:"pod_pending"`
	PodSucceeded           int     `json:"pod_succeeded"`
	PodFailed              int     `json:"pod_failed"`
	CPUCapacityM           int64   `json:"cpu_capacity_m"`
	MemoryCapacityMi       int64   `json:"memory_capacity_mi"`
	CPUAllocatedM          int64   `json:"cpu_allocated_m"`
	MemoryAllocatedMi      int64   `json:"memory_allocated_mi"`
	CPUAllocatedPercent    float64 `json:"cpu_allocated_percent"`
	MemoryAllocatedPercent float64 `json:"memory_allocated_percent"`
	CPUUsageM              int64   `json:"cpu_usage_m"`
	MemoryUsageMi          int64   `json:"memory_usage_mi"`
	CPUUsagePercent        float64 `json:"cpu_usage_percent"`
	MemoryUsagePercent     float64 `json:"memory_usage_percent"`
}
