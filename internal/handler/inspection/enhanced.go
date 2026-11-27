package inspection

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/kubepilot/kubepilot/internal/model"
	"go.uber.org/zap"
	"gorm.io/gorm"
)

func applyCheckDefaults(rule *model.InspectionRule) {
	if rule.Version <= 0 {
		rule.Version = 1
	}
	if strings.TrimSpace(rule.CheckID) == "" {
		switch strings.ToLower(rule.Resource) {
		case "node":
			rule.CheckID = "node.health"
		case "pod":
			rule.CheckID = "pod.health"
		case "deployment":
			rule.CheckID = "deployment.rollout"
		case "service":
			rule.CheckID = "service.backends"
		case "namespace":
			rule.CheckID = "namespace.health"
		case "statefulset":
			rule.CheckID = "statefulset.rollout"
		case "daemonset":
			rule.CheckID = "daemonset.rollout"
		case "ingress":
			rule.CheckID = "ingress.backends"
		case "pvc":
			rule.CheckID = "pvc.health"
		case "job":
			rule.CheckID = "job.completion"
		case "cronjob":
			rule.CheckID = "cronjob.schedule"
		case "configmap":
			rule.CheckID = "configmap.health"
		case "secret":
			rule.CheckID = "secret.health"
		}
	}
	if check, ok := builtinCheck(rule.CheckID); ok {
		if strings.TrimSpace(rule.Category) == "" {
			rule.Category = check.Category
		}
		if strings.TrimSpace(rule.Severity) == "" {
			rule.Severity = check.Severity
		}
		if strings.TrimSpace(rule.Remediation) == "" {
			rule.Remediation = check.Remediation
		}
		if strings.TrimSpace(rule.CheckType) == "" || rule.CheckType == "status" {
			rule.CheckType = check.CheckType
		}
	}
	if !validSeverity(rule.Severity) {
		rule.Severity = "medium"
	}
}

func validSeverity(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "critical", "high", "medium", "low", "info":
		return true
	default:
		return false
	}
}

func namespaceAllowed(rule *model.InspectionRule, namespace string) bool {
	allowed := strings.TrimSpace(rule.Namespaces)
	if allowed == "" || namespace == "" {
		return true
	}
	for _, item := range strings.Split(allowed, ",") {
		if strings.TrimSpace(item) == namespace {
			return true
		}
	}
	return false
}

func enrichInspectionResults(results []model.InspectionResult, rule *model.InspectionRule) {
	applyCheckDefaults(rule)
	now := time.Now()
	for i := range results {
		result := &results[i]
		if result.CheckID == "" {
			result.CheckID = rule.CheckID
		}
		if result.Category == "" {
			result.Category = rule.Category
		}
		if result.Severity == "" {
			result.Severity = rule.Severity
		}
		if result.Remediation == "" {
			result.Remediation = rule.Remediation
		}
		if result.Owner == "" {
			result.Owner = rule.Owner
		}
		result.Fingerprint = findingFingerprint(result.CheckID, result.ResourceType, result.Namespace, result.ResourceName)
		result.LastSeenAt = &now
		if result.Occurrence <= 0 {
			result.Occurrence = 1
		}
		if strings.TrimSpace(result.Evidence) == "" {
			result.Evidence = result.Details
		}
		if result.Details == "" {
			payload, _ := json.Marshal(map[string]any{
				"check_id": result.CheckID, "status": result.Status,
				"message": result.Message, "severity": result.Severity,
			})
			result.Details = string(payload)
		}
	}
}

func findingFingerprint(checkID, resourceType, namespace, name string) string {
	sum := sha256.Sum256([]byte(strings.Join([]string{checkID, resourceType, namespace, name}, "|")))
	return hex.EncodeToString(sum[:])
}

func (h *InspectionHandler) applyBaseline(results []model.InspectionResult, clusterID, ruleID uint) {
	if h.db == nil {
		return
	}
	for i := range results {
		var previous model.InspectionResult
		err := h.db.Table("inspection_results").
			Joins("JOIN inspection_reports ON inspection_reports.id = inspection_results.report_id").
			Where("inspection_reports.cluster_id = ? AND inspection_reports.rule_id = ? AND inspection_results.fingerprint = ?", clusterID, ruleID, results[i].Fingerprint).
			Order("inspection_results.created_at DESC").First(&previous).Error
		if err == nil {
			results[i].FirstSeenAt = previous.FirstSeenAt
			if results[i].FirstSeenAt == nil {
				results[i].FirstSeenAt = previous.LastSeenAt
			}
			results[i].Occurrence = previous.Occurrence + 1
			continue
		}
		if err != nil && !errorsIsNotFound(err) {
			continue
		}
		now := time.Now()
		results[i].FirstSeenAt = &now
	}
}

func errorsIsNotFound(err error) bool {
	return err == gorm.ErrRecordNotFound
}

func inspectionRiskScore(results []model.InspectionResult) float64 {
	var score float64
	for _, result := range results {
		weight := 0.0
		switch strings.ToLower(result.Severity) {
		case "critical":
			weight = 20
		case "high":
			weight = 10
		case "medium":
			weight = 5
		case "low":
			weight = 2
		default:
			weight = 1
		}
		switch result.Status {
		case "fail":
			score += weight
		case "warn":
			score += weight * 0.4
		}
	}
	if score > 100 {
		return 100
	}
	return score
}

func (h *InspectionHandler) updateReport(id uint, updates map[string]interface{}) {
	if h.db == nil || id == 0 || len(updates) == 0 {
		return
	}
	if err := h.db.Model(&model.InspectionReport{}).Where("id = ?", id).Updates(updates).Error; err != nil {
		if h.logger != nil {
			h.logger.Error("inspection report update failed", zap.Uint("report_id", id), zap.Error(err))
		}
	}
}

func (h *InspectionHandler) reportError(report *model.InspectionReport, message string) {
	report.Status = "failed"
	report.Phase = "failed"
	report.Error = message
	report.Progress = 100
	now := time.Now()
	report.CompletedAt = &now
	_ = h.db.Save(report).Error
}

func formatFindingEvidence(resourceType, name, namespace, message string, details any) string {
	payload := map[string]any{"resource_type": resourceType, "name": name, "namespace": namespace, "message": message, "details": details}
	b, _ := json.Marshal(payload)
	return string(b)
}

func checkFailure(resourceType, name, namespace string, err error) model.InspectionResult {
	return model.InspectionResult{
		ResourceType: resourceType,
		ResourceName: name,
		Namespace:    namespace,
		Status:       "fail",
		Message:      fmt.Sprintf("采集失败: %v", err),
		Evidence:     formatFindingEvidence(resourceType, name, namespace, err.Error(), nil),
	}
}
