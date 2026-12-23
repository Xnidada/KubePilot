package inspection

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"go.uber.org/zap"
	"gorm.io/gorm"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// InspectionHandler 集群巡检处理器
type InspectionHandler struct {
	db         *gorm.DB
	scheduler  *Scheduler
	encryptKey string
	logger     *zap.Logger
}

func NewInspectionHandler(db *gorm.DB, scheduler ...*Scheduler) *InspectionHandler {
	h := &InspectionHandler{db: db, logger: zap.NewNop()}
	if len(scheduler) > 0 {
		h.scheduler = scheduler[0]
	}
	return h
}

// SetLogger attaches the module logger used by asynchronous inspection work.
func (h *InspectionHandler) SetLogger(logger *zap.Logger) {
	if logger != nil {
		h.logger = logger
	}
}

// SetScheduler attaches the cron scheduler used by the inspection module.
func (h *InspectionHandler) SetScheduler(scheduler *Scheduler) {
	h.scheduler = scheduler
}

// SetEncryptKey allows the inspection AI report worker to reuse the encrypted
// LLM configuration managed by the AIOps module.
func (h *InspectionHandler) SetEncryptKey(key string) {
	h.encryptKey = key
}

// ListRules 获取巡检规则列表
func (h *InspectionHandler) ListRules(c *gin.Context) {
	var rules []model.InspectionRule
	query := h.db.Order("created_at DESC")

	if clusterID := c.Query("cluster_id"); clusterID != "" {
		query = query.Where("cluster_id = ?", clusterID)
	}

	if err := query.Find(&rules).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Success(c, rules)
}

// ListChecks exposes the versioned built-in controls so a profile can be
// composed without accepting arbitrary executable scripts.
func (h *InspectionHandler) ListChecks(c *gin.Context) {
	resource := c.Query("resource")
	if strings.TrimSpace(resource) == "" {
		response.Success(c, builtinChecks)
		return
	}
	response.Success(c, checksForResource(resource))
}

