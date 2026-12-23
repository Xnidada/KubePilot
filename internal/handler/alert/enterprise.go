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
	var timeline []model.IncidentTimeline
	_ = h.db.Where("incident_id = ?", id).Order("created_at ASC").Find(&timeline).Error
	response.Success(c, gin.H{"incident": incident, "alerts": links, "timeline": timeline})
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

// AnalyzeIncidentCorrelation returns deterministic evidence links that are
// safe to feed to an AI root-cause prompt. It never claims a causal result
// without shared labels, time proximity or an existing correlation key.
func (h *EnterpriseHandler) AnalyzeIncidentCorrelation(c *gin.Context) {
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
	query := h.db.Where("id <> ? AND cluster_id = ?", source.ID, source.ClusterID).Order("last_seen_at DESC").Limit(20)
	if strings.TrimSpace(source.CorrelationKey) != "" {
		query = query.Where("correlation_key = ?", source.CorrelationKey)
	} else {
		query = query.Where("severity = ? AND last_seen_at BETWEEN ? AND ?", source.Severity, source.FirstSeenAt.Add(-15*time.Minute), source.LastSeenAt.Add(15*time.Minute))
	}
	var related []model.Incident
	if err := query.Find(&related).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	shared := incidentDimensions(h.db.WithContext(c.Request.Context()), source.ID)
	candidates := make([]string, 0, 3)
	for dimension, count := range shared {
		if count > 0 {
			candidates = append(candidates, dimension)
		}
		if len(candidates) >= 3 {
			break
		}
	}
	response.Success(c, gin.H{"incident_id": source.ID, "correlated_incidents": related, "shared_dimensions": shared, "root_cause_candidates": candidates})
}

// Stream the optional evidence so a large incident never buffers all label
// payloads. A failed query still leaves related incidents available.
func incidentDimensions(db *gorm.DB, incidentID uint) map[string]int {
	rows, err := db.Model(&model.IncidentAlert{}).
		Select("alert_history.labels").
		Joins("JOIN alert_history ON alert_history.id = incident_alerts.history_id").
		Where("incident_alerts.incident_id = ?", incidentID).Rows()
	if err != nil {
		return map[string]int{}
	}
	defer rows.Close()
	shared := make(map[string]int)
	for rows.Next() {
		var raw []byte
		var labels map[string]string
		if err := rows.Scan(&raw); err != nil || json.Unmarshal(raw, &labels) != nil {
			continue
		}
		for _, key := range []string{"service", "workload", "app", "component", "team", "namespace"} {
			if labels[key] != "" {
				shared[key+"="+labels[key]]++
			}
		}
	}
	if rows.Err() != nil {
		// Don't rank candidates using a partial result.
		return map[string]int{}
	}
	return shared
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
	var incident model.Incident
	if err := h.db.Where("id = ? AND status IN ?", id, []string{"open", "firing"}).First(&incident).Error; err != nil {
		response.Error(c, http.StatusConflict, "incident is already closed or acknowledged")
		return
	}
	mtta := int64(now.Sub(incident.FirstSeenAt).Seconds())
	updates := map[string]any{"status": "acknowledged", "owner_id": uid, "assigned_at": now, "acked_at": now, "mtta_seconds": mtta}
	result := h.db.Model(&incident).Updates(updates)
	if result.Error != nil {
		response.InternalError(c, result.Error.Error())
		return
	}
	if result.RowsAffected == 0 {
		response.Error(c, http.StatusConflict, "incident is already closed or acknowledged")
		return
	}
	_ = h.db.Create(&model.IncidentTimeline{IncidentID: incident.ID, EventType: "acknowledged", ActorID: uid, Details: fmt.Sprintf("mtta_seconds=%d", mtta), CreatedAt: now}).Error
	response.Success(c, gin.H{"id": id, "status": "acknowledged", "acked_at": now})
}

