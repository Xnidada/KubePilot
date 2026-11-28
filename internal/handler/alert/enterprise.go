package alert

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/llm"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/crypto"
	"github.com/kubepilot/kubepilot/internal/pkg/netutil"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	alertService "github.com/kubepilot/kubepilot/internal/service/alert"
	"gorm.io/gorm"
)

type EnterpriseHandler struct {
	*Handler
	encryptKey    string
	prometheusURL string
	httpClient    *http.Client
}

func NewEnterpriseHandler(db *gorm.DB, encryptKey, prometheusURL string) *EnterpriseHandler {
	return &EnterpriseHandler{Handler: NewHandler(db), encryptKey: encryptKey, prometheusURL: strings.TrimRight(strings.TrimSpace(prometheusURL), "/"), httpClient: &http.Client{Timeout: 20 * time.Second}}
}

func (h *EnterpriseHandler) ListMetrics(c *gin.Context) {
	var metrics []model.MetricDefinition
	query := h.db.Where("enabled = ?", true).Order("key ASC")
	if source := strings.TrimSpace(c.Query("source")); source != "" {
		query = query.Where("source = ?", source)
	}
	if err := query.Find(&metrics).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, metrics)
}

func (h *EnterpriseHandler) GetMetric(c *gin.Context) {
	var metric model.MetricDefinition
	if err := h.db.Where("key = ?", c.Param("key")).First(&metric).Error; err != nil {
		response.NotFound(c, "metric not found")
		return
	}
	response.Success(c, metric)
}

func (h *EnterpriseHandler) QueryMetric(c *gin.Context) {
	if h.prometheusURL == "" {
		response.BadRequest(c, "Prometheus/VictoriaMetrics endpoint is not configured")
		return
	}
	query := strings.TrimSpace(c.Query("query"))
	if query == "" || len(query) > 4096 {
		response.BadRequest(c, "query is required and must be <= 4096 characters")
		return
	}
	if !strings.HasPrefix(strings.ToLower(h.prometheusURL), "http://") && !strings.HasPrefix(strings.ToLower(h.prometheusURL), "https://") {
		response.BadRequest(c, "invalid metrics endpoint")
		return
	}
	path := "/api/v1/query"
	values := url.Values{"query": []string{query}}
	if start := c.Query("start"); start != "" {
		path = "/api/v1/query_range"
		values.Set("start", start)
	}
	if end := c.Query("end"); end != "" {
		path = "/api/v1/query_range"
		values.Set("end", end)
	}
	if step := c.Query("step"); step != "" {
		path = "/api/v1/query_range"
		values.Set("step", step)
	}
	if err := netutil.ValidateOutboundURL(h.prometheusURL); err != nil {
		response.BadRequest(c, "invalid metrics endpoint: "+err.Error())
		return
	}
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, h.prometheusURL+path+"?"+values.Encode(), nil)
	if err != nil {
		response.BadRequest(c, err.Error())
		return
	}
	res, err := h.httpClient.Do(req)
	if err != nil {
		response.BadRequest(c, "metrics query failed: "+err.Error())
		return
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		response.Error(c, res.StatusCode, string(body))
		return
	}
	c.Data(http.StatusOK, "application/json", body)
}

func (h *EnterpriseHandler) ListIncidents(c *gin.Context) {
	page, size := parsePage(c, 20)
	query := h.db.Model(&model.Incident{}).Order("last_seen_at DESC")
	if value := c.Query("status"); value != "" {
		query = query.Where("status = ?", value)
	}
	if value := c.Query("severity"); value != "" {
		query = query.Where("severity = ?", value)
	}
	if value := c.Query("cluster_id"); value != "" {
		query = query.Where("cluster_id = ?", value)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	var incidents []model.Incident
	if err := query.Offset((page - 1) * size).Limit(size).Find(&incidents).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.PageSuccess(c, incidents, total, page, size)
}

func (h *EnterpriseHandler) GetIncident(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var incident model.Incident
	if err := h.db.First(&incident, id).Error; err != nil {
		response.NotFound(c, "incident not found")
		return
	}
	var links []model.IncidentAlert
	_ = h.db.Where("incident_id = ?", id).Find(&links).Error
	response.Success(c, gin.H{"incident": incident, "alerts": links})
}

func (h *EnterpriseHandler) ListSimilarIncidents(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var source model.Incident
	if err := h.db.First(&source, id).Error; err != nil {
		response.NotFound(c, "incident not found")
		return
	}
	var rows []model.Incident
	query := h.db.Where("id <> ? AND cluster_id = ? AND severity = ?", source.ID, source.ClusterID, source.Severity).Order("last_seen_at DESC").Limit(20)
	if strings.TrimSpace(source.Title) != "" {
		query = query.Where("title ILIKE ?", "%"+strings.Split(source.Title, " ")[0]+"%")
	}
	if err := query.Find(&rows).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, rows)
}

