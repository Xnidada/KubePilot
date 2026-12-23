package tenant

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/testutil"
)

func TestPostgresListTenantsIndependentCounts(t *testing.T) {
	db := testutil.Postgres(t, &model.Tenant{}, &model.TenantMember{}, &model.TenantNamespace{})
	now := time.Now()
	for _, rows := range []any{
		&[]model.Tenant{
			{ID: 1, Name: "first", CreatedAt: now.Add(-time.Hour)},
			{ID: 2, Name: "second", CreatedAt: now.Add(-time.Minute)},
			{ID: 3, Name: "empty", CreatedAt: now},
		},
		&[]model.TenantMember{{TenantID: 1, UserID: 1}, {TenantID: 1, UserID: 2}, {TenantID: 2, UserID: 1}},
		&[]model.TenantNamespace{
			{TenantID: 1, Name: "a"}, {TenantID: 1, Name: "b"}, {TenantID: 1, Name: "c"},
		},
	} {
		if err := db.Create(rows).Error; err != nil {
			t.Fatal(err)
		}
	}
	session, count := testutil.CountQueries(db)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/tenants", nil)
	NewHandler(session).ListTenants(c)
	type row struct {
		ID         uint `json:"id"`
		Members    int  `json:"member_count"`
		Namespaces int  `json:"namespace_count"`
	}
	var result struct{ Data []row }
	want := []row{{3, 0, 0}, {2, 1, 0}, {1, 2, 3}}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || !reflect.DeepEqual(result.Data, want) {
		t.Fatalf("unexpected tenants: %s", w.Body)
	}
	if count() != 3 {
		t.Fatalf("got %d queries, want 3", count())
	}
}
