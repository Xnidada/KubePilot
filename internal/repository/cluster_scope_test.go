package repository

import (
	"fmt"
	"testing"

	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/testutil"
)

func TestClusterScopeBeforePagination(t *testing.T) {
	db := testutil.Postgres(t, &model.Cluster{})
	clusters := make([]model.Cluster, 7)
	for i := range clusters {
		clusters[i].Name = fmt.Sprintf("cluster-%d", i)
	}
	if err := db.Create(&clusters).Error; err != nil {
		t.Fatal(err)
	}
	repo := NewClusterRepository(db)
	rows, total, err := repo.ListAllowed(1, 5, []uint{clusters[0].ID})
	if err != nil || len(rows) != 1 || total != 1 || rows[0].ID != clusters[0].ID {
		t.Fatalf("authorized cluster hidden on page one, got %d / %d (%v)", len(rows), total, err)
	}
	rows, total, err = repo.ListAllowed(1, 5, []uint{})
	if err != nil || len(rows) != 0 || total != 0 {
		t.Fatal("empty scope must stay empty")
	}
	rows, total, err = repo.List(1, 5)
	if err != nil || len(rows) != 5 || total != 7 {
		t.Fatal("wrong admin total")
	}
}