func (h *EnterpriseHandler) ListActions(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var rows []model.AlertActionRequest
	if err := h.db.Where("incident_id = ?", id).Order("created_at DESC").Find(&rows).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, rows)
}

func (h *EnterpriseHandler) CreateAction(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var incident model.Incident
	if err := h.db.First(&incident, id).Error; err != nil {
		response.NotFound(c, "incident not found")
		return
	}
	var req struct {
		ActionType string         `json:"action_type" binding:"required"`
		Payload    map[string]any `json:"payload"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid action request: "+err.Error())
		return
	}
	if req.ActionType != "restart_deployment" && req.ActionType != "scale_deployment" {
		response.BadRequest(c, "unsupported action type")
		return
	}
	raw, _ := json.Marshal(req.Payload)
	action := model.AlertActionRequest{IncidentID: incident.ID, ClusterID: incident.ClusterID, ActionType: req.ActionType, Payload: string(raw), Status: "pending", RequestedBy: c.GetUint("user_id")}
	if err := h.db.Create(&action).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Created(c, action)
}

func (h *EnterpriseHandler) ApproveAction(c *gin.Context) {
	actionID, err := strconv.ParseUint(c.Param("actionId"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid action id")
		return
	}
	var action model.AlertActionRequest
	if err := h.db.First(&action, actionID).Error; err != nil {
		response.NotFound(c, "action not found")
		return
	}
	if action.Status != "pending" {
		response.Error(c, http.StatusConflict, "action is not pending")
		return
	}
	uid := c.GetUint("user_id")
	now := time.Now()
	if err := h.db.Model(&action).Updates(map[string]any{"status": "approved", "approved_by": uid, "approved_at": now}).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if err := alertService.ExecuteApprovedAction(c.Request.Context(), h.db, &action); err != nil {
		_ = h.db.Model(&action).Updates(map[string]any{"status": "failed", "result": err.Error()})
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, action)
}

func (h *EnterpriseHandler) AcknowledgeIncident(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	uid := c.GetUint("user_id")
	now := time.Now()
	updates := map[string]any{"status": "acknowledged", "owner_id": uid, "acked_at": now}
	result := h.db.Model(&model.Incident{}).Where("id = ? AND status IN ?", id, []string{"open", "firing"}).Updates(updates)
	if result.Error != nil {
		response.InternalError(c, result.Error.Error())
		return
	}
	if result.RowsAffected == 0 {
		response.Error(c, http.StatusConflict, "incident is already closed or acknowledged")
		return
	}
	response.Success(c, gin.H{"id": id, "status": "acknowledged", "acked_at": now})
}

func (h *EnterpriseHandler) CreateSilence(c *gin.Context) {
	var req struct {
		Name     string            `json:"name" binding:"required"`
		Matchers map[string]string `json:"matchers"`
		Reason   string            `json:"reason"`
		StartsAt time.Time         `json:"starts_at"`
		EndsAt   time.Time         `json:"ends_at"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid silence: "+err.Error())
		return
	}
	if req.EndsAt.IsZero() || !req.EndsAt.After(req.StartsAt) {
		response.BadRequest(c, "ends_at must be after starts_at")
		return
	}
	raw, _ := json.Marshal(req.Matchers)
	silence := model.AlertSilence{Name: req.Name, Matchers: string(raw), Reason: req.Reason, CreatedBy: c.GetUint("user_id"), StartsAt: req.StartsAt, EndsAt: req.EndsAt}
	if err := h.db.Create(&silence).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Created(c, silence)
}

