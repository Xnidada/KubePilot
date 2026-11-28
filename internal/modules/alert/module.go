package alert

import (
	"context"
	"fmt"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	alertHandler "github.com/kubepilot/kubepilot/internal/handler/alert"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/module"
	alertService "github.com/kubepilot/kubepilot/internal/service/alert"
)

type Module struct {
	module.Base
	evaluator *alertService.Evaluator
}

func New() *Module { return &Module{} }

func (m *Module) Meta() module.Metadata {
	return module.Metadata{Name: "alert", Version: "2.1.0", Description: "Enterprise metrics, incidents and alert operations", MultiInstance: module.MultiInstanceLeaderOnly}
}

func (m *Module) Migrations() []any {
	return []any{&model.AlertState{}, &model.NotificationDelivery{}, &model.MetricDefinition{}, &model.Incident{}, &model.IncidentAlert{}, &model.IncidentTimeline{}, &model.AlertSilence{}, &model.AlertMaintenanceWindow{}, &model.AlertActionRequest{}, &model.AlertEscalationPolicy{}}
}

func (m *Module) Permissions() []module.PermissionDef {
	return []module.PermissionDef{{Resource: "alerts", Actions: []string{"view", "create", "edit", "delete", "acknowledge", "silence", "ai_report", "execute"}}}
}

func (m *Module) Menus() []module.MenuItem { return nil }

func (m *Module) RegisterPolicies(reg *authz.Registry) {
	for _, route := range []struct{ method, path, action string }{
		{"GET", "/api/v1/alerts/metrics", "view"},
		{"GET", "/api/v1/alerts/metrics/:key", "view"},
		{"GET", "/api/v1/alerts/metrics/query", "view"},
		{"GET", "/api/v1/alerts/incidents", "view"},
		{"GET", "/api/v1/alerts/incidents/:id", "view"},
		{"GET", "/api/v1/alerts/incidents/:id/similar", "view"},
		{"GET", "/api/v1/alerts/incidents/:id/correlation", "view"},
		{"GET", "/api/v1/alerts/incidents/:id/timeline", "view"},
		{"POST", "/api/v1/alerts/incidents/:id/assign", "edit"},
		{"POST", "/api/v1/alerts/incidents/:id/escalate", "execute"},
		{"GET", "/api/v1/alerts/incidents/:id/actions", "view"},
		{"POST", "/api/v1/alerts/incidents/:id/actions", "execute"},
		{"POST", "/api/v1/alerts/actions/:actionId/approve", "execute"},
		{"POST", "/api/v1/alerts/incidents/:id/ack", "acknowledge"},
		{"POST", "/api/v1/alerts/silences", "silence"},
		{"GET", "/api/v1/alerts/silences", "view"},
		{"DELETE", "/api/v1/alerts/silences/:id", "silence"},
		{"POST", "/api/v1/alerts/maintenance-windows", "silence"},
		{"GET", "/api/v1/alerts/maintenance-windows", "view"},
		{"DELETE", "/api/v1/alerts/maintenance-windows/:id", "silence"},
		{"GET", "/api/v1/alerts/escalation-policies", "view"},
		{"POST", "/api/v1/alerts/escalation-policies", "edit"},
		{"PUT", "/api/v1/alerts/escalation-policies/:id", "edit"},
		{"DELETE", "/api/v1/alerts/escalation-policies/:id", "edit"},
		{"GET", "/api/v1/alerts/analytics", "view"},
		{"GET", "/api/v1/alerts/overview", "view"},
		{"POST", "/api/v1/alerts/incidents/:id/ai-report", "ai_report"},
	} {
		reg.MustRegister(route.method, route.path, authz.Policy{Resource: "alerts", Action: route.action, Scope: authz.ScopePlatform})
	}
}

func (m *Module) RegisterRoutes(ctx *module.Context, protected *gin.RouterGroup) {
	if ctx == nil || ctx.Host == nil {
		return
	}
	prometheusURL := ""
	if ctx.Host.Config != nil {
		prometheusURL = ctx.Host.Config.Metrics.PrometheusURL
	}
	h := alertHandler.NewEnterpriseHandler(ctx.Host.DB, ctx.Host.EncryptKey, prometheusURL)
	group := protected.Group("/alerts")
	group.GET("/metrics", h.ListMetrics)
	group.GET("/metrics/query", h.QueryMetric)
	group.GET("/metrics/:key", h.GetMetric)
	group.GET("/incidents", h.ListIncidents)
	group.GET("/incidents/:id/similar", h.ListSimilarIncidents)
	group.GET("/incidents/:id/correlation", h.AnalyzeIncidentCorrelation)
	group.GET("/incidents/:id/timeline", h.ListIncidentTimeline)
	group.POST("/incidents/:id/assign", h.AssignIncident)
	group.POST("/incidents/:id/escalate", h.EscalateIncident)
	group.GET("/incidents/:id/actions", h.ListActions)
	group.POST("/incidents/:id/actions", h.CreateAction)
	group.POST("/actions/:actionId/approve", h.ApproveAction)
	group.POST("/incidents/:id/ack", h.AcknowledgeIncident)
	group.POST("/incidents/:id/ai-report", h.GenerateIncidentAIReport)
	group.GET("/incidents/:id", h.GetIncident)
	group.POST("/silences", h.CreateSilence)
	group.GET("/silences", h.ListSilences)
	group.DELETE("/silences/:id", h.DeleteSilence)
	group.POST("/maintenance-windows", h.CreateMaintenanceWindow)
	group.GET("/maintenance-windows", h.ListMaintenanceWindows)
	group.DELETE("/maintenance-windows/:id", h.DeleteMaintenanceWindow)
	group.GET("/escalation-policies", h.ListEscalationPolicies)
	group.POST("/escalation-policies", h.CreateEscalationPolicy)
	group.PUT("/escalation-policies/:id", h.UpdateEscalationPolicy)
	group.DELETE("/escalation-policies/:id", h.DeleteEscalationPolicy)
	group.GET("/analytics", h.Analytics)
	group.GET("/overview", h.Overview)
}

func (m *Module) Start(ctx context.Context, host *module.Host) error {
	if err := alertService.EnsureMetricCatalog(host.DB); err != nil {
		return err
	}
	interval := 60 * time.Second
	if host.Config != nil && host.Config.Modules != nil {
		// Alert evaluation remains intentionally conservative until a dedicated
		// metrics backend is configured; the persisted interval is still shared.
		if _, ok := host.Config.Modules["alert"]; ok {
			interval = 30 * time.Second
		}
	}
	prometheusURL := ""
	if host.Config != nil {
		prometheusURL = host.Config.Metrics.PrometheusURL
	}
	m.evaluator = alertService.NewEvaluator(host.DB, interval, prometheusURL)
	if host.Config != nil {
		m.evaluator.SetStormPolicy(host.Config.AlertStorm.Enabled, host.Config.AlertStorm.Window, host.Config.AlertStorm.Threshold, host.Config.AlertStorm.SuppressNotifications)
	}
	m.evaluator.Start()
	return nil
}

func (m *Module) Stop(ctx context.Context) error {
	if m.evaluator != nil {
		m.evaluator.Stop()
		m.evaluator = nil
	}
	return nil
}

func (m *Module) Health(ctx context.Context) error {
	if m.evaluator == nil {
		return fmt.Errorf("alert evaluator not started")
	}
	return nil
}
