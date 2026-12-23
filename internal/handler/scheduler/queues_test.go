package scheduler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/testutil"
)

func TestPostgresListQueuesByStatus(t *testing.T) {
	db := testutil.Postgres(t, &model.TaskQueue{}, &model.Task{})
	if err := db.Create(&[]model.TaskQueue{
		{ID: 1, Name: "standard"}, {ID: 2, Name: "high", Priority: 2}, {ID: 3, Name: "idle", Priority: 1},
	}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&[]model.Task{
		{TaskID: "a", QueueID: 1, Status: "running"}, {TaskID: "b", QueueID: 1, Status: "pending"},
		{TaskID: "c", QueueID: 1, Status: "queued"}, {TaskID: "d", QueueID: 2, Status: "succeeded"},
		{TaskID: "e", QueueID: 2, Status: "queued"}, {TaskID: "f", QueueID: 2, Status: "failed"},
	}).Error; err != nil {
		t.Fatal(err)
	}
	session, count := testutil.CountQueries(db)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/scheduler/queues", nil)
	NewHandler(session).ListQueues(c)
	type row struct {
		ID      uint `json:"id"`
		Running int  `json:"running_tasks"`
		Pending int  `json:"pending_tasks"`
	}
	var result struct{ Data []row }
	want := []row{{2, 0, 1}, {3, 0, 0}, {1, 1, 2}}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || !reflect.DeepEqual(result.Data, want) {
		t.Fatalf("unexpected queues: %s", w.Body)
	}
	if count() != 2 {
		t.Fatalf("got %d queries, want 2", count())
	}
}
