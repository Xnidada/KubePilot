package inspection

import (
	"context"
	"encoding/json"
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
	RiskScore float64        `json:"risk_score"`
	Status    string         `json:"status"`
	Summary   map[string]int `json:"summary"`
	Findings  []aiFinding    `json:"findings"`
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
	input := aiInspectionInput{ReportID: report.ID, ClusterID: report.ClusterID, RiskScore: report.RiskScore, Status: report.Status, Summary: map[string]int{"total": report.TotalChecks, "passed": report.Passed, "failed": report.Failed, "warnings": report.Warnings}, Findings: make([]aiFinding, 0, len(results))}
	for _, result := range results {
		input.Findings = append(input.Findings, aiFinding{ID: result.ID, CheckID: result.CheckID, Severity: result.Severity, Status: result.Status, ResourceType: result.ResourceType, ResourceName: result.ResourceName, Namespace: result.Namespace, Message: result.Message, Evidence: truncate(result.Evidence, 2000), Remediation: result.Remediation, Occurrence: result.Occurrence})
	}
	payload, _ := json.Marshal(input)
	system := `你是企业级 Kubernetes 巡检报告分析器。你只能依据用户提供的结构化巡检结果和 evidence 生成报告，不能猜测集群状态。规则引擎的 pass/fail/warn 是权威结论，你只能解释、排序和提出整改计划。任何结论必须引用 finding_id。请输出严格 JSON，不要 Markdown，格式为：{"title":"","executive_summary":"","risk_level":"critical|high|medium|low|unknown","top_risks":[{"finding_id":0,"title":"","impact":"","action":"","priority":"P0|P1|P2|P3"}],"root_causes":[{"finding_ids":[0],"cause":"","confidence":"high|medium|low"}],"plan":[{"phase":"立即|短期|长期","actions":[""],"finding_ids":[0]}],"unknowns":[{"reason":"","next_step":""}],"evidence_notes":""}`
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
	content := strings.TrimSpace(resp.Content)
	content = strings.TrimPrefix(content, "```json")
	content = strings.TrimSuffix(strings.TrimSpace(content), "```")
	var structured map[string]any
	if err := json.Unmarshal([]byte(content), &structured); err != nil {
		structured = map[string]any{"title": "AI 巡检报告", "executive_summary": content, "risk_level": "unknown", "top_risks": []any{}, "root_causes": []any{}, "plan": []any{}, "unknowns": []any{map[string]any{"reason": "模型未返回严格 JSON", "next_step": "请重新生成报告"}}}
		b, _ := json.Marshal(structured)
		content = string(b)
	}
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