func (h *EnterpriseHandler) ListIncidentTimeline(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var rows []model.IncidentTimeline
	if err := h.db.Where("incident_id = ?", id).Order("created_at ASC").Find(&rows).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, rows)
}

func (h *EnterpriseHandler) AssignIncident(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var req struct {
		OwnerID *uint `json:"owner_id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid assignment: "+err.Error())
		return
	}
	if req.OwnerID != nil && *req.OwnerID != 0 {
		var user model.User
		if err := h.db.Select("id").First(&user, *req.OwnerID).Error; err != nil {
			response.BadRequest(c, "owner user not found")
			return
		}
	}
	now := time.Now()
	updates := map[string]any{"owner_id": req.OwnerID, "assigned_at": now}
	if req.OwnerID == nil || *req.OwnerID == 0 {
		updates["assigned_at"] = nil
	}
	result := h.db.Model(&model.Incident{}).Where("id = ?", id).Updates(updates)
	if result.Error != nil {
		response.InternalError(c, result.Error.Error())
		return
	}
	if result.RowsAffected == 0 {
		response.NotFound(c, "incident not found")
		return
	}
	details, _ := json.Marshal(map[string]any{"owner_id": req.OwnerID})
	_ = h.db.Create(&model.IncidentTimeline{IncidentID: uint(id), EventType: "assigned", ActorID: c.GetUint("user_id"), Details: string(details), CreatedAt: now}).Error
	response.Success(c, gin.H{"id": id, "owner_id": req.OwnerID})
}

func (h *EnterpriseHandler) EscalateIncident(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid incident id")
		return
	}
	var req struct {
		Level  int    `json:"level"`
		Reason string `json:"reason"`
	}
	_ = c.ShouldBindJSON(&req)
	var incident model.Incident
	if err := h.db.First(&incident, id).Error; err != nil {
		response.NotFound(c, "incident not found")
		return
	}
	level := req.Level
	if level <= incident.EscalationLevel {
		level = incident.EscalationLevel + 1
	}
	now := time.Now()
	if err := h.db.Model(&incident).Updates(map[string]any{"escalation_level": level, "last_escalated_at": now}).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	details, _ := json.Marshal(map[string]any{"level": level, "reason": req.Reason})
	_ = h.db.Create(&model.IncidentTimeline{IncidentID: incident.ID, EventType: "escalated", ActorID: c.GetUint("user_id"), Details: string(details), CreatedAt: now}).Error
	response.Success(c, gin.H{"id": incident.ID, "escalation_level": level, "escalated_at": now})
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

func (h *EnterpriseHandler) ListEscalationPolicies(c *gin.Context) {
	var rows []model.AlertEscalationPolicy
	if err := h.db.Order("id ASC").Find(&rows).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, rows)
}

func (h *EnterpriseHandler) CreateEscalationPolicy(c *gin.Context) {
	var req struct {
		Name         string `json:"name" binding:"required"`
		Severity     string `json:"severity"`
		DelaySeconds int    `json:"delay_seconds" binding:"required,min=1"`
		Channels     []uint `json:"channels"`
		MaxLevel     int    `json:"max_level"`
		Enabled      *bool  `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid escalation policy: "+err.Error())
		return
	}
	if req.Severity != "" {
		req.Severity = normalizedSeverity(req.Severity)
	}
	if req.MaxLevel <= 0 {
		req.MaxLevel = 3
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	raw, _ := json.Marshal(req.Channels)
	policy := model.AlertEscalationPolicy{Name: req.Name, Severity: req.Severity, DelaySeconds: req.DelaySeconds, Channels: string(raw), MaxLevel: req.MaxLevel, Enabled: enabled, CreatedBy: c.GetUint("user_id")}
	if err := h.db.Create(&policy).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if req.Enabled != nil && !enabled {
		_ = h.db.Model(&policy).Update("enabled", false).Error
		policy.Enabled = false
	}
	response.Created(c, policy)
}

func (h *EnterpriseHandler) UpdateEscalationPolicy(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid policy id")
		return
	}
	var req struct {
		Name         *string `json:"name"`
		Severity     *string `json:"severity"`
		DelaySeconds *int    `json:"delay_seconds"`
		Channels     []uint  `json:"channels"`
		MaxLevel     *int    `json:"max_level"`
		Enabled      *bool   `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid escalation policy: "+err.Error())
		return
	}
	updates := map[string]any{}
	if req.Name != nil {
		updates["name"] = strings.TrimSpace(*req.Name)
	}
	if req.Severity != nil {
		updates["severity"] = normalizedSeverity(*req.Severity)
	}
	if req.DelaySeconds != nil {
		if *req.DelaySeconds < 1 {
			response.BadRequest(c, "delay_seconds must be positive")
			return
		}
		updates["delay_seconds"] = *req.DelaySeconds
	}
	if req.Channels != nil {
		raw, _ := json.Marshal(req.Channels)
		updates["channels"] = string(raw)
	}
	if req.MaxLevel != nil {
		if *req.MaxLevel < 1 {
			response.BadRequest(c, "max_level must be positive")
			return
		}
		updates["max_level"] = *req.MaxLevel
	}
	if req.Enabled != nil {
		updates["enabled"] = *req.Enabled
	}
	if len(updates) == 0 {
		response.BadRequest(c, "no fields to update")
		return
	}
	result := h.db.Model(&model.AlertEscalationPolicy{}).Where("id = ?", id).Updates(updates)
	if result.Error != nil {
		response.InternalError(c, result.Error.Error())
		return
	}
	if result.RowsAffected == 0 {
		response.NotFound(c, "escalation policy not found")
		return
	}
	var policy model.AlertEscalationPolicy
	_ = h.db.First(&policy, id).Error
	response.Success(c, policy)
}

func (h *EnterpriseHandler) DeleteEscalationPolicy(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid policy id")
		return
	}
	result := h.db.Delete(&model.AlertEscalationPolicy{}, id)
	if result.Error != nil {
		response.InternalError(c, result.Error.Error())
		return
	}
	if result.RowsAffected == 0 {
		response.NotFound(c, "escalation policy not found")
		return
	}
	response.Success(c, gin.H{"deleted": 1})
}

func (h *EnterpriseHandler) Analytics(c *gin.Context) {
	hours, _ := strconv.Atoi(c.DefaultQuery("hours", "24"))
	if hours < 1 {
		hours = 24
	}
	if hours > 720 {
		hours = 720
	}
	since := time.Now().Add(-time.Duration(hours) * time.Hour)
	db := h.db.WithContext(c.Request.Context())

	// Include external alerts and deleted rules in the global totals. Only
	// the quality breakdown requires a live rule.
	type ruleQuality struct {
		DeliveryFailed int64   `json:"delivery_failed"`
		Firing         int64   `json:"firing"`
		Name           string  `json:"name"`
		NoiseRate      float64 `json:"noise_rate"`
		Resolved       int64   `json:"resolved"`
		RuleID         uint    `json:"rule_id"`
		Suppressed     int64   `json:"suppressed"`
		Total          int64   `json:"total"`
	}
	var counts []ruleQuality
	db.Model(&model.AlertHistory{}).
		Select(`rule_id, COUNT(*) AS total,
			COUNT(*) FILTER (WHERE status = 'firing') AS firing,
			COUNT(*) FILTER (WHERE status = 'resolved') AS resolved,
			COUNT(*) FILTER (WHERE state = 'suppressed') AS suppressed`).
		Where("triggered_at >= ?", since).Group("rule_id").Scan(&counts)

	var total, firing, resolved, suppressed int64
	byRule := make(map[uint]*ruleQuality, len(counts))
	for i := range counts {
		row := &counts[i]
		total += row.Total
		firing += row.Firing
		resolved += row.Resolved
		suppressed += row.Suppressed
		byRule[row.RuleID] = row
	}
	noiseRate := float64(0)
	if total > 0 {
		noiseRate = float64(suppressed) / float64(total)
	}

	// Delivery attempts have their own time window. Joining them into the
	// history aggregation would also count an alert once per delivery.
	var failures []struct {
		RuleID uint
		Failed int64
	}
	db.Model(&model.NotificationDelivery{}).
		Select("alert_history.rule_id, COUNT(*) AS failed").
		Joins("JOIN alert_history ON alert_history.id = notification_deliveries.history_id").
		Where("notification_deliveries.created_at >= ? AND notification_deliveries.status = ?", since, "failed").
		Group("alert_history.rule_id").Scan(&failures)
	for _, failure := range failures {
		if row := byRule[failure.RuleID]; row != nil {
			row.DeliveryFailed = failure.Failed
		}
	}
	var rules []struct {
		ID   uint
		Name string
	}
	db.Model(&model.AlertRule{}).Select("id", "name").Find(&rules)
	var quality []*ruleQuality
	for _, rule := range rules {
		if row := byRule[rule.ID]; row != nil {
			row.Name = rule.Name
			row.NoiseRate = float64(row.Suppressed) / float64(row.Total)
			quality = append(quality, row)
		}
	}

	var times struct{ MTTA, MTTR float64 }
	db.Model(&model.Incident{}).
		Select(`COALESCE(AVG(mtta_seconds::double precision) FILTER (WHERE mtta_seconds > 0), 0) AS mtta,
			COALESCE(AVG(mttr_seconds::double precision) FILTER (WHERE mttr_seconds > 0), 0) AS mttr`).
		Where("first_seen_at >= ?", since).Scan(&times)
	response.Success(c, gin.H{"window_hours": hours, "total_alerts": total, "firing_alerts": firing, "resolved_alerts": resolved, "suppressed_alerts": suppressed, "noise_rate": noiseRate, "mtta_seconds": times.MTTA, "mttr_seconds": times.MTTR, "rule_quality": quality})
}

func (h *EnterpriseHandler) Overview(c *gin.Context) {
	var active, critical, acknowledged, resolved, pending int64
	h.db.Model(&model.Incident{}).Where("status = ?", "open").Count(&pending)
	h.db.Model(&model.Incident{}).Where("status IN ?", []string{"open", "firing"}).Count(&active)
	h.db.Model(&model.Incident{}).Where("status IN ? AND severity IN ?", []string{"open", "firing"}, []string{"critical", "high"}).Count(&critical)
	h.db.Model(&model.Incident{}).Where("status = ?", "acknowledged").Count(&acknowledged)
	h.db.Model(&model.Incident{}).Where("status = ?", "resolved").Count(&resolved)
	var firing, resolvedAlerts int64
	h.db.Model(&model.AlertHistory{}).Where("status = ?", "firing").Count(&firing)
	h.db.Model(&model.AlertHistory{}).Where("status = ?", "resolved").Count(&resolvedAlerts)
	response.Success(c, gin.H{"active_incidents": active, "critical_incidents": critical, "acknowledged_incidents": acknowledged, "pending_incidents": pending, "resolved_incidents": resolved, "firing_alerts": firing, "resolved_alerts": resolvedAlerts})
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
	var inspections []model.InspectionReport
	_ = h.db.WithContext(ctx).Where("cluster_id = ? AND status = ?", incident.ClusterID, "completed").Order("created_at DESC").Limit(5).Find(&inspections).Error
	var timeline []model.IncidentTimeline
	_ = h.db.WithContext(ctx).Where("incident_id = ?", incident.ID).Order("created_at ASC").Limit(100).Find(&timeline).Error
	payload, _ := json.Marshal(map[string]any{"incident": incident, "alerts": histories, "timeline": timeline, "inspection_reports": inspections})
	client, err := llm.NewClient(&llm.LLMConfig{Provider: llm.LLMProvider(config.Provider), APIKey: apiKey, BaseURL: config.BaseURL, Model: config.Model, Temperature: 0.2, MaxTokens: config.MaxTokens, Timeout: config.Timeout})
	if err != nil {
		h.db.Model(&incident).Updates(map[string]any{"ai_status": "failed", "ai_error": err.Error()})
		return
	}
	resp, err := client.Chat(ctx, &llm.ChatRequest{Messages: []llm.Message{{Role: "system", Content: "你是企业级 Kubernetes 事件分析器。只能依据告警、事件时间线和巡检报告证据，输出中文 Markdown，必须包含影响范围、告警关联、根因候选（标注置信度）、证据、处置步骤、未知项，不得编造集群状态。每个结论必须引用 alert 或 inspection_report 证据。"}, {Role: "user", Content: "请分析以下 Incident，并将相关巡检结果与告警关联起来：\n" + string(payload)}}})
	if err != nil {
		h.db.Model(&incident).Updates(map[string]any{"ai_status": "failed", "ai_error": err.Error()})
		return
	}
	rootCause := extractMarkdownSection(resp.Content, "根因")
	h.db.Model(&incident).Updates(map[string]any{"ai_status": "completed", "ai_report": resp.Content, "root_cause": rootCause, "ai_tokens": resp.Usage.TotalTokens, "ai_error": ""})
}

func extractMarkdownSection(content, heading string) string {
	lines := strings.Split(strings.TrimSpace(content), "\n")
	start := -1
	for i, line := range lines {
		if strings.Contains(strings.TrimSpace(line), heading) && strings.HasPrefix(strings.TrimSpace(line), "#") {
			start = i + 1
			break
		}
	}
	if start < 0 {
		return ""
	}
	end := len(lines)
	for i := start; i < len(lines); i++ {
		if strings.HasPrefix(strings.TrimSpace(lines[i]), "## ") {
			end = i
			break
		}
	}
	return strings.TrimSpace(strings.Join(lines[start:end], "\n"))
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
	active := db.Where("status IN ?", []string{"open", "firing", "acknowledged"})
	if strings.TrimSpace(history.CorrelationKey) != "" {
		active = active.Where("correlation_key = ? OR fingerprint = ?", history.CorrelationKey, history.Fingerprint)
	} else {
		active = active.Where("fingerprint = ?", history.Fingerprint)
	}
	result := active.First(&incident)
	now := time.Now()
	if history.Status == "resolved" {
		if result.Error == nil {
			var activeAlerts int64
			_ = db.Model(&model.AlertHistory{}).Where("incident_id = ? AND status = ? AND state IN ?", incident.ID, "firing", []string{"open", "acknowledged"}).Count(&activeAlerts).Error
			history.IncidentID = &incident.ID
			_ = db.Model(history).Update("incident_id", incident.ID).Error
			_ = db.Where("incident_id = ? AND history_id = ?", incident.ID, history.ID).FirstOrCreate(&model.IncidentAlert{IncidentID: incident.ID, HistoryID: history.ID}).Error
			if activeAlerts > 0 {
				return db.Model(&incident).Updates(map[string]any{"last_seen_at": now}).Error
			}
			return db.Model(&incident).Updates(map[string]any{"status": "resolved", "resolved_at": now, "last_seen_at": now, "mttr_seconds": int64(now.Sub(incident.FirstSeenAt).Seconds())}).Error
		}
		return nil
	}
	if result.Error == gorm.ErrRecordNotFound {
		incident = model.Incident{ClusterID: history.ClusterID, Title: history.Message, Severity: history.Severity, Status: "open", Fingerprint: history.Fingerprint, CorrelationKey: history.CorrelationKey, Summary: history.Message, FirstSeenAt: now, LastSeenAt: now, AlertCount: 1}
		if err := db.Create(&incident).Error; err != nil {
			return err
		}
	} else if result.Error != nil {
		return result.Error
	} else {
		_ = db.Model(&incident).Updates(map[string]any{"last_seen_at": now, "alert_count": gorm.Expr("alert_count + ?", 1)}).Error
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
