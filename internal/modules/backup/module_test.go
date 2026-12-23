package backup

import (
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/module"
)

func TestBackupListsRequireScopedView(t *testing.T) {
	reg := authz.NewRegistry()
	New().RegisterPolicies(reg)
	for _, path := range []string{"/api/v1/backups", "/api/v1/backups/schedules", "/api/v1/backups/restores"} {
		policy, ok := reg.Lookup("GET", path)
		if !ok || policy.Resource != "backups" || policy.Action != "view" || policy.Scope != authz.ScopeHandler {
			t.Fatalf("unexpected scope for %s: %+v", path, policy)
		}
	}
}

func TestBackupDeletionRoutesRegistered(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	New().RegisterRoutes(&module.Context{Host: &module.Host{}}, router.Group("/api/v1"))

	want := map[string]bool{
		"DELETE /api/v1/backups/:id":        false,
		"POST /api/v1/backups/batch-delete": false,
	}
	for _, route := range router.Routes() {
		key := route.Method + " " + route.Path
		if _, ok := want[key]; ok {
			want[key] = true
		}
	}
	for key, registered := range want {
		if !registered {
			t.Errorf("missing route %s", key)
		}
	}
}
