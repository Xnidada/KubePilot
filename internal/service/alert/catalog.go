package alert

import (
	"encoding/json"

	"github.com/kubepilot/kubepilot/internal/model"
	"gorm.io/gorm"
)

// BuiltinMetricCatalog is deliberately data-driven so the UI and API can
// expose one consistent list of supported metrics and units.
var BuiltinMetricCatalog = []model.MetricDefinition{
	{Key: "node.cpu.usage", Name: "节点 CPU 使用率", Description: "节点 CPU 使用率", Source: "builtin", ResourceTypes: `["node"]`, Unit: "%", Aggregation: "avg", Recommended: `{"warning":80,"critical":90}`},
	{Key: "node.memory.usage", Name: "节点内存使用率", Description: "节点内存使用率", Source: "builtin", ResourceTypes: `["node"]`, Unit: "%", Aggregation: "avg", Recommended: `{"warning":80,"critical":90}`},
	{Key: "node.condition", Name: "节点健康状态", Description: "节点 Ready、压力与不可调度状态", Source: "builtin", ResourceTypes: `["node"]`, Unit: "state", Aggregation: "latest"},
	{Key: "pod.cpu.usage", Name: "Pod CPU 使用量", Description: "Pod 容器 CPU 使用量", Source: "builtin", ResourceTypes: `["pod"]`, Unit: "m", Aggregation: "sum"},
	{Key: "pod.memory.usage", Name: "Pod 内存使用量", Description: "Pod 容器内存使用量", Source: "builtin", ResourceTypes: `["pod"]`, Unit: "Mi", Aggregation: "sum"},
	{Key: "pod.restarts", Name: "Pod 重启次数", Description: "Pod 容器累计重启次数", Source: "builtin", ResourceTypes: `["pod"]`, Unit: "count", Aggregation: "sum"},
	{Key: "pod.ready", Name: "Pod Ready 状态", Description: "Pod 是否处于 Ready 状态", Source: "builtin", ResourceTypes: `["pod"]`, Unit: "state", Aggregation: "latest"},
	{Key: "deployment.availability", Name: "Deployment 可用副本率", Description: "Deployment 可用副本与期望副本比值", Source: "builtin", ResourceTypes: `["deployment"]`, Unit: "%", Aggregation: "latest"},
	{Key: "deployment.rollout", Name: "Deployment 发布状态", Description: "Deployment 发布是否完成", Source: "builtin", ResourceTypes: `["deployment"]`, Unit: "state", Aggregation: "latest"},
	{Key: "service.backends", Name: "Service 后端数量", Description: "Service 可用后端地址数量", Source: "builtin", ResourceTypes: `["service"]`, Unit: "count", Aggregation: "latest"},
	{Key: "pvc.usage", Name: "PVC 使用率", Description: "PVC 容量使用率（Prometheus）", Source: "prometheus", Query: `100 * (1 - kubelet_volume_stats_available_bytes / kubelet_volume_stats_capacity_bytes)`, ResourceTypes: `["pvc"]`, Unit: "%", Aggregation: "latest"},
	{Key: "node.network.receive", Name: "节点网络接收速率", Description: "节点网络接收字节速率（Prometheus）", Source: "prometheus", Query: `sum by (instance) (rate(node_network_receive_bytes_total{device!~"lo|veth.*"}[5m]))`, ResourceTypes: `["node"]`, Unit: "bytes/s", Aggregation: "rate"},
	{Key: "node.network.transmit", Name: "节点网络发送速率", Description: "节点网络发送字节速率（Prometheus）", Source: "prometheus", Query: `sum by (instance) (rate(node_network_transmit_bytes_total{device!~"lo|veth.*"}[5m]))`, ResourceTypes: `["node"]`, Unit: "bytes/s", Aggregation: "rate"},
	{Key: "pod.network.receive", Name: "Pod 网络接收速率", Description: "Pod 网络接收字节速率（Prometheus）", Source: "prometheus", Query: `sum by (namespace,pod) (rate(container_network_receive_bytes_total[5m]))`, ResourceTypes: `["pod"]`, Unit: "bytes/s", Aggregation: "rate"},
	{Key: "pod.network.transmit", Name: "Pod 网络发送速率", Description: "Pod 网络发送字节速率（Prometheus）", Source: "prometheus", Query: `sum by (namespace,pod) (rate(container_network_transmit_bytes_total[5m]))`, ResourceTypes: `["pod"]`, Unit: "bytes/s", Aggregation: "rate"},
	{Key: "ingress.http5xx", Name: "Ingress 5xx 比例", Description: "Ingress HTTP 5xx 请求比例（Prometheus）", Source: "prometheus", Query: `sum(rate(nginx_ingress_controller_requests{status=~"5.."}[5m])) / clamp_min(sum(rate(nginx_ingress_controller_requests[5m])), 1) * 100`, ResourceTypes: `["ingress"]`, Unit: "%", Aggregation: "rate"},
	{Key: "promql", Name: "PromQL 自定义指标", Description: "执行经过权限和超时限制的 PromQL", Source: "prometheus", ResourceTypes: `["cluster","node","pod","workload","service"]`, Unit: "custom", Aggregation: "query"},
}

func EnsureMetricCatalog(db *gorm.DB) error {
	for _, definition := range BuiltinMetricCatalog {
		var existing model.MetricDefinition
		result := db.Where("key = ?", definition.Key).Find(&existing)
		if result.Error == nil && result.RowsAffected > 0 {
			updates := map[string]any{
				"name": definition.Name, "description": definition.Description,
				"source": definition.Source, "query": definition.Query, "resource_types": definition.ResourceTypes,
				"unit": definition.Unit, "aggregation": definition.Aggregation,
				"recommended": definition.Recommended, "enabled": true,
			}
			if err := db.Model(&existing).Updates(updates).Error; err != nil {
				return err
			}
			continue
		}
		if result.Error != nil {
			return result.Error
		}
		definition.Enabled = true
		definition.Version = 1
		if err := db.Create(&definition).Error; err != nil {
			return err
		}
	}
	return nil
}

func parseJSONMap(raw string) map[string]string {
	var values map[string]string
	if json.Unmarshal([]byte(raw), &values) != nil {
		return map[string]string{}
	}
	return values
}
