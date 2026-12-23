package backup

import (
	"github.com/kubepilot/kubepilot/internal/model"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"testing"
)

func TestVeleroStatus(t *testing.T) {
	for _, tt := range []struct {
		phase  string
		errors int64
		want   any
	}{
		{"", 0, nil}, {"InProgress", 0, nil}, {"Completed", 0, "completed"}, {"PartiallyFailed", 0, "failed"}, {"Completed", 1, "failed"}, {"FailedValidation", 2, "failed"},
	} {
		o := &unstructured.Unstructured{Object: map[string]any{"status": map[string]any{"phase": tt.phase, "errors": tt.errors, "volumeSnapshotsCompleted": int64(2)}}}
		got := statusOf(o, true)
		if got["status"] != tt.want || got["volume_snapshots"] != int64(2) {
			t.Fatalf("%+v => %+v", tt, got)
		}
		if _, ok := statusOf(o, false)["volume_snapshots"]; ok {
			t.Fatal("restore has no snapshots field")
		}
	}
}
func TestVeleroScopeNeverExpandsInvalidInput(t *testing.T) {
	record := &model.BackupRecord{Namespaces: `["shop"]`, Resources: `["deployments"]`}
	spec, err := backupSpec(record, "24h", "default")
	if err != nil || spec["includedNamespaces"].([]any)[0] != "shop" || spec["includedResources"].([]any)[0] != "deployments" {
		t.Fatalf("%+v %v", spec, err)
	}
	record.Namespaces = "broken"
	if _, err = backupSpec(record, "24h", "default"); err == nil {
		t.Fatal("invalid namespace list must not trigger full backup")
	}
}
