package alert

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

func TestPostgresIncidentCorrelationLabels(t *testing.T) {
	db := testutil.Postgres(t, &model.Incident{}, &model.IncidentAlert{}, &model.AlertHistory{})
	for _, rows := range []any{
		&[]model.Incident{
			{ID: 1, ClusterID: 1, CorrelationKey: "group"},
			{ID: 2, ClusterID: 1, CorrelationKey: "group"},
			{ID: 3, ClusterID: 2, CorrelationKey: "group"},
		},
		&[]model.AlertHistory{
			{ID: 1, Labels: `{"service":"api","region":"ignored","team":"qa"}`},
			{ID: 2, Labels: `{"service":"api","namespace":"test","team":""}`},
			{ID: 3, Labels: "invalid"},
			{ID: 4, Labels: `{"service":"unrelated"}`},
		},
		&[]model.IncidentAlert{
			{IncidentID: 1, HistoryID: 1}, {IncidentID: 1, HistoryID: 2}, {IncidentID: 1, HistoryID: 3},
			{IncidentID: 1, HistoryID: 99}, {IncidentID: 2, HistoryID: 4},
		},
	} {
		if err := db.Create(rows).Error; err != nil {
			t.Fatal(err)
		}
	}
	session, count := testutil.CountQueries(db)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/incidents/1/correlation", nil)
	c.Params = gin.Params{{Key: "id", Value: "1"}}
	NewEnterpriseHandler(session, "", "").AnalyzeIncidentCorrelation(c)
	var result struct {
		Data struct {
			Related    []model.Incident `json:"correlated_incidents"`
			Shared     map[string]int   `json:"shared_dimensions"`
			Candidates []string         `json:"root_cause_candidates"`
		}
	}
	want := map[string]int{"service=api": 2, "team=qa": 1, "namespace=test": 1}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil || !reflect.DeepEqual(result.Data.Shared, want) ||
		len(result.Data.Related) != 1 || result.Data.Related[0].ID != 2 || len(result.Data.Candidates) != len(want) {
		t.Fatalf("unexpected correlation: %s", w.Body)
	}
	for _, key := range result.Data.Candidates {
		if want[key] == 0 {
			t.Fatalf("unexpected candidate %q", key)
		}
		delete(want, key)
	}
	if count() != 3 {
		t.Fatalf("got %d queries, want 3", count())
	}
}
