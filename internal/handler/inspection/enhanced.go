package inspection

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/kubepilot/kubepilot/internal/model"
	"go.uber.org/zap"
	"gorm.io/gorm"
)

func inspectionRuleResources(rule *model.InspectionRule) []string {
	if rule == nil {
		return nil
	}
	var resources []string
	if strings.TrimSpace(rule.Resources) != "" {
		_ = json.Unmarshal([]byte(rule.Resources), &resources)
		if len(resources) == 0 {
			resources = strings.Split(rule.Resources, ",")
		}
	}
	if len(resources) == 0 && strings.TrimSpace(rule.Resource) != "" {
		resources = []string{rule.Resource}
	}
	seen := make(map[string]struct{}, len(resources))
	result := make([]string, 0, len(resources))
	for _, resource := range resources {
		resource = strings.ToLower(strings.TrimSpace(resource))
		if resource == "" {
			continue
		}
		if _, ok := seen[resource]; ok {
			continue
		}
		seen[resource] = struct{}{}
		result = append(result, resource)
	}
	return result
}

func normalizeRuleResources(rule *model.InspectionRule) error {
	resources := inspectionRuleResources(rule)
	if len(resources) == 0 {
		return fmt.Errorf("至少选择一个检查资源")
	}
	if len(resources) > 1 && strings.TrimSpace(rule.CheckID) != "" {
		return fmt.Errorf("多资源规则不能指定单一检查控制项，请使用按资源自动匹配")
	}
	if len(resources) > 1 && strings.TrimSpace(rule.CheckType) != "" && rule.CheckType != "status" {
		return fmt.Errorf("多资源规则不能指定单一检查类型，请使用按资源自动匹配")
	}
	rule.Resource = resources[0]
	encoded, err := json.Marshal(resources)
	if err != nil {
		return fmt.Errorf("检查资源格式无效: %w", err)
	}
	rule.Resources = string(encoded)
	return nil
}

func applyCheckDefaults(rule *model.InspectionRule) {
	if rule.Version <= 0 {
		rule.Version = 1
	}
	if strings.TrimSpace(rule.CheckID) == "" && len(inspectionRuleResources(rule)) <= 1 {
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
	if h.db == nil || len(results) == 0 {
		return
	}
	type baseline struct {
		Fingerprint string
		FirstSeenAt *time.Time
		LastSeenAt  *time.Time
		Occurrence  int
	}
	query := h.db.Table("inspection_results AS f").
		Joins("JOIN inspection_reports AS r ON r.id = f.report_id").
		Where("r.cluster_id = ? AND r.rule_id = ?", clusterID, ruleID).
		Session(&gorm.Session{})
	const fields = "f.fingerprint, f.first_seen_at, f.last_seen_at, f.occurrence"
	// Preserve First's ascending primary key tie-break for equal timestamps.
	const newest = "f.created_at DESC, f.id ASC"
	for batch := range slices.Chunk(results, 10000) {
		fingerprints := make([]string, len(batch))
		for i := range batch {
			fingerprints[i] = batch[i].Fingerprint
		}
		var rows []baseline
		err := query.Select("DISTINCT ON (f.fingerprint) "+fields).
			Where("f.fingerprint IN ?", fingerprints).
			Order("f.fingerprint, " + newest).Find(&rows).Error
		latest := make(map[string]baseline, len(rows))
		for _, row := range rows {
			latest[row.Fingerprint] = row
		}
		for i := range batch {
			result := &batch[i]
			previous, found := latest[result.Fingerprint]
			if err != nil {
				lookupErr := query.Select(fields).Where("f.fingerprint = ?", result.Fingerprint).
					Order(newest).Take(&previous).Error
				if lookupErr != nil && lookupErr != gorm.ErrRecordNotFound {
					continue
				}
				found = lookupErr == nil
			}
			if !found {
				now := time.Now()
				result.FirstSeenAt = &now
				continue
			}
			result.FirstSeenAt = previous.FirstSeenAt
			if result.FirstSeenAt == nil {
				result.FirstSeenAt = previous.LastSeenAt
			}
			result.Occurrence = previous.Occurrence + 1
		}
	}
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
