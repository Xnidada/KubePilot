package inspection

import (
	"fmt"
	"testing"
	"time"

	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/testutil"
)

func TestPostgresInspectionBaseline(t *testing.T) {
	db := testutil.Postgres(t, &model.InspectionReport{}, &model.InspectionResult{})
	now := time.Now().Truncate(time.Second)
	first, last := now.Add(-time.Hour), now.Add(-time.Minute)
	for _, rows := range []any{
		&[]model.InspectionReport{
			{ID: 1, ClusterID: 1, RuleID: 2}, {ID: 2, ClusterID: 1, RuleID: 2},
			{ID: 3, ClusterID: 9, RuleID: 2}, {ID: 4, ClusterID: 1, RuleID: 9},
		},
		&[]model.InspectionResult{
			{ID: 1, ReportID: 1, Fingerprint: "a", CreatedAt: first, Occurrence: 2},
			{ID: 2, ReportID: 2, Fingerprint: "a", CreatedAt: last, FirstSeenAt: &first, LastSeenAt: &last, Occurrence: 3},
			{ID: 3, ReportID: 2, Fingerprint: "a", CreatedAt: last, Occurrence: 90},
			{ID: 4, ReportID: 3, Fingerprint: "a", CreatedAt: now, Occurrence: 91},
			{ID: 5, ReportID: 4, Fingerprint: "a", CreatedAt: now, Occurrence: 92},
			{ID: 6, ReportID: 1, Fingerprint: "b", LastSeenAt: &last, Occurrence: 1},
			{ID: 7, ReportID: 1, Fingerprint: "c", Occurrence: 4},
		},
	} {
		if err := db.Create(rows).Error; err != nil {
			t.Fatal(err)
		}
	}
	session, count := testutil.CountQueries(db)
	h := NewInspectionHandler(session)
	h.applyBaseline(nil, 1, 2)
	if count() != 0 {
		t.Fatal("empty findings queried the database")
	}
	results := []model.InspectionResult{
		{Fingerprint: "a"}, {Fingerprint: "b"}, {Fingerprint: "c"},
		{Fingerprint: "new", Occurrence: 1}, {Fingerprint: "a"},
	}
	before := time.Now()
	h.applyBaseline(results, 1, 2)
	if count() != 1 {
		t.Fatalf("got %d baseline queries, want 1", count())
	}
	for _, i := range []int{0, 4} {
		if results[i].Occurrence != 4 || results[i].FirstSeenAt == nil || !results[i].FirstSeenAt.Equal(first) {
			t.Errorf("wrong previous finding for %d: %+v", i, results[i])
		}
	}
	if results[1].Occurrence != 2 || results[1].FirstSeenAt == nil || !results[1].FirstSeenAt.Equal(last) {
		t.Errorf("last seen fallback: %+v", results[1])
	}
	if results[2].Occurrence != 5 || results[2].FirstSeenAt != nil {
		t.Errorf("nullable timestamps changed: %+v", results[2])
	}
	if results[3].Occurrence != 1 || results[3].FirstSeenAt == nil || results[3].FirstSeenAt.Before(before) {
		t.Errorf("new finding incorrectly matched: %+v", results[3])
	}
}

func BenchmarkPostgresInspectionBaseline(b *testing.B) {
	db := testutil.Postgres(b, &model.InspectionReport{}, &model.InspectionResult{})
	if err := db.Create(&model.InspectionReport{ID: 1, ClusterID: 1, RuleID: 2}).Error; err != nil {
		b.Fatal(err)
	}
	results := make([]model.InspectionResult, 1000)
	for i := range results {
		results[i] = model.InspectionResult{ReportID: 1, Fingerprint: fmt.Sprintf("resource-%d", i), Occurrence: 2}
	}
	if err := db.CreateInBatches(&results, 200).Error; err != nil {
		b.Fatal(err)
	}
	session, count := testutil.CountQueries(db)
	h := NewInspectionHandler(session)
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		h.applyBaseline(results, 1, 2)
	}
	b.StopTimer()
	if results[len(results)-1].Occurrence != 3 {
		b.Fatal("missing previous finding")
	}
	b.ReportMetric(float64(count())/float64(b.N), "queries/op")
}
