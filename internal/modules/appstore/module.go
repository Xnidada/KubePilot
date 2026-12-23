package appstore

import (
	"context"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/handler/appcenter"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/module"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"gorm.io/gorm"
)

// Module publishes the bundled application catalog.
type Module struct {
	module.Base
	db *gorm.DB
}

func New() *Module { return &Module{} }

func (m *Module) Meta() module.Metadata {
	return module.Metadata{
		Name:          "appstore",
		Version:       "1.0.0",
		Description:   "应用商店与内置安装模板",
		MultiInstance: module.MultiInstanceAll,
	}
}

func (m *Module) Migrations() []any {
	return []any{
		&model.AppTemplate{},
		&model.AppDeployment{},
		&model.ChartRepository{},
	}
}

func (m *Module) Permissions() []module.PermissionDef {
	return []module.PermissionDef{
		{Resource: "appstore", Actions: []string{"view", "create", "edit", "delete"}},
	}
}

func (m *Module) Menus() []module.MenuItem {
	return []module.MenuItem{
		{Key: "/appstore", Label: "应用商店", Order: 70, Resource: "appstore", Action: "view"},
	}
}

func (m *Module) RegisterPolicies(reg *authz.Registry) {
	reg.MustRegister("GET", "/api/v1/appstore/templates", authz.Policy{Resource: "appstore", Action: "view", Scope: authz.ScopePlatform})
}

func (m *Module) Start(ctx context.Context, host *module.Host) error {
	if host != nil {
		m.db = host.DB
	}
	return nil
}

func (m *Module) StatusDetails(ctx context.Context) map[string]any {
	return map[string]interface{}{"api_ready": true, "templates": len(appcenter.Catalog), "enabled_templates": len(appcenter.Catalog)}
}

func (m *Module) RegisterRoutes(ctx *module.Context, protected *gin.RouterGroup) {
	if m.db == nil && ctx != nil && ctx.Host != nil {
		m.db = ctx.Host.DB
	}
	protected.GET("/appstore/templates", func(c *gin.Context) { response.Success(c, appcenter.Catalog) })
}