// CreateRule 创建巡检规则
func (h *InspectionHandler) CreateRule(c *gin.Context) {
	var rule model.InspectionRule
	if err := c.ShouldBindJSON(&rule); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if !authz.EnsureScope(c, "inspection", "create", rule.ClusterID, "*") {
		return
	}

	if err := normalizeRuleResources(&rule); err != nil {
		response.BadRequest(c, err.Error())
		return
	}
	if err := ValidateCron(rule.Schedule); err != nil {
		response.BadRequest(c, "invalid cron schedule: "+err.Error())
		return
	}
	applyCheckDefaults(&rule)
	if reason := inspectionRuleError(&rule); reason != "" {
		response.BadRequest(c, reason)
		return
	}

	rule.Enabled = true
	if err := h.db.Create(&rule).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	if h.scheduler != nil {
		if err := h.scheduler.Sync(rule); err != nil {
			_ = h.db.Delete(&rule).Error
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
	}

	response.Created(c, rule)
}

// GetRule 获取巡检规则详情
func (h *InspectionHandler) GetRule(c *gin.Context) {
	id := c.Param("id")
	var rule model.InspectionRule
	if err := h.db.First(&rule, id).Error; err != nil {
		response.NotFound(c, "rule not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "view", rule.ClusterID, "*") {
		return
	}

	response.Success(c, rule)
}

// UpdateRule 更新巡检规则
func (h *InspectionHandler) UpdateRule(c *gin.Context) {
	id := c.Param("id")
	var rule model.InspectionRule
	if err := h.db.First(&rule, id).Error; err != nil {
		response.NotFound(c, "rule not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "edit", rule.ClusterID, "*") {
		return
	}

	var req struct {
		Name        string  `json:"name"`
		Description string  `json:"description"`
		Resource    *string `json:"resource"`
		Resources   *string `json:"resources"`
		CheckType   *string `json:"check_type"`
		Condition   *string `json:"condition"`
		Threshold   *string `json:"threshold"`
		Script      *string `json:"script"`
		CheckID     *string `json:"check_id"`
		Category    *string `json:"category"`
		Severity    *string `json:"severity"`
		Namespaces  *string `json:"namespaces"`
		Labels      *string `json:"labels"`
		Remediation *string `json:"remediation"`
		Owner       *string `json:"owner"`
		Enabled     *bool   `json:"enabled"`
		// Schedule: omit = no change; "" = clear (manual-only); non-empty = set cron.
		Schedule *string `json:"schedule"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	updates := map[string]interface{}{}
	candidate := rule
	if req.Name != "" {
		updates["name"] = req.Name
	}
	if req.Description != "" {
		updates["description"] = req.Description
	}
	if req.Resource != nil {
		candidate.Resource = *req.Resource
		updates["resource"] = *req.Resource
	}
	if req.Resources != nil {
		candidate.Resources = *req.Resources
		updates["resources"] = *req.Resources
	}
	if req.CheckType != nil {
		candidate.CheckType = *req.CheckType
		updates["check_type"] = *req.CheckType
	}
	if req.Condition != nil {
		candidate.Condition = *req.Condition
		updates["condition"] = *req.Condition
	}
	if req.Threshold != nil {
		candidate.Threshold = *req.Threshold
		updates["threshold"] = *req.Threshold
	}
	if req.Script != nil {
		candidate.Script = *req.Script
		updates["script"] = *req.Script
	}
	if req.CheckID != nil {
		candidate.CheckID = *req.CheckID
		updates["check_id"] = *req.CheckID
	}
	if req.Category != nil {
		candidate.Category = *req.Category
		updates["category"] = *req.Category
	}
	if req.Severity != nil {
		candidate.Severity = *req.Severity
		updates["severity"] = *req.Severity
	}
	if req.Namespaces != nil {
		candidate.Namespaces = *req.Namespaces
		updates["namespaces"] = *req.Namespaces
	}
	if req.Labels != nil {
		candidate.Labels = *req.Labels
		updates["labels"] = *req.Labels
	}
	if req.Remediation != nil {
		candidate.Remediation = *req.Remediation
		updates["remediation"] = *req.Remediation
	}
	if req.Owner != nil {
		candidate.Owner = *req.Owner
		updates["owner"] = *req.Owner
	}
	if req.Enabled != nil {
		updates["enabled"] = *req.Enabled
	}
	if req.Schedule != nil {
		if err := ValidateCron(*req.Schedule); err != nil {
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
		updates["schedule"] = *req.Schedule
	}
	if err := normalizeRuleResources(&candidate); err != nil {
		response.BadRequest(c, err.Error())
		return
	}
	applyCheckDefaults(&candidate)
	if reason := inspectionRuleError(&candidate); reason != "" {
		response.BadRequest(c, reason)
		return
	}
	updates["check_id"] = candidate.CheckID
	updates["check_type"] = candidate.CheckType
	updates["resource"] = candidate.Resource
	updates["resources"] = candidate.Resources
	updates["version"] = rule.Version + 1
	updates["category"] = candidate.Category
	updates["severity"] = candidate.Severity
	updates["remediation"] = candidate.Remediation

	if err := h.db.Model(&rule).Updates(updates).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if err := h.db.First(&rule, rule.ID).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		if err := h.scheduler.Sync(rule); err != nil {
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
	}

	response.Success(c, rule)
}

// UpdateRuleStatus changes only the enabled state of a rule and synchronizes
// its scheduler entry immediately. Keeping this operation separate from the
// full rule editor makes status changes safe for quick operational actions.
func (h *InspectionHandler) UpdateRuleStatus(c *gin.Context) {
	id := c.Param("id")
	var rule model.InspectionRule
	if err := h.db.First(&rule, id).Error; err != nil {
		response.NotFound(c, "rule not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "edit", rule.ClusterID, "*") {
		return
	}
	var req struct {
		Enabled *bool `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil || req.Enabled == nil {
		response.BadRequest(c, "enabled is required")
		return
	}
	if err := h.db.Model(&rule).Updates(map[string]interface{}{
		"enabled": *req.Enabled,
		"version": rule.Version + 1,
	}).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if err := h.db.First(&rule, rule.ID).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		if err := h.scheduler.Sync(rule); err != nil {
			response.InternalError(c, "同步巡检调度失败: "+err.Error())
			return
		}
	}
	response.Success(c, rule)
}

// DeleteRule 删除巡检规则
func (h *InspectionHandler) DeleteRule(c *gin.Context) {
	id := c.Param("id")
	var rule model.InspectionRule
	if err := h.db.First(&rule, id).Error; err != nil {
		response.NotFound(c, "rule not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "delete", rule.ClusterID, "*") {
		return
	}
	if h.scheduler != nil {
		h.scheduler.Remove(rule.ID)
	}
	if err := h.db.Delete(&rule).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.SuccessWithMessage(c, "rule deleted", nil)
}

// ClearSchedule removes the cron expression so the rule becomes manual-only.
func (h *InspectionHandler) ClearSchedule(c *gin.Context) {
	id := c.Param("id")
	var rule model.InspectionRule
	if err := h.db.First(&rule, id).Error; err != nil {
		response.NotFound(c, "rule not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "edit", rule.ClusterID, "*") {
		return
	}
	if err := h.db.Model(&rule).Update("schedule", "").Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if err := h.db.First(&rule, rule.ID).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		h.scheduler.Remove(rule.ID)
	}
	response.Success(c, rule)
}

// RunInspection 执行巡检
func (h *InspectionHandler) RunInspection(c *gin.Context) {
	ruleID := c.Param("id")
	var rule model.InspectionRule
	if err := h.db.First(&rule, ruleID).Error; err != nil {
		response.NotFound(c, "rule not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "execute", rule.ClusterID, "*") {
		return
	}

	// 创建巡检报告
	report := model.InspectionReport{
		RuleID:    rule.ID,
		ClusterID: rule.ClusterID,
		Status:    "running",
		Trigger:   "manual",
		Phase:     "queued",
		AIStatus:  "pending",
		StartedAt: time.Now(),
	}
	if uid := c.GetUint("user_id"); uid > 0 {
		report.StartedBy = uid
	}
	if err := h.db.Create(&report).Error; err != nil {
		response.InternalError(c, "创建巡检报告失败: "+err.Error())
		return
	}

	// 执行巡检
	go h.executeInspection(&report, &rule)

	response.Success(c, gin.H{
		"report_id": report.ID,
		"status":    "running",
	})
}

// RunScheduledInspection creates a report and runs the rule asynchronously.
func (h *InspectionHandler) RunScheduledInspection(rule *model.InspectionRule) {
	report := model.InspectionReport{
		RuleID:    rule.ID,
		ClusterID: rule.ClusterID,
		Status:    "running",
		Trigger:   "schedule",
		Phase:     "queued",
		AIStatus:  "pending",
		StartedAt: time.Now(),
	}
	if err := h.db.Create(&report).Error; err != nil {
		return
	}
	go h.executeInspection(&report, rule)
}

// executeInspection 执行巡检逻辑
func (h *InspectionHandler) executeInspection(report *model.InspectionReport, rule *model.InspectionRule) {
	h.updateReport(report.ID, map[string]interface{}{"phase": "validating", "progress": 5})
	if reason := inspectionRuleError(rule); reason != "" {
		report.Status = "failed"
		report.Error = reason
		now := time.Now()
		report.CompletedAt = &now
		h.db.Save(report)
		return
	}
	client, err := k8s.Manager.GetClient(rule.ClusterID)
	if err != nil {
		report.Status = "failed"
		report.Error = fmt.Sprintf("cluster connection failed: %v", err)
		now := time.Now()
		report.CompletedAt = &now
		h.db.Save(report)
		return
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	h.updateReport(report.ID, map[string]interface{}{"phase": "collecting", "progress": 15})
	resources := inspectionRuleResources(rule)
	results := make([]model.InspectionResult, 0)
	for _, resource := range resources {
		resourceRule := *rule
		resourceRule.Resource = resource
		// A multi-resource rule uses the versioned default control for each
		// resource. A single-resource rule keeps its explicitly selected control.
		resourceRule.Resources = ""
		if len(resources) > 1 {
			resourceRule.CheckID = ""
			resourceRule.CheckType = ""
		}
		applyCheckDefaults(&resourceRule)
		resourceResults := h.checkResource(ctx, client, &resourceRule)
		enrichInspectionResults(resourceResults, &resourceRule)
		results = append(results, resourceResults...)
	}
	h.updateReport(report.ID, map[string]interface{}{"phase": "evaluating", "progress": 70})
	h.applyBaseline(results, report.ClusterID, report.RuleID)
	report.Scope = strings.Join(resources, ",")

	// 保存结果；空结果不能被当作一次通过的检查。
	for i := range results {
		results[i].ReportID = report.ID
	}
	report.Status, report.Passed, report.Failed, report.Warnings, report.Error = summarizeInspectionResults(results)
	report.TotalChecks = len(results)
	report.RiskScore = inspectionRiskScore(results)
	report.Phase = "completed"
	report.Progress = 100
	if len(results) > 0 {
		if err := h.db.Create(&results).Error; err != nil {
			report.Status = "failed"
			report.Error = fmt.Sprintf("保存巡检结果失败: %v", err)
		}
	}
	now := time.Now()
	report.CompletedAt = &now
	h.db.Save(report)
	// A completed inspection may legitimately contain failed findings. Those
	// findings are exactly what the AI report must explain; only an execution
	// failure before result collection should skip automatic report generation.
	if inspectionReportReadyForAI(report) {
		h.startAIReport(report.ID)
	}
}

func inspectionReportReadyForAI(report *model.InspectionReport) bool {
	return report != nil && report.Phase == "completed" && report.TotalChecks > 0
}

func (h *InspectionHandler) checkResource(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	switch rule.Resource {
	case "node":
		return h.checkNodes(ctx, client, rule)
	case "pod":
		return h.checkPods(ctx, client, rule)
	case "deployment":
		return h.checkDeployments(ctx, client, rule)
	case "service":
		return h.checkServices(ctx, client, rule)
	case "namespace":
		return h.checkNamespaces(ctx, client, rule)
	case "statefulset":
		return h.checkStatefulSets(ctx, client, rule)
	case "daemonset":
		return h.checkDaemonSets(ctx, client, rule)
	case "ingress":
		return h.checkIngresses(ctx, client, rule)
	case "pvc":
		return h.checkPVCs(ctx, client, rule)
	case "job":
		return h.checkJobs(ctx, client, rule)
	case "cronjob":
		return h.checkCronJobs(ctx, client, rule)
	case "configmap":
		return h.checkConfigMaps(ctx, client, rule)
	case "secret":
		return h.checkSecrets(ctx, client, rule)
	default:
		return []model.InspectionResult{checkFailure(rule.Resource, "all", "", fmt.Errorf("unsupported inspection resource %q", rule.Resource))}
	}
}

func (h *InspectionHandler) checkNamespaces(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	namespaces, err := client.Clientset.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
	if err != nil {
		return []model.InspectionResult{checkFailure("namespace", "all", "", err)}
	}
	var quotaCounts, limitCounts map[string]int
	if rule.CheckID == "namespace.quotas" && strings.TrimSpace(rule.Namespaces) == "" && len(namespaces.Items) > 1 {
		// Each failed LIST falls back independently to the per-namespace check.
		if quotas, err := client.Clientset.CoreV1().ResourceQuotas("").List(ctx, metav1.ListOptions{}); err == nil && quotas != nil {
			quotaCounts = make(map[string]int)
			for i := range quotas.Items {
				quotaCounts[quotas.Items[i].Namespace]++
			}
		}
		if limits, err := client.Clientset.CoreV1().LimitRanges("").List(ctx, metav1.ListOptions{}); err == nil && limits != nil {
			limitCounts = make(map[string]int)
			for i := range limits.Items {
				limitCounts[limits.Items[i].Namespace]++
			}
		}
	}
	results := make([]model.InspectionResult, 0, len(namespaces.Items))
	for _, namespace := range namespaces.Items {
		if !namespaceAllowed(rule, namespace.Name) {
			continue
		}
		result := model.InspectionResult{ResourceType: "namespace", ResourceName: namespace.Name, Namespace: namespace.Name}
		if rule.CheckID == "namespace.quotas" {
			quotaCount, limitCount := quotaCounts[namespace.Name], limitCounts[namespace.Name]
			var quotaErr, limitErr error
			if quotaCounts == nil {
				quotas, err := client.Clientset.CoreV1().ResourceQuotas(namespace.Name).List(ctx, metav1.ListOptions{})
				quotaErr = err
				if err == nil && quotas != nil {
					quotaCount = len(quotas.Items)
				}
			}
			if limitCounts == nil {
				limits, err := client.Clientset.CoreV1().LimitRanges(namespace.Name).List(ctx, metav1.ListOptions{})
				limitErr = err
				if err == nil && limits != nil {
					limitCount = len(limits.Items)
				}
			}
			if quotaErr != nil || limitErr != nil {
				result.Status = "unknown"
				result.Message = fmt.Sprintf("无法读取 Namespace 配额策略: quota=%v limit=%v", quotaErr, limitErr)
			} else if quotaCount == 0 && limitCount == 0 {
				result.Status = "warn"
				result.Message = "Namespace 未配置 ResourceQuota 或 LimitRange"
			} else {
				result.Status = "pass"
				result.Message = fmt.Sprintf("Namespace 已配置配额策略: ResourceQuota=%d、LimitRange=%d", quotaCount, limitCount)
			}
			result.Evidence = formatFindingEvidence("namespace", namespace.Name, namespace.Name, result.Message, map[string]any{"phase": namespace.Status.Phase, "resource_quotas": quotaCount, "limit_ranges": limitCount})
		} else if namespace.Status.Phase == corev1.NamespaceActive {
			result.Status = "pass"
			result.Message = "Namespace Active"
			result.Evidence = formatFindingEvidence("namespace", namespace.Name, namespace.Name, result.Message, map[string]any{"phase": namespace.Status.Phase})
		} else {
			result.Status = "warn"
			result.Message = fmt.Sprintf("Namespace 状态为 %s", namespace.Status.Phase)
			result.Evidence = formatFindingEvidence("namespace", namespace.Name, namespace.Name, result.Message, map[string]any{"phase": namespace.Status.Phase, "deletion_timestamp": namespace.DeletionTimestamp})
		}
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkStatefulSets(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.AppsV1().StatefulSets("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("statefulset", "all", "", err)}
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for _, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		desired := int32(1)
		if item.Spec.Replicas != nil {
			desired = *item.Spec.Replicas
		}
		result := model.InspectionResult{ResourceType: "statefulset", ResourceName: item.Name, Namespace: item.Namespace}
		if desired == item.Status.ReadyReplicas && desired == item.Status.CurrentReplicas && desired == item.Status.UpdatedReplicas {
			result.Status = "pass"
			result.Message = fmt.Sprintf("StatefulSet 副本已就绪: %d/%d", item.Status.ReadyReplicas, desired)
		} else {
			result.Status = "fail"
			result.Message = fmt.Sprintf("StatefulSet 未就绪: ready=%d current=%d updated=%d desired=%d", item.Status.ReadyReplicas, item.Status.CurrentReplicas, item.Status.UpdatedReplicas, desired)
		}
		result.Evidence = formatFindingEvidence("statefulset", item.Name, item.Namespace, result.Message, map[string]any{"desired": desired, "ready": item.Status.ReadyReplicas, "current": item.Status.CurrentReplicas, "updated": item.Status.UpdatedReplicas})
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkDaemonSets(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.AppsV1().DaemonSets("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("daemonset", "all", "", err)}
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for _, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		result := model.InspectionResult{ResourceType: "daemonset", ResourceName: item.Name, Namespace: item.Namespace}
		if item.Status.DesiredNumberScheduled == item.Status.NumberReady && item.Status.UpdatedNumberScheduled == item.Status.DesiredNumberScheduled && item.Status.NumberAvailable == item.Status.DesiredNumberScheduled {
			result.Status = "pass"
			result.Message = fmt.Sprintf("DaemonSet 已覆盖并就绪: %d/%d", item.Status.NumberReady, item.Status.DesiredNumberScheduled)
		} else {
			result.Status = "fail"
			result.Message = fmt.Sprintf("DaemonSet 未完成发布: ready=%d updated=%d available=%d desired=%d", item.Status.NumberReady, item.Status.UpdatedNumberScheduled, item.Status.NumberAvailable, item.Status.DesiredNumberScheduled)
		}
		result.Evidence = formatFindingEvidence("daemonset", item.Name, item.Namespace, result.Message, map[string]any{"desired": item.Status.DesiredNumberScheduled, "ready": item.Status.NumberReady, "updated": item.Status.UpdatedNumberScheduled, "available": item.Status.NumberAvailable})
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkIngresses(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.NetworkingV1().Ingresses("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("ingress", "all", "", err)}
	}
	var backends [][]string
	var serviceExists func(string, string) bool
	if rule.CheckID != "ingress.tls" {
		backends = make([][]string, len(items.Items))
		var keys []types.NamespacedName
		for i := range items.Items {
			item := &items.Items[i]
			if !namespaceAllowed(rule, item.Namespace) {
				continue
			}
			for _, spec := range item.Spec.Rules {
				if spec.HTTP == nil {
					continue
				}
				for _, path := range spec.HTTP.Paths {
					if svc := path.Backend.Service; svc != nil {
						backends[i] = append(backends[i], svc.Name)
						keys = append(keys, types.NamespacedName{Namespace: item.Namespace, Name: svc.Name})
					}
				}
			}
		}
		serviceExists = k8s.ServiceExists(ctx, client.Clientset, keys, strings.TrimSpace(rule.Namespaces) == "")
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for i, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		result := model.InspectionResult{ResourceType: "ingress", ResourceName: item.Name, Namespace: item.Namespace}
		hosts := make([]string, 0)
		for _, ruleSpec := range item.Spec.Rules {
			hosts = append(hosts, ruleSpec.Host)
		}
		if rule.CheckID == "ingress.tls" {
			tlsHosts := make(map[string]bool)
			for _, tls := range item.Spec.TLS {
				for _, host := range tls.Hosts {
					tlsHosts[host] = true
				}
			}
			missing := make([]string, 0)
			for _, host := range hosts {
				if host != "" && !tlsHosts[host] {
					missing = append(missing, host)
				}
			}
			if len(hosts) == 0 || len(missing) > 0 {
				result.Status = "warn"
				result.Message = fmt.Sprintf("Ingress 存在未覆盖 TLS 的域名: %s", strings.Join(missing, ","))
			} else {
				result.Status = "pass"
				result.Message = fmt.Sprintf("Ingress TLS 已覆盖 %d 个域名", len(hosts))
			}
			result.Evidence = formatFindingEvidence("ingress", item.Name, item.Namespace, result.Message, map[string]any{"hosts": hosts, "tls_hosts": tlsHosts})
		} else {
			missingServices := make([]string, 0)
			for _, name := range backends[i] {
				if !serviceExists(item.Namespace, name) {
					missingServices = append(missingServices, name)
				}
			}
			if len(missingServices) > 0 || len(item.Spec.Rules) == 0 {
				result.Status = "fail"
				result.Message = fmt.Sprintf("Ingress 后端 Service 不完整: %s", strings.Join(missingServices, ","))
			} else {
				result.Status = "pass"
				result.Message = "Ingress 规则引用的后端 Service 均存在"
			}
			result.Evidence = formatFindingEvidence("ingress", item.Name, item.Namespace, result.Message, map[string]any{"hosts": hosts, "rule_count": len(item.Spec.Rules), "missing_services": missingServices})
		}
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkPVCs(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.CoreV1().PersistentVolumeClaims("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("pvc", "all", "", err)}
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for _, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		result := model.InspectionResult{ResourceType: "pvc", ResourceName: item.Name, Namespace: item.Namespace}
		switch item.Status.Phase {
		case corev1.ClaimBound:
			result.Status, result.Message = "pass", "PVC 已绑定 PV"
		case corev1.ClaimPending:
			result.Status, result.Message = "warn", "PVC 仍处于 Pending"
		default:
			result.Status, result.Message = "fail", fmt.Sprintf("PVC 状态异常: %s", item.Status.Phase)
		}
		result.Evidence = formatFindingEvidence("pvc", item.Name, item.Namespace, result.Message, map[string]any{"phase": item.Status.Phase, "storage_class": item.Spec.StorageClassName, "volume_name": item.Spec.VolumeName})
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkJobs(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.BatchV1().Jobs("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("job", "all", "", err)}
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for _, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		completions := int32(1)
		if item.Spec.Completions != nil {
			completions = *item.Spec.Completions
		}
		result := model.InspectionResult{ResourceType: "job", ResourceName: item.Name, Namespace: item.Namespace}
		if item.Status.Failed > 0 {
			result.Status = "fail"
			result.Message = fmt.Sprintf("Job 失败次数 %d，成功 %d/%d", item.Status.Failed, item.Status.Succeeded, completions)
		} else if item.Status.Succeeded >= completions {
			result.Status = "pass"
			result.Message = fmt.Sprintf("Job 已完成: %d/%d", item.Status.Succeeded, completions)
		} else {
			result.Status = "warn"
			result.Message = fmt.Sprintf("Job 尚未完成: active=%d，成功 %d/%d", item.Status.Active, item.Status.Succeeded, completions)
		}
		result.Evidence = formatFindingEvidence("job", item.Name, item.Namespace, result.Message, map[string]any{"active": item.Status.Active, "succeeded": item.Status.Succeeded, "failed": item.Status.Failed, "completions": completions})
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkCronJobs(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.BatchV1().CronJobs("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("cronjob", "all", "", err)}
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for _, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		result := model.InspectionResult{ResourceType: "cronjob", ResourceName: item.Name, Namespace: item.Namespace}
		if item.Spec.Suspend != nil && *item.Spec.Suspend {
			result.Status, result.Message = "warn", "CronJob 已暂停"
		} else if strings.TrimSpace(item.Spec.Schedule) == "" {
			result.Status, result.Message = "fail", "CronJob 没有有效调度表达式"
		} else if item.Status.LastScheduleTime == nil {
			result.Status, result.Message = "warn", "CronJob 尚未有执行记录"
		} else {
			result.Status, result.Message = "pass", "CronJob 调度正常且存在执行记录"
		}
		result.Evidence = formatFindingEvidence("cronjob", item.Name, item.Namespace, result.Message, map[string]any{"schedule": item.Spec.Schedule, "suspend": item.Spec.Suspend, "last_schedule_time": item.Status.LastScheduleTime})
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkConfigMaps(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.CoreV1().ConfigMaps("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("configmap", "all", "", err)}
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for _, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		keys := len(item.Data) + len(item.BinaryData)
		result := model.InspectionResult{ResourceType: "configmap", ResourceName: item.Name, Namespace: item.Namespace}
		if keys == 0 {
			result.Status, result.Message = "warn", "ConfigMap 没有配置数据"
		} else {
			result.Status, result.Message = "pass", fmt.Sprintf("ConfigMap 包含 %d 个配置 key", keys)
		}
		result.Evidence = formatFindingEvidence("configmap", item.Name, item.Namespace, result.Message, map[string]any{"keys": keys, "immutable": item.Immutable})
		results = append(results, result)
	}
	return results
}

func (h *InspectionHandler) checkSecrets(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	items, err := client.Clientset.CoreV1().Secrets("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		return []model.InspectionResult{checkFailure("secret", "all", "", err)}
	}
	results := make([]model.InspectionResult, 0, len(items.Items))
	for _, item := range items.Items {
		if !namespaceAllowed(rule, item.Namespace) {
			continue
		}
		keys := len(item.Data)
		result := model.InspectionResult{ResourceType: "secret", ResourceName: item.Name, Namespace: item.Namespace}
		if keys == 0 {
			result.Status, result.Message = "warn", "Secret 没有数据 key"
		} else {
			result.Status, result.Message = "pass", fmt.Sprintf("Secret 包含 %d 个数据 key（值未读取）", keys)
		}
		result.Evidence = formatFindingEvidence("secret", item.Name, item.Namespace, result.Message, map[string]any{"type": item.Type, "keys": keys})
		results = append(results, result)
	}
	return results
}

func summarizeInspectionResults(results []model.InspectionResult) (status string, passed, failed, warnings int, reason string) {
	if len(results) == 0 {
		return "failed", 0, 0, 0, "未发现可检查资源，无法判定巡检通过"
	}
	for _, result := range results {
		switch result.Status {
		case "pass":
			passed++
		case "warn":
			warnings++
		default:
			failed++
		}
	}
	if failed > 0 {
		return "failed", passed, failed, warnings, fmt.Sprintf("%d 项检查失败", failed)
	}
	return "completed", passed, failed, warnings, ""
}

// checkNodes 检查节点状态
func (h *InspectionHandler) checkNodes(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	var results []model.InspectionResult

	nodes, err := client.Clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		results = append(results, model.InspectionResult{
			ResourceType: "node",
			ResourceName: "all",
			Status:       "fail",
			Message:      fmt.Sprintf("获取节点列表失败: %v", err),
		})
		return results
	}

	for _, node := range nodes.Items {
		result := model.InspectionResult{
			ResourceType: "node",
			ResourceName: node.Name,
		}

		// 检查节点状态
		ready := false
		for _, cond := range node.Status.Conditions {
			if cond.Type == "Ready" {
				ready = cond.Status == "True"
				break
			}
		}

		pressure := make([]string, 0)
		for _, cond := range node.Status.Conditions {
			if (cond.Type == "MemoryPressure" || cond.Type == "DiskPressure" || cond.Type == "PIDPressure") && cond.Status == "True" {
				pressure = append(pressure, string(cond.Type))
			}
		}
		if ready && len(pressure) == 0 && !node.Spec.Unschedulable {
			result.Status = "pass"
			result.Message = "节点状态正常"
		} else if ready {
			result.Status = "warn"
			result.Message = "节点 Ready，但存在压力或不可调度状态"
		} else {
			result.Status = "fail"
			result.Message = "节点状态异常: NotReady"
		}
		result.Evidence = formatFindingEvidence("node", node.Name, "", result.Message, map[string]any{"pressure": pressure, "unschedulable": node.Spec.Unschedulable, "capacity": node.Status.Capacity})

		results = append(results, result)
	}

	return results
}

// checkPods 检查 Pod 状态
func (h *InspectionHandler) checkPods(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	var results []model.InspectionResult

	pods, err := client.Clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		results = append(results, model.InspectionResult{
			ResourceType: "pod",
			ResourceName: "all",
			Status:       "fail",
			Message:      fmt.Sprintf("获取 Pod 列表失败: %v", err),
		})
		return results
	}

	for _, pod := range pods.Items {
		if !namespaceAllowed(rule, pod.Namespace) {
			continue
		}
		result := model.InspectionResult{
			ResourceType: "pod",
			ResourceName: pod.Name,
			Namespace:    pod.Namespace,
		}

		switch pod.Status.Phase {
		case "Running":
			ready := false
			for _, condition := range pod.Status.Conditions {
				if condition.Type == corev1.PodReady && condition.Status == corev1.ConditionTrue {
					ready = true
				}
			}
			if len(pod.Status.ContainerStatuses) == 0 {
				ready = false
			}
			for _, cs := range pod.Status.ContainerStatuses {
				if !cs.Ready {
					ready = false
				}
			}
			if ready {
				result.Status = "pass"
				result.Message = "Pod 运行中且容器已就绪"
			} else {
				result.Status = "fail"
				result.Message = "Pod 运行中但容器未就绪"
			}
		case "Succeeded":
			result.Status = "pass"
			result.Message = fmt.Sprintf("Pod 状态: %s", pod.Status.Phase)
		case "Pending":
			result.Status = "warn"
			result.Message = "Pod 处于 Pending 状态"
		default:
			result.Status = "fail"
			result.Message = fmt.Sprintf("Pod 状态异常: %s", pod.Status.Phase)
		}

		// 检查重启次数
		securityRisks := make([]string, 0)
		for _, container := range pod.Spec.Containers {
			if container.SecurityContext != nil {
				if container.SecurityContext.Privileged != nil && *container.SecurityContext.Privileged {
					securityRisks = append(securityRisks, container.Name+":privileged")
				}
				if container.SecurityContext.RunAsNonRoot != nil && !*container.SecurityContext.RunAsNonRoot {
					securityRisks = append(securityRisks, container.Name+":runAsRoot")
				}
			}
			if rule.CheckID == "pod.resources" && (container.Resources.Requests == nil || container.Resources.Limits == nil) {
				if result.Status == "pass" {
					result.Status = "warn"
				}
				result.Message += ", 容器缺少完整资源 requests/limits"
			}
		}
		if rule.CheckID == "pod.security" && len(securityRisks) > 0 {
			result.Status = "fail"
			result.Message += ", 存在高风险安全配置: " + strings.Join(securityRisks, ",")
		}
		for _, cs := range pod.Status.ContainerStatuses {
			if cs.RestartCount > 5 {
				if result.Status == "pass" {
					result.Status = "warn"
				}
				result.Message += fmt.Sprintf(", 容器 %s 重启 %d 次", cs.Name, cs.RestartCount)
			}
		}
		result.Evidence = formatFindingEvidence("pod", pod.Name, pod.Namespace, result.Message, map[string]any{"phase": pod.Status.Phase, "container_statuses": pod.Status.ContainerStatuses, "security_risks": securityRisks})

		results = append(results, result)
	}

	return results
}

// checkDeployments 检查 Deployment 状态
func (h *InspectionHandler) checkDeployments(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	var results []model.InspectionResult

	deploys, err := client.Clientset.AppsV1().Deployments("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		results = append(results, model.InspectionResult{
			ResourceType: "deployment",
			ResourceName: "all",
			Status:       "fail",
			Message:      fmt.Sprintf("获取 Deployment 列表失败: %v", err),
		})
		return results
	}

	for _, deploy := range deploys.Items {
		if !namespaceAllowed(rule, deploy.Namespace) {
			continue
		}
		result := model.InspectionResult{
			ResourceType: "deployment",
			ResourceName: deploy.Name,
			Namespace:    deploy.Namespace,
		}

		desired := int32(1)
		if deploy.Spec.Replicas != nil {
			desired = *deploy.Spec.Replicas
		}

		if rule.CheckID == "deployment.probes" {
			hasProbe := true
			for _, container := range deploy.Spec.Template.Spec.Containers {
				if container.ReadinessProbe == nil || container.LivenessProbe == nil {
					hasProbe = false
				}
			}
			if hasProbe {
				result.Status = "pass"
				result.Message = "Deployment 容器已配置 readiness/liveness 探针"
			} else {
				result.Status = "warn"
				result.Message = "Deployment 存在容器缺少 readiness/liveness 探针"
			}
		} else if desired == 0 {
			result.Status = "warn"
			result.Message = "Deployment 已缩容至 0，未验证工作负载可用性"
		} else if deploy.Status.ObservedGeneration >= deploy.Generation && deploy.Status.ReadyReplicas == desired && deploy.Status.AvailableReplicas == desired && deploy.Status.UpdatedReplicas == desired {
			result.Status = "pass"
			result.Message = fmt.Sprintf("最新版本副本已就绪且可用: %d/%d", deploy.Status.ReadyReplicas, desired)
		} else {
			result.Status = "fail"
			result.Message = fmt.Sprintf("部署未就绪: 就绪 %d、可用 %d、已更新 %d、期望 %d", deploy.Status.ReadyReplicas, deploy.Status.AvailableReplicas, deploy.Status.UpdatedReplicas, desired)
		}
		result.Evidence = formatFindingEvidence("deployment", deploy.Name, deploy.Namespace, result.Message, map[string]any{"generation": deploy.Generation, "observed_generation": deploy.Status.ObservedGeneration, "desired": desired, "ready": deploy.Status.ReadyReplicas, "available": deploy.Status.AvailableReplicas, "updated": deploy.Status.UpdatedReplicas})

		results = append(results, result)
	}

	return results
}

// checkServices 检查 Service 状态
func (h *InspectionHandler) checkServices(ctx context.Context, client *k8s.ClusterClient, rule *model.InspectionRule) []model.InspectionResult {
	var results []model.InspectionResult

	services, err := client.Clientset.CoreV1().Services("").List(ctx, metav1.ListOptions{LabelSelector: rule.Labels})
	if err != nil {
		results = append(results, model.InspectionResult{
			ResourceType: "service",
			ResourceName: "all",
			Status:       "fail",
			Message:      fmt.Sprintf("获取 Service 列表失败: %v", err),
		})
		return results
	}

	keys := make([]types.NamespacedName, 0, len(services.Items))
	for i := range services.Items {
		svc := &services.Items[i]
		if namespaceAllowed(rule, svc.Namespace) {
			keys = append(keys, types.NamespacedName{Namespace: svc.Namespace, Name: svc.Name})
		}
	}
	endpointsFor := k8s.EndpointLookup(ctx, client.Clientset, keys, strings.TrimSpace(rule.Namespaces) == "")
	for _, svc := range services.Items {
		if !namespaceAllowed(rule, svc.Namespace) {
			continue
		}
		result := model.InspectionResult{
			ResourceType: "service",
			ResourceName: svc.Name,
			Namespace:    svc.Namespace,
		}

		endpoints, endpointErr := endpointsFor(svc.Namespace, svc.Name)
		readyAddresses := 0
		if endpointErr == nil && endpoints != nil {
			for _, subset := range endpoints.Subsets {
				readyAddresses += len(subset.Addresses)
			}
		}
		if endpointErr != nil && !apierrors.IsNotFound(endpointErr) {
			result.Status = "unknown"
			result.Message = fmt.Sprintf("无法读取 Service 后端: %v", endpointErr)
		} else if readyAddresses == 0 && rule.CheckID == "service.backends" {
			result.Status = "fail"
			result.Message = "Service 没有可用后端 Endpoint"
		} else if readyAddresses == 0 {
			result.Status = "warn"
			result.Message = "Service 当前没有可用后端 Endpoint"
		} else {
			result.Status = "pass"
			result.Message = fmt.Sprintf("Service 后端可用: %d 个地址", readyAddresses)
		}
		if rule.CheckID == "service.exposure" && (svc.Spec.Type == corev1.ServiceTypeNodePort || svc.Spec.Type == corev1.ServiceTypeLoadBalancer) {
			result.Status = "warn"
			result.Message += ", 服务对集群外暴露"
		}
		result.Evidence = formatFindingEvidence("service", svc.Name, svc.Namespace, result.Message, map[string]any{"type": svc.Spec.Type, "cluster_ip": svc.Spec.ClusterIP, "ready_addresses": readyAddresses, "selector": svc.Spec.Selector})

		results = append(results, result)
	}

	return results
}

// inspectionRuleError keeps unsupported checks from being saved or reported as passing.
func inspectionRuleError(rule *model.InspectionRule) string {
	if strings.TrimSpace(rule.Script) != "" {
		return "不允许执行任意脚本；未执行检查，请使用内置检查"
	}
	if rule.CheckType == "custom" {
		return "自定义脚本巡检尚未实现，未执行检查"
	}
	if strings.TrimSpace(rule.Condition) != "" || strings.TrimSpace(rule.Threshold) != "" {
		return "条件/阈值巡检尚未实现，未执行检查"
	}
	if rule.CheckType != "" && rule.CheckType != "status" {
		switch strings.ToLower(strings.TrimSpace(rule.CheckType)) {
		case "health", "capacity", "security", "network", "storage", "availability", "configuration", "rollout":
		default:
			return fmt.Sprintf("检查类型 %q 尚未实现，未执行检查", rule.CheckType)
		}
	}
	switch rule.Resource {
	case "node", "pod", "deployment", "service", "namespace", "statefulset", "daemonset", "ingress", "pvc", "job", "cronjob", "configmap", "secret":
		if strings.TrimSpace(rule.CheckID) != "" {
			check, ok := builtinCheck(rule.CheckID)
			if !ok {
				return fmt.Sprintf("检查 %q 不存在", rule.CheckID)
			}
			if check.Resource != rule.Resource {
				return fmt.Sprintf("检查 %q 不适用于资源 %q", rule.CheckID, rule.Resource)
			}
			if rule.CheckType != "" && rule.CheckType != "status" && strings.ToLower(strings.TrimSpace(rule.CheckType)) != check.CheckType {
				return fmt.Sprintf("检查类型 %q 与检查控制项 %q 不匹配", rule.CheckType, rule.CheckID)
			}
		}
		return ""
	default:
		return fmt.Sprintf("检查资源 %q 尚未实现，未执行检查", rule.Resource)
	}
}

// ListReports 获取巡检报告列表
func (h *InspectionHandler) ListReports(c *gin.Context) {
	var reports []model.InspectionReport
	query := h.db.Order("created_at DESC")

	if clusterID := c.Query("cluster_id"); clusterID != "" {
		query = query.Where("cluster_id = ?", clusterID)
	}

	if ruleID := c.Query("rule_id"); ruleID != "" {
		query = query.Where("rule_id = ?", ruleID)
	}

	if err := query.Find(&reports).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Success(c, reports)
}

// GetReport 获取巡检报告详情
func (h *InspectionHandler) GetReport(c *gin.Context) {
	id := c.Param("id")
	var report model.InspectionReport
	if err := h.db.First(&report, id).Error; err != nil {
		response.NotFound(c, "report not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "view", report.ClusterID, "*") {
		return
	}
	if report.AIReport != "" {
		report.AIReport = normalizeAIReportMarkdown(report.AIReport)
	}

	response.Success(c, report)
}

// GetReportResults 获取巡检报告结果
func (h *InspectionHandler) GetReportResults(c *gin.Context) {
	id := c.Param("id")
	var report model.InspectionReport
	if err := h.db.First(&report, id).Error; err != nil {
		response.NotFound(c, "report not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "view", report.ClusterID, "*") {
		return
	}
	var results []model.InspectionResult
	if err := h.db.Where("report_id = ?", id).Find(&results).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Success(c, results)
}
