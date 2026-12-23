package backup

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/kubepilot/kubepilot/internal/model"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
)

func stringsToAny(s []string) []any {
	out := make([]any, len(s))
	for i, v := range s {
		out[i] = v
	}
	return out
}

func validNamespaces(namespaces []string, project *string) bool {
	if project != nil && (len(namespaces) != 1 || namespaces[0] != *project) {
		return false
	}
	for _, ns := range namespaces {
		if len(validation.IsDNS1123Label(ns)) != 0 {
			return false
		}
	}
	return true
}

func backupSpec(record *model.BackupRecord, ttl, location string) (map[string]any, error) {
	if duration, err := time.ParseDuration(ttl); err != nil || duration <= 0 {
		return nil, fmt.Errorf("请设置有效的备份保留时间")
	}
	spec := map[string]any{"ttl": ttl}
	if location != "" {
		if len(validation.IsDNS1123Subdomain(location)) != 0 {
			return nil, fmt.Errorf("请核对 Velero 存储位置名称")
		}
		spec["storageLocation"] = location
	}
	for k, v := range map[string]string{"includedNamespaces": record.Namespaces, "includedResources": record.Resources} {
		if v == "" {
			continue
		}
		var a []string
		if err := json.Unmarshal([]byte(v), &a); err != nil {
			return nil, fmt.Errorf("备份范围无法解析，请先核对并修正")
		}
		if k == "includedNamespaces" && !validNamespaces(a, nil) {
			return nil, fmt.Errorf("命名空间格式无效，请核对备份范围")
		}
		for _, value := range a {
			if value == "" || strings.TrimSpace(value) != value {
				return nil, fmt.Errorf("备份范围中包含无效项")
			}
		}
		if len(a) > 0 {
			spec[k] = stringsToAny(a)
		}
	}
	return spec, nil
}

func (h *Handler) executeBackup(parent context.Context, record *model.BackupRecord, ttl, location string) error {
	ctx, cancel := context.WithTimeout(parent, 20*time.Second)
	defer cancel()
	spec, err := backupSpec(record, ttl, location)
	if err == nil {
		record.VeleroUID, err = submit(ctx, record.ClusterID, "Backup", record.BackupName, spec)
	}
	record.Status, record.Phase = "in_progress", "Submitted"
	if err != nil {
		now := time.Now()
		record.Status, record.Phase, record.Errors, record.CompletedAt = "failed", "SubmitFailed", 1, &now
	}
	return h.db.Save(record).Error
}

func statusOf(item *unstructured.Unstructured, backup bool) map[string]any {
	if item == nil {
		return nil
	}
	phase, _, _ := unstructured.NestedString(item.Object, "status", "phase")
	count := func(key string) int64 { v, _, _ := unstructured.NestedInt64(item.Object, "status", key); return v }
	if phase == "" {
		phase = "Submitted"
	}
	fields := map[string]any{"phase": phase, "errors": count("errors"), "warnings": count("warnings")}
	if backup {
		fields["volume_snapshots"] = count("volumeSnapshotsCompleted")
	}
	switch phase {
	case "Completed", "Failed", "FailedValidation", "PartiallyFailed":
		fields["completed_at"] = time.Now()
		fields["status"] = "failed"
		if phase == "Completed" && count("errors") == 0 {
			fields["status"] = "completed"
		}
	}
	return fields
}

// Resume observation across process restarts. Never submit another external
// write merely because the platform was restarted or lost the HTTP response.
func (h *Handler) StartReconciler(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				h.reconcile(ctx)
			}
		}
	}()
}

func (h *Handler) reconcile(ctx context.Context) {
	type task struct {
		ID, ClusterID   uint
		Name, VeleroUID string
		StartedAt       time.Time
	}
	for _, pair := range []struct {
		model any
		gvr   schema.GroupVersionResource
		name  string
	}{
		{&model.BackupRecord{}, veleroBackupGVR, "backup_name"}, {&model.RestoreRecord{}, veleroRestoreGVR, "restore_name"},
	} {
		var items []task
		db := h.db.WithContext(ctx)
		if err := db.Model(pair.model).Select("id, cluster_id, "+pair.name+" AS name, velero_uid, started_at").Where("status = ? AND velero_uid <> ?", "in_progress", "").Find(&items).Error; err != nil {
			continue
		}
		for _, t := range items {
			if ctx.Err() != nil {
				return
			}
			sub, cancel := context.WithTimeout(ctx, 10*time.Second)
			item, err := objectStatus(sub, t.ClusterID, pair.gvr, t.Name, t.VeleroUID)
			cancel()
			fields := statusOf(item, pair.gvr == veleroBackupGVR)
			if err != nil {
				fields = map[string]any{"phase": "CheckFailed"}
				if time.Since(t.StartedAt) > 24*time.Hour {
					fields["status"] = "failed"
					fields["completed_at"] = time.Now()
				}
			}
			db.Model(pair.model).Where("id=? AND status = ? AND velero_uid=?", t.ID, "in_progress", t.VeleroUID).Updates(fields)
		}
	}
}
