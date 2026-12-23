package alert

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/testutil"
	"gorm.io/gorm"
)

func analyticsDB(t testing.TB) *gorm.DB {
	t.Helper()
	return testutil.Postgres(t, &model.AlertRule{}, &model.AlertHistory{}, &model.NotificationDelivery{}, &model.Incident{})
}

func analyticsRouter(db *gorm.DB) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	router.GET("/alerts/analytics", NewEnterpriseHandler(db, "", "").Analytics)
	return router
}

func requestAnalytics(router *gin.Engine, query string) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/alerts/analytics"+query, nil))
	return recorder
}

func TestPostgresAnalyticsWindows(t *testing.T) {
	db := analyticsDB(t)
	router := analyticsRouter(db)
	check := func(query, want string) {
		t.Helper()
		got := requestAnalytics(router, query)
		var result struct {
			Data any `json:"data"`
		}
		var expected any
		if err := json.Unmarshal([]byte(want), &expected); err != nil {
			t.Fatal(err)
		}
		if got.Code != http.StatusOK || json.Unmarshal(got.Body.Bytes(), &result) != nil || !reflect.DeepEqual(result.Data, expected) {
			t.Fatalf("query %q: got %d %s, want %s", query, got.Code, got.Body, want)
		}
	}
	check("?hours=900", `{
		"window_hours":720, "total_alerts":0, "firing_alerts":0, "resolved_alerts":0, "suppressed_alerts":0,
		"noise_rate":0, "mtta_seconds":0, "mttr_seconds":0, "rule_quality":null
	}`)

	now := time.Now()
	recent, old := now.Add(-time.Hour), now.Add(-48*time.Hour)
	for _, rows := range []any{
		&[]model.AlertRule{
			{ID: 1, Name: "CPU"},
			{ID: 2, Name: "idle"},
			{ID: 3, Name: "deleted", DeletedAt: gorm.DeletedAt{Time: recent, Valid: true}},
		},
		&[]model.AlertHistory{
			{ID: 1, RuleID: 1, TriggeredAt: recent, Status: "firing", State: "suppressed"},
			{ID: 2, RuleID: 1, TriggeredAt: recent, Status: "resolved"},
			{ID: 3, RuleID: 1, TriggeredAt: old, Status: "resolved"},
			{ID: 4, RuleID: 2, TriggeredAt: old, Status: "firing"},
			{ID: 5, RuleID: 3, TriggeredAt: recent, Status: "resolved", State: "suppressed"},
			{ID: 6, RuleID: 0, TriggeredAt: recent, Status: "firing"},
		},
		&[]model.NotificationDelivery{
			{HistoryID: 1, Status: "failed", CreatedAt: recent},
			{HistoryID: 1, Status: "failed", CreatedAt: recent},
			{HistoryID: 2, Status: "sent", CreatedAt: recent},
			{HistoryID: 2, Status: "failed", CreatedAt: old},
			{HistoryID: 3, Status: "failed", CreatedAt: recent},
			{HistoryID: 4, Status: "failed", CreatedAt: recent},
		},
		&[]model.Incident{
			{FirstSeenAt: recent, MTTASeconds: 10, MTTRSeconds: 0},
			{FirstSeenAt: recent, MTTASeconds: 21, MTTRSeconds: 40},
			{FirstSeenAt: recent, MTTASeconds: -1, MTTRSeconds: 42},
			{FirstSeenAt: old, MTTASeconds: 400, MTTRSeconds: 500},
		},
	} {
		if err := db.Create(rows).Error; err != nil {
			t.Fatal(err)
		}
	}
	check("?hours=0", `{
		"window_hours":24, "total_alerts":4, "firing_alerts":2, "resolved_alerts":2, "suppressed_alerts":2,
		"noise_rate":0.5, "mtta_seconds":15.5, "mttr_seconds":41,
		"rule_quality":[{"rule_id":1, "name":"CPU", "total":2, "firing":1, "resolved":1, "suppressed":1,
			"delivery_failed":3, "noise_rate":0.5}]
	}`)
}

