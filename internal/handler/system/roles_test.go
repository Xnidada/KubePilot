package system

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/testutil"
	"gorm.io/gorm"
)

func TestPostgresListRolesExcludesDeletedUsers(t *testing.T) {
	db := testutil.Postgres(t, &model.Role{}, &model.User{})
	deleted := gorm.DeletedAt{Time: time.Now(), Valid: true}
	if err := db.Create(&[]model.Role{
		{ID: 1, Name: "reader", Permissions: `[{"resource":"pods","actions":["view"]}]`},
		{ID: 2, Name: "empty"}, {ID: 3, Name: "removed", DeletedAt: deleted},
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&[]model.User{
		{Username: "one", Email: "one@example.test", RoleID: 1},
		{Username: "two", Email: "two@example.test", RoleID: 1},
		{Username: "removed", Email: "removed@example.test", RoleID: 1, DeletedAt: deleted},
		{Username: "other", Email: "other@example.test", RoleID: 3},
	}).Error; err != nil {
		t.Fatal(err)
	}
	session, count := testutil.CountQueries(db)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/roles", nil)
	NewHandler(session).ListRoles(c)
	var result struct {
		Data []struct {
			ID          uint                 `json:"id"`
			Permissions model.PermissionList `json:"permissions"`
			Users       int                  `json:"user_count"`
		}
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Data) != 2 {
		t.Fatalf("unexpected roles: %s", w.Body)
	}
	want := map[uint]int{1: 2, 2: 0}
	for _, role := range result.Data {
		if users, ok := want[role.ID]; !ok || users != role.Users || role.Permissions.HasPermission("pods", "view") != (role.ID == 1) {
			t.Fatalf("unexpected role: %+v", role)
		}
		delete(want, role.ID)
	}
	if count() != 2 {
		t.Fatalf("got %d queries, want 2", count())
	}
}