func (h *EnterpriseHandler) ListSilences(c *gin.Context) {
	var rows []model.AlertSilence
	if err := h.db.Order("ends_at DESC").Find(&rows).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, rows)
}

func (h *EnterpriseHandler) DeleteSilence(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid silence id")
		return
	}
	if err := h.db.Delete(&model.AlertSilence{}, id).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, gin.H{"deleted": 1})
}

func (h *EnterpriseHandler) CreateMaintenanceWindow(c *gin.Context) {
	var req struct {
		Name     string            `json:"name" binding:"required"`
		Matchers map[string]string `json:"matchers"`
		Reason   string            `json:"reason"`
		StartsAt time.Time         `json:"starts_at"`
		EndsAt   time.Time         `json:"ends_at"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid maintenance window: "+err.Error())
		return
	}
	if req.EndsAt.IsZero() || !req.EndsAt.After(req.StartsAt) {
		response.BadRequest(c, "ends_at must be after starts_at")
		return
	}
	raw, _ := json.Marshal(req.Matchers)
	window := model.AlertMaintenanceWindow{Name: req.Name, Matchers: string(raw), Reason: req.Reason, CreatedBy: c.GetUint("user_id"), StartsAt: req.StartsAt, EndsAt: req.EndsAt}
	if err := h.db.Create(&window).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Created(c, window)
}

func (h *EnterpriseHandler) ListMaintenanceWindows(c *gin.Context) {
	var rows []model.AlertMaintenanceWindow
	if err := h.db.Order("ends_at DESC").Find(&rows).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, rows)
}

func (h *EnterpriseHandler) DeleteMaintenanceWindow(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid maintenance window id")
		return
	}
	if err := h.db.Delete(&model.AlertMaintenanceWindow{}, id).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, gin.H{"deleted": 1})
}

func (h *EnterpriseHandler) Overview(c *gin.Context) {
	var active, critical, acknowledged, resolved int64
	h.db.Model(&model.Incident{}).Where("status IN ?", []string{"open", "firing"}).Count(&active)
	h.db.Model(&model.Incident{}).Where("status IN ? AND severity IN ?", []string{"open", "firing"}, []string{"critical", "high"}).Count(&critical)
	h.db.Model(&model.Incident{}).Where("status = ?", "acknowledged").Count(&acknowledged)
	h.db.Model(&model.Incident{}).Where("status = ?", "resolved").Count(&resolved)
	var firing, resolvedAlerts int64
	h.db.Model(&model.AlertHistory{}).Where("status = ?", "firing").Count(&firing)
	h.db.Model(&model.AlertHistory{}).Where("status = ?", "resolved").Count(&resolvedAlerts)
	response.Success(c, gin.H{"active_incidents": active, "critical_incidents": critical, "acknowledged_incidents": acknowledged, "resolved_incidents": resolved, "firing_alerts": firing, "resolved_alerts": resolvedAlerts})
}

func (h *EnterpriseHandler) GenerateIncidentAIReport(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var incident model.Incident
	if err := h.db.First(&incident, id).Error; err != nil {
		response.NotFound(c, "incident not found")
		return
	}
	h.db.Model(&incident).Updates(map[string]any{"ai_status": "pending", "ai_error": ""})
	go h.generateIncidentAIReport(incident.ID)
	response.Success(c, gin.H{"incident_id": incident.ID, "status": "pending"})
}

func (h *EnterpriseHandler) generateIncidentAIReport(id uint) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	var incident model.Incident
	if h.db.WithContext(ctx).First(&incident, id).Error != nil {
		return
	}
	var config model.LLMConfig
	if h.db.WithContext(ctx).Where("is_active = ?", true).First(&config).Error != nil {
		h.db.Model(&incident).Updates(map[string]any{"ai_status": "unavailable", "ai_error": "未配置激活的 AI 模型"})
		return
	}
	apiKey, err := crypto.OpenSecret(config.APIKey, h.encryptKey)
	if err != nil {
		h.db.Model(&incident).Updates(map[string]any{"ai_status": "failed", "ai_error": "AI API Key 解密失败"})
		return
	}
	var links []model.IncidentAlert
	_ = h.db.WithContext(ctx).Where("incident_id = ?", id).Find(&links).Error
	var histories []model.AlertHistory
	ids := make([]uint, 0, len(links))
	for _, link := range links {
		ids = append(ids, link.HistoryID)
	}
	if len(ids) > 0 {
		_ = h.db.WithContext(ctx).Where("id IN ?", ids).Find(&histories).Error
	}
	payload, _ := json.Marshal(map[string]any{"incident": incident, "alerts": histories})
	client, err := llm.NewClient(&llm.LLMConfig{Provider: llm.LLMProvider(config.Provider), APIKey: apiKey, BaseURL: config.BaseURL, Model: config.Model, Temperature: 0.2, MaxTokens: config.MaxTokens, Timeout: config.Timeout})
	if err != nil {
		h.db.Model(&incident).Updates(map[string]any{"ai_status": "failed", "ai_error": err.Error()})
		return
	}
	resp, err := client.Chat(ctx, &llm.ChatRequest{Messages: []llm.Message{{Role: "system", Content: "你是企业级 Kubernetes 事件分析器。只能依据告警和事件证据，输出中文 Markdown，必须包含影响范围、根因候选、证据、处置步骤、未知项，不得编造集群状态。"}, {Role: "user", Content: "请分析以下 Incident：\n" + string(payload)}}})
	if err != nil {
		h.db.Model(&incident).Updates(map[string]any{"ai_status": "failed", "ai_error": err.Error()})
		return
	}
	h.db.Model(&incident).Updates(map[string]any{"ai_status": "completed", "ai_report": resp.Content, "ai_tokens": resp.Usage.TotalTokens, "ai_error": ""})
}

func (h *EnterpriseHandler) incidentFingerprint(clusterID uint, labels map[string]string) string {
	raw, _ := json.Marshal(labels)
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d:%s", clusterID, raw)))
	return hex.EncodeToString(sum[:])
}

func externalAlertFingerprint(labels map[string]string) string {
	keys := make([]string, 0, len(labels))
	for key := range labels {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	var builder strings.Builder
	for _, key := range keys {
		builder.WriteString(key)
		builder.WriteByte('=')
		builder.WriteString(labels[key])
		builder.WriteByte(';')
	}
	sum := sha256.Sum256([]byte(builder.String()))
	return hex.EncodeToString(sum[:])
}

func linkExternalIncident(db *gorm.DB, history *model.AlertHistory) error {
	var incident model.Incident
	result := db.Where("fingerprint = ? AND status IN ?", history.Fingerprint, []string{"open", "firing", "acknowledged"}).First(&incident)
	now := time.Now()
	if history.Status == "resolved" {
		if result.Error == nil {
			return db.Model(&incident).Updates(map[string]any{"status": "resolved", "resolved_at": now, "last_seen_at": now}).Error
		}
		return nil
	}
	if result.Error == gorm.ErrRecordNotFound {
		incident = model.Incident{Title: history.Message, Severity: history.Severity, Status: "open", Fingerprint: history.Fingerprint, Summary: history.Message, FirstSeenAt: now, LastSeenAt: now}
		if err := db.Create(&incident).Error; err != nil {
			return err
		}
	} else if result.Error != nil {
		return result.Error
	} else {
		_ = db.Model(&incident).Updates(map[string]any{"last_seen_at": now}).Error
	}
	history.IncidentID = &incident.ID
	_ = db.Model(history).Update("incident_id", incident.ID).Error
	return db.Where("incident_id = ? AND history_id = ?", incident.ID, history.ID).FirstOrCreate(&model.IncidentAlert{IncidentID: incident.ID, HistoryID: history.ID}).Error
}

func parsePage(c *gin.Context, defaultSize int) (int, int) {
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	size, _ := strconv.Atoi(c.DefaultQuery("size", strconv.Itoa(defaultSize)))
	if page < 1 {
		page = 1
	}
	if size < 1 || size > 100 {
		size = defaultSize
	}
	return page, size
}
