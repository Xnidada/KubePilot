package inspection

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/llm"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/crypto"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"go.uber.org/zap"
)

type aiFinding struct {
	ID           uint   `json:"id"`
	CheckID      string `json:"check_id"`
	Severity     string `json:"severity"`
	Status       string `json:"status"`
	ResourceType string `json:"resource_type"`
	ResourceName string `json:"resource_name"`
	Namespace    string `json:"namespace"`
	Message      string `json:"message"`
	Evidence     string `json:"evidence"`
	Remediation  string `json:"remediation"`
	Occurrence   int    `json:"occurrence"`
}

type aiInspectionInput struct {
	ReportID  uint           `json:"report_id"`
	ClusterID uint           `json:"cluster_id"`
	Resources []string       `json:"resources"`
	RiskScore float64        `json:"risk_score"`
	Status    string         `json:"status"`
	Summary   map[string]int `json:"summary"`
	Findings  []aiFinding    `json:"findings"`
	Incidents []aiIncident   `json:"related_incidents,omitempty"`
}

type aiIncident struct {
	ID         uint   `json:"id"`
	Title      string `json:"title"`
	Severity   string `json:"severity"`
	Status     string `json:"status"`
	Summary    string `json:"summary"`
	LastSeenAt string `json:"last_seen_at"`
	RootCause  string `json:"root_cause,omitempty"`
}

type aiMarkdownRisk struct {
	FindingID uint   `json:"finding_id"`
	Title     string `json:"title"`
	Impact    string `json:"impact"`
	Action    string `json:"action"`
	Priority  string `json:"priority"`
}

type aiMarkdownCause struct {
	FindingIDs []uint `json:"finding_ids"`
	Cause      string `json:"cause"`
	Confidence string `json:"confidence"`
}

type aiMarkdownPlan struct {
	Phase      string   `json:"phase"`
	Actions    []string `json:"actions"`
	FindingIDs []uint   `json:"finding_ids"`
}

type aiMarkdownUnknown struct {
	Reason   string `json:"reason"`
	NextStep string `json:"next_step"`
}

type aiMarkdownDocument struct {
	Title            string              `json:"title"`
	ExecutiveSummary string              `json:"executive_summary"`
	RiskLevel        string              `json:"risk_level"`
	TopRisks         []aiMarkdownRisk    `json:"top_risks"`
	RootCauses       []aiMarkdownCause   `json:"root_causes"`
	Plan             []aiMarkdownPlan    `json:"plan"`
	Unknowns         []aiMarkdownUnknown `json:"unknowns"`
	EvidenceNotes    string              `json:"evidence_notes"`
}