// A fifth of rules are idle. Each active rule has four recent alerts and one
// older alert. Some deliveries fail, and incidents have varying durations.
func seedAnalytics(t testing.TB, db *gorm.DB, n int) {
	t.Helper()
	now := time.Now()
	var rules []model.AlertRule
	var histories []model.AlertHistory
	var deliveries []model.NotificationDelivery
	var incidents []model.Incident
	for i := 1; i <= n; i++ {
		rules = append(rules, model.AlertRule{ID: uint(i), Name: fmt.Sprintf("rule-%d", i), ClusterID: uint(i%10 + 1), Metric: "cpu", Condition: ">", Threshold: 90})
		for j := 0; j < 5; j++ {
			at := now.Add(-time.Duration(j+1) * time.Hour)
			if i%5 == 0 || j == 4 {
				at = now.Add(-48 * time.Hour)
			}
			id := uint(len(histories) + 1)
			status, state, delivery := "firing", "open", "sent"
			if j%2 == 1 {
				status, state = "resolved", "closed"
			}
			if j == 2 {
				state = "suppressed"
			}
			if id%7 == 0 {
				delivery = "failed"
			}
			histories = append(histories, model.AlertHistory{ID: id, RuleID: uint(i), TriggeredAt: at, Status: status, State: state})
			deliveries = append(deliveries, model.NotificationDelivery{HistoryID: id, Status: delivery, CreatedAt: at})
		}
		incidents = append(incidents, model.Incident{FirstSeenAt: now, MTTASeconds: int64(i % 90), MTTRSeconds: int64(i % 300)})
	}
	for _, rows := range []any{&rules, &histories, &deliveries, &incidents} {
		if err := db.CreateInBatches(rows, 250).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, table := range []string{"alert_rules", "alert_history", "notification_deliveries", "incidents"} {
		if err := db.Exec("ANALYZE " + table).Error; err != nil {
			t.Fatal(err)
		}
	}
}

func checkAnalyticsFixture(t testing.TB, got *httptest.ResponseRecorder, n int) {
	t.Helper()
	var result struct {
		Data struct {
			Total   int               `json:"total_alerts"`
			Quality []json.RawMessage `json:"rule_quality"`
		} `json:"data"`
	}
	active := n - n/5
	if got.Code != http.StatusOK || json.Unmarshal(got.Body.Bytes(), &result) != nil || result.Data.Total != active*4 || len(result.Data.Quality) != active {
		t.Fatalf("unexpected %d response: total=%d rules=%d, want %d alerts for %d rules", got.Code, result.Data.Total, len(result.Data.Quality), active*4, active)
	}
}

func TestPostgresAnalyticsQueryCount(t *testing.T) {
	for _, n := range []int{1, 300} {
		t.Run(fmt.Sprintf("rules-%d", n), func(t *testing.T) {
			db := analyticsDB(t)
			seedAnalytics(t, db, n)
			session, count := testutil.CountQueries(db)
			checkAnalyticsFixture(t, requestAnalytics(analyticsRouter(session), ""), n)
			if got := count(); got != 4 {
				t.Fatalf("executed %d SQL statements for %d rules, want 4", got, n)
			}
		})
	}
}

// Exercise the full HTTP handler, including PostgreSQL queries and JSON encoding.
// Only the isolated fixture setup and the initial correctness check are untimed.
func BenchmarkPostgresAnalytics(b *testing.B) {
	for _, n := range []int{300, 1000} {
		b.Run(fmt.Sprintf("rules-%d", n), func(b *testing.B) {
			db := analyticsDB(b)
			seedAnalytics(b, db, n)
			session, count := testutil.CountQueries(db)
			router := analyticsRouter(session)
			checkAnalyticsFixture(b, requestAnalytics(router, ""), n)
			warmup := count()
			b.ReportAllocs()
			for b.Loop() {
				if got := requestAnalytics(router, ""); got.Code != http.StatusOK {
					b.Fatalf("unexpected HTTP %d", got.Code)
				}
			}
			b.ReportMetric(float64(count()-warmup)/float64(b.N), "queries/op")
		})
	}
}
