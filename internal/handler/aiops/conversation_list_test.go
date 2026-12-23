package aiops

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

func TestPostgresListConversationsCountsVisibleMessages(t *testing.T) {
	db := testutil.Postgres(t, &model.Role{}, &model.User{}, &model.ChatConversation{}, &model.ChatMessage{})
	now := time.Now()
	cluster := uint(5)
	for _, rows := range []any{
		&[]model.Role{{ID: 1, Name: "viewer"}, {ID: 2, Name: "aiviewer"}, {ID: 3, Name: "admin"}},
		&[]model.User{{ID: 1, Username: "one", Email: "one@example.test"}, {ID: 2, Username: "two", RealName: "Two", Email: "two@example.test"}},
		&[]model.ChatConversation{
			{ID: 1, UserID: 1, Title: "mine", UpdatedAt: now.Add(-time.Hour), ClusterID: &cluster},
			{ID: 2, UserID: 2, Title: "other", UpdatedAt: now, IsArchived: true},
			{ID: 3, UserID: 1, Title: "empty", UpdatedAt: now.Add(-time.Minute)},
		},
		&[]model.ChatMessage{
			{ConversationID: 1, Role: "user"}, {ConversationID: 1, Role: "assistant"},
			{ConversationID: 2, Role: "system"},
		},
	} {
		if err := db.Create(rows).Error; err != nil {
			t.Fatal(err)
		}
	}

	type row struct {
		ID           uint   `json:"id"`
		ClusterID    *uint  `json:"cluster_id"`
		Title        string `json:"title"`
		Username     string `json:"username"`
		RealName     string `json:"real_name"`
		Mine         bool   `json:"mine"`
		MessageCount int    `json:"message_count"`
	}
	own := []row{
		{ID: 3, Title: "empty", Username: "one", Mine: true},
		{ID: 1, ClusterID: &cluster, Title: "mine", Username: "one", Mine: true, MessageCount: 2},
	}
	all := append([]row{{ID: 2, Title: "other", Username: "two", RealName: "Two", MessageCount: 1}}, own...)
	for _, tc := range []struct {
		role uint
		want []row
	}{
		{1, own},
		{2, all},
		{3, all},
		{999, own}, // Unknown role falls back to the owner's list.
	} {
		session, count := testutil.CountQueries(db)
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest(http.MethodGet, "/aiops/conversations", nil)
		c.Set("user_id", uint(1))
		c.Set("role_id", tc.role)
		NewHandler(nil, session, "").ListConversations(c)
		var result struct{ Data []row }
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || !reflect.DeepEqual(result.Data, tc.want) {
			t.Errorf("role %d: unexpected conversation list %s", tc.role, w.Body)
		}
		if count() != 4 {
			t.Errorf("role %d: got %d queries, want 4", tc.role, count())
		}
	}
}