// normalizeAIReportMarkdown accepts both the current Markdown contract and
// legacy JSON responses, returning one stable format for API consumers and
// downloads. This also makes previously generated reports render correctly.
func normalizeAIReportMarkdown(content string) string {
	content = strings.TrimSpace(content)
	if strings.HasPrefix(content, "```") {
		lines := strings.Split(content, "\n")
		if len(lines) >= 2 {
			lines = lines[1:]
			if len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) == "```" {
				lines = lines[:len(lines)-1]
			}
			content = strings.TrimSpace(strings.Join(lines, "\n"))
		}
	}
	if content == "" {
		return "# AI 巡检报告\n\n报告内容为空。"
	}

	var document aiMarkdownDocument
	if err := json.Unmarshal([]byte(content), &document); err != nil {
		if strings.HasPrefix(content, "#") {
			return content
		}
		return "# AI 巡检报告\n\n" + content
	}
	if document.Title == "" {
		document.Title = "AI 巡检报告"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "# %s\n\n", document.Title)
	if document.ExecutiveSummary != "" {
		b.WriteString("## 执行摘要\n\n" + document.ExecutiveSummary + "\n\n")
	}
	if document.RiskLevel != "" {
		fmt.Fprintf(&b, "**风险等级：** `%s`\n\n", document.RiskLevel)
	}
	if len(document.TopRisks) > 0 {
		b.WriteString("## 主要风险\n\n")
		for _, risk := range document.TopRisks {
			fmt.Fprintf(&b, "### [%s] %s（finding_id: %d）\n\n", risk.Priority, risk.Title, risk.FindingID)
			if risk.Impact != "" {
				b.WriteString("- **影响：** " + risk.Impact + "\n")
			}
			if risk.Action != "" {
				b.WriteString("- **建议：** " + risk.Action + "\n")
			}
			b.WriteString("\n")
		}
	}
	if len(document.RootCauses) > 0 {
		b.WriteString("## 根因分析\n\n")
		for _, cause := range document.RootCauses {
			fmt.Fprintf(&b, "- **Finding：** %s；**置信度：** `%s`；**根因：** %s\n", formatFindingIDs(cause.FindingIDs), cause.Confidence, cause.Cause)
		}
		b.WriteString("\n")
	}
	if len(document.Plan) > 0 {
		b.WriteString("## 整改计划\n\n")
		for _, phase := range document.Plan {
			fmt.Fprintf(&b, "### %s\n\n", phase.Phase)
			for _, action := range phase.Actions {
				b.WriteString("- " + action + "\n")
			}
			if len(phase.FindingIDs) > 0 {
				b.WriteString("- **关联 Finding：** " + formatFindingIDs(phase.FindingIDs) + "\n")
			}
			b.WriteString("\n")
		}
	}
	if len(document.Unknowns) > 0 {
		b.WriteString("## 未知项与数据缺口\n\n")
		for _, unknown := range document.Unknowns {
			fmt.Fprintf(&b, "- **原因：** %s\n  **下一步：** %s\n", unknown.Reason, unknown.NextStep)
		}
		b.WriteString("\n")
	}
	if document.EvidenceNotes != "" {
		b.WriteString("## 证据说明\n\n" + document.EvidenceNotes + "\n")
	}
	return strings.TrimSpace(b.String())
}

func formatFindingIDs(ids []uint) string {
	if len(ids) == 0 {
		return "无"
	}
	values := make([]string, 0, len(ids))
	for _, id := range ids {
		values = append(values, fmt.Sprintf("finding_id: %d", id))
	}
	return strings.Join(values, ", ")
}

// GenerateAIReport queues an evidence-grounded report generation request.
func (h *InspectionHandler) GenerateAIReport(c *gin.Context) {
	id := c.Param("id")
	var report model.InspectionReport
	if err := h.db.First(&report, id).Error; err != nil {
		response.NotFound(c, "report not found")
		return
	}
	if !authz.EnsureScope(c, "inspection", "ai_report", report.ClusterID, "*") {
		return
	}
	if report.Status == "running" {
		response.BadRequest(c, "巡检尚未完成，完成后才能生成 AI 报告")
		return
	}
	if (report.AIStatus == "running" || report.AIStatus == "pending") && time.Since(report.UpdatedAt) < 2*time.Minute {
		response.Success(c, gin.H{"report_id": report.ID, "status": report.AIStatus})
		return
	}
	h.updateReport(report.ID, map[string]interface{}{"ai_status": "pending", "ai_error": ""})
	go h.generateAIReport(report.ID)
	response.Success(c, gin.H{"report_id": report.ID, "status": "pending"})
}

func (h *InspectionHandler) startAIReport(reportID uint) {
	if h.db == nil || reportID == 0 {
		return
	}
	h.aiLogInfo("inspection AI report queued", reportID)
	var config model.LLMConfig
	if err := h.db.Where("is_active = ?", true).First(&config).Error; err != nil {
		h.aiLogError("inspection AI configuration unavailable", reportID, err)
		_ = h.db.Model(&model.InspectionReport{}).Where("id = ?", reportID).Updates(map[string]interface{}{"ai_status": "unavailable", "ai_error": "未配置激活的 AI 模型"}).Error
		return
	}
	h.updateReport(reportID, map[string]interface{}{"ai_status": "pending"})
	go h.generateAIReport(reportID)
}

