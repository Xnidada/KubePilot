package workload

import (
	"context"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"gorm.io/gorm"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// CostHandler 成本分析处理器
type CostHandler struct {
	db *gorm.DB
}

// NewCostHandler 创建成本分析处理器
func NewCostHandler(db *gorm.DB) *CostHandler {
	return &CostHandler{db: db}
}

// GetCostConfig 获取成本配置
func (h *CostHandler) GetCostConfig(c *gin.Context) {
	clusterID, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	var config model.CostConfig
	err = h.db.Where("cluster_id = ?", clusterID).First(&config).Error
	if err != nil {
		// 返回默认配置
		response.Success(c, gin.H{
			"cpu_per_unit": 0.032,
			"mem_per_unit": 0.004,
			"gpu_per_unit": 1.5,
			"currency":     "USD",
		})
		return
	}

	response.Success(c, config)
}

// SaveCostConfig 保存成本配置
func (h *CostHandler) SaveCostConfig(c *gin.Context) {
	clusterID, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	var req struct {
		CPUPerUnit float64 `json:"cpu_per_unit"`
		MemPerUnit float64 `json:"mem_per_unit"`
		GPUPerUnit float64 `json:"gpu_per_unit"`
		Currency   string  `json:"currency"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	var config model.CostConfig
	err = h.db.Where("cluster_id = ?", clusterID).First(&config).Error
	if err != nil {
		// 创建新配置
		config = model.CostConfig{
			ClusterID:  uint(clusterID),
			CPUPerUnit: req.CPUPerUnit,
			MemPerUnit: req.MemPerUnit,
			GPUPerUnit: req.GPUPerUnit,
			Currency:   req.Currency,
		}
		if err := h.db.Create(&config).Error; err != nil {
			response.InternalError(c, err.Error())
			return
		}
	} else {
		// 更新配置
		config.CPUPerUnit = req.CPUPerUnit
		config.MemPerUnit = req.MemPerUnit
		config.GPUPerUnit = req.GPUPerUnit
		config.Currency = req.Currency
		if err := h.db.Save(&config).Error; err != nil {
			response.InternalError(c, err.Error())
			return
		}
	}

	response.Success(c, config)
}

// GetResourceCost 获取资源成本分析
func (h *CostHandler) GetResourceCost(c *gin.Context) {
	clusterID, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	// 获取成本配置
	var config model.CostConfig
	err = h.db.Where("cluster_id = ?", clusterID).First(&config).Error
	if err != nil {
		// 使用默认值
		config = model.CostConfig{
			CPUPerUnit: 0.032,
			MemPerUnit: 0.004,
			GPUPerUnit: 1.5,
			Currency:   "USD",
		}
	}

	client, err := k8s.Manager.GetClient(uint(clusterID))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	ctx := c.Request.Context()
	namespaces, err := client.Clientset.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	costs, totalCost := collectNamespaceCosts(ctx, client, namespaces.Items, authz.AllowedNamespaceSet(c), config)
	response.Success(c, gin.H{
		"namespaces": costs,
		"total_cost": totalCost,
		"currency":   config.Currency,
		"config":     config,
	})
}

type namespaceCost struct {
	Namespace     string  `json:"namespace"`
	CPURequest    int64   `json:"cpu_request"`    // mCPU
	MemoryRequest int64   `json:"memory_request"` // MiB
	PodCount      int     `json:"pod_count"`
	CPUCost       float64 `json:"cpu_cost"`
	MemoryCost    float64 `json:"memory_cost"`
	TotalCost     float64 `json:"total_cost"`
}

func collectNamespaceCosts(ctx context.Context, client *k8s.ClusterClient, namespaces []corev1.Namespace, allowed map[string]struct{}, config model.CostConfig) ([]namespaceCost, float64) {
	names := make([]string, 0, len(namespaces))
	for i := range namespaces {
		name := namespaces[i].Name
		if name == "" || name == "kube-system" || name == "kube-public" || name == "kube-node-lease" {
			continue
		}
		if _, ok := allowed[name]; allowed != nil && !ok {
			continue
		}
		names = append(names, name)
	}

	// 仅在具备集群范围授权时合并查询，受限用户始终按获准的命名空间读取。
	var requests map[string]podRequests
	if allowed == nil && len(names) > 1 {
		const selector = "metadata.namespace!=kube-system,metadata.namespace!=kube-public,metadata.namespace!=kube-node-lease"
		requests = groupedPodRequests(ctx, client, selector, func(pod *corev1.Pod) string { return pod.Namespace })
	}

	var costs []namespaceCost
	var totalCost float64
	for _, name := range names {
		if ctx.Err() != nil {
			break
		}
		totals := requests[name]
		if requests == nil {
			pods, err := client.Clientset.CoreV1().Pods(name).List(ctx, metav1.ListOptions{})
			if err != nil {
				continue
			}
			for i := range pods.Items {
				totals.add(&pods.Items[i])
			}
		}

		const hoursPerMonth = 730.0
		cpuCost := float64(totals.cpuM) / 1000.0 * config.CPUPerUnit * hoursPerMonth
		memCost := float64(totals.memoryMi) * config.MemPerUnit * hoursPerMonth
		costs = append(costs, namespaceCost{
			Namespace:     name,
			CPURequest:    totals.cpuM,
			MemoryRequest: totals.memoryMi,
			PodCount:      totals.count,
			CPUCost:       cpuCost,
			MemoryCost:    memCost,
			TotalCost:     cpuCost + memCost,
		})
		totalCost += cpuCost + memCost
	}
	return costs, totalCost
}
