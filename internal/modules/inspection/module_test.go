package inspection

import (
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/module"
)

func TestInspectionReportDeletionRoutesRegistered(t *testing.T) {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	New().RegisterRoutes(&module.Context{Host: &module.Host{}}, router.Group("/api/v1"))

	want := map[string]bool{
		"PUT /api/v1/inspection/rules/:id/status":       false,
		"DELETE /api/v1/inspection/reports/:id":        false,
		"POST /api/v1/inspection/reports/batch-delete": false,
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