func (h *InspectionHandler) generateAIReport(reportID uint) {
	if h.db == nil {
		return
	}
	h.aiLogInfo("inspection AI report worker started", reportID)
	h.updateReport(reportID, map[string]interface{}{"ai_status": "running", "ai_error": ""})

	// Report generation is deliberately bounded independently from the scan. A
	// provider that keeps an HTTP connection open must never leave a report in
	// "running" forever; the user can explicitly retry it.
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	var report model.InspectionReport
	if err := h.db.WithContext(ctx).First(&report, reportID).Error; err != nil {
		h.aiLogError("inspection AI report load failed", reportID, err)
		h.updateReport(reportID, map[string]interface{}{"ai_status": "failed", "ai_error": err.Error()})
		return
	}
	var config model.LLMConfig
	if err := h.db.WithContext(ctx).Where("is_active = ?", true).First(&config).Error; err != nil {
		h.aiLogError("inspection AI configuration load failed", reportID, err)
		h.updateReport(reportID, map[string]interface{}{"ai_status": "unavailable", "ai_error": "未配置激活的 AI 模型"})
		return
	}
	h.aiLogInfoFields("inspection AI configuration loaded", reportID, zap.String("provider", config.Provider), zap.String("model", config.Model))
	h.updateReport(reportID, map[string]interface{}{"ai_provider": config.Provider, "ai_model": config.Model})
	var rule model.InspectionRule
	resources := []string{}
	if err := h.db.WithContext(ctx).First(&rule, report.RuleID).Error; err == nil {
		resources = inspectionRuleResources(&rule)
	}
	if len(resources) == 0 && strings.TrimSpace(report.Scope) != "" {
		resources = strings.Split(report.Scope, ",")
	}
	apiKey, err := crypto.OpenSecret(config.APIKey, h.encryptKey)
	if err != nil {
		h.aiLogError("inspection AI API key decrypt failed", reportID, err)
		h.updateReport(reportID, map[string]interface{}{"ai_status": "failed", "ai_error": "AI API Key 解密失败"})
		return
	}
	client, err := llm.NewClient(&llm.LLMConfig{Provider: llm.LLMProvider(config.Provider), APIKey: apiKey, BaseURL: config.BaseURL, Model: config.Model, Temperature: 0.2, MaxTokens: config.MaxTokens, Timeout: config.Timeout})
	if err != nil {
		h.aiLogError("inspection AI client creation failed", reportID, err)
		h.updateReport(reportID, map[string]interface{}{"ai_status": "failed", "ai_error": err.Error()})
		return
	}
	var results []model.InspectionResult
	if err := h.db.WithContext(ctx).Where("report_id = ?", reportID).Order("severity DESC, id ASC").Limit(500).Find(&results).Error; err != nil {
		h.aiLogError("inspection AI findings load failed", reportID, err)
		h.updateReport(reportID, map[string]interface{}{"ai_status": "failed", "ai_error": err.Error()})
		return
	}
	input := aiInspectionInput{ReportID: report.ID, ClusterID: report.ClusterID, Resources: resources, RiskScore: report.RiskScore, Status: report.Status, Summary: map[string]int{"total": report.TotalChecks, "passed": report.Passed, "failed": report.Failed, "warnings": report.Warnings}, Findings: make([]aiFinding, 0, len(results))}
	for _, result := range results {
		input.Findings = append(input.Findings, aiFinding{ID: result.ID, CheckID: result.CheckID, Severity: result.Severity, Status: result.Status, ResourceType: result.ResourceType, ResourceName: result.ResourceName, Namespace: result.Namespace, Message: result.Message, Evidence: truncate(result.Evidence, 2000), Remediation: result.Remediation, Occurrence: result.Occurrence})
	}
	var relatedIncidents []model.Incident
	if err := h.db.WithContext(ctx).Where("cluster_id = ? AND status IN ?", report.ClusterID, []string{"open", "firing", "acknowledged"}).Order("last_seen_at DESC").Limit(10).Find(&relatedIncidents).Error; err == nil {
		input.Incidents = make([]aiIncident, 0, len(relatedIncidents))
		for _, incident := range relatedIncidents {
			input.Incidents = append(input.Incidents, aiIncident{ID: incident.ID, Title: incident.Title, Severity: incident.Severity, Status: incident.Status, Summary: truncate(incident.Summary, 1000), LastSeenAt: incident.LastSeenAt.Format(time.RFC3339), RootCause: truncate(incident.RootCause, 1000)})
		}
	}
	payload, _ := json.Marshal(input)
	system := `你是企业级 Kubernetes 巡检报告分析器。你只能依据用户提供的结构化巡检结果、resources、evidence 和 related_incidents 生成报告，不能猜测集群状态。规则引擎的 pass/fail/warn 是权威结论，你只能解释、排序和提出整改计划。任何结论必须引用 finding_id 或 incident_id；告警事件只能作为关联证据，不能替代巡检结论。该报告可能覆盖多个资源类型，必须按资源类型归纳检查覆盖范围、问题和风险，不得把一个资源的结论泛化到整个集群。请输出纯 Markdown，不要 JSON，不要代码围栏。报告必须包含：# 标题、## 执行摘要、检查范围（逐项列出资源类型）、风险等级、主要风险（引用 finding_id）、根因分析（说明关联 incident_id）、分阶段整改计划、未知项与数据缺口、证据说明。即使所有检查通过，也要明确说明覆盖范围和未检查的数据缺口。`
	request := &llm.ChatRequest{Messages: []llm.Message{{Role: "system", Content: system}, {Role: "user", Content: "请分析以下巡检数据并生成中文企业级报告：\n" + string(payload)}}}
	type chatResult struct {
		response *llm.ChatResponse
		err      error
	}
	resultCh := make(chan chatResult, 1)
	h.aiLogInfoFields("inspection AI request started", reportID, zap.Int("findings", len(results)))
	go func() {
		resp, callErr := client.Chat(ctx, request)
		resultCh <- chatResult{response: resp, err: callErr}
	}()
	var result chatResult
	select {
	case result = <-resultCh:
	case <-ctx.Done():
		h.aiLogError("inspection AI request timed out", reportID, ctx.Err())
		h.updateReport(reportID, map[string]interface{}{"ai_status": "failed", "ai_error": "AI 报告生成超时或被取消"})
		return
	}
	resp, err := result.response, result.err
	if err != nil {
		h.aiLogError("inspection AI request failed", reportID, err)
		h.updateReport(reportID, map[string]interface{}{"ai_status": "failed", "ai_provider": config.Provider, "ai_model": config.Model, "ai_error": err.Error()})
		return
	}
	content := normalizeAIReportMarkdown(resp.Content)
	if err := h.db.WithContext(ctx).Model(&model.InspectionReport{}).Where("id = ?", reportID).Updates(map[string]interface{}{"ai_status": "completed", "ai_provider": config.Provider, "ai_model": config.Model, "ai_report": content, "ai_tokens": resp.Usage.TotalTokens, "ai_error": ""}).Error; err != nil {
		// Keep the report observable even if a partially migrated database rejects
		// one of the optional AI metadata columns.
		h.aiLogError("inspection AI report persistence failed", reportID, err)
		_ = h.db.Model(&model.InspectionReport{}).Where("id = ?", reportID).Updates(map[string]interface{}{"ai_status": "failed", "ai_error": "AI 报告已生成但保存失败: " + err.Error()}).Error
		return
	}
	h.aiLogInfoFields("inspection AI report completed", reportID, zap.Int("tokens", resp.Usage.TotalTokens))
}

func (h *InspectionHandler) aiLogInfo(message string, reportID uint) {
	h.aiLogInfoFields(message, reportID)
}

func (h *InspectionHandler) aiLogInfoFields(message string, reportID uint, fields ...zap.Field) {
	if h.logger != nil {
		h.logger.Info(message, append([]zap.Field{zap.Uint("report_id", reportID)}, fields...)...)
	}
}

func (h *InspectionHandler) aiLogError(message string, reportID uint, err error) {
	if h.logger != nil {
		h.logger.Error(message, zap.Uint("report_id", reportID), zap.Error(err))
	}
}

func truncate(value string, max int) string {
	runes := []rune(value)
	if len(runes) <= max {
		return value
	}
	return string(runes[:max]) + "..."
}
