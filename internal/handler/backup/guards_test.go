package backup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/service/access"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic/fake"
	ktesting "k8s.io/client-go/testing"
)

func TestBackupScopeAndGrants(t *testing.T) {
	target := "shop"
	for _, list := range [][]string{nil, {}, {""}, {"*"}, {" shop"}, {"elsewhere"}, {"shop", "elsewhere"}} {
		if validNamespaces(list, &target) {
			t.Fatalf("project backup accepted %q", list)
		}
	}
	if !validNamespaces([]string{"shop"}, &target) || !validNamespaces(nil, nil) {
		t.Fatal("valid project or manual all-namespace backup rejected")
	}
	for _, value := range []string{`[""]`, `["shop", " "]`, `["*"]`, `["shop",null]`, `not-json`} {
		if _, err := backupSpec(&model.BackupRecord{Namespaces: value}, "24h", ""); err == nil {
			t.Fatalf("invalid scope accepted: %s", value)
		}
	}
	grants := access.NewEffectiveAccess([]access.Grant{
		{ClusterID: 1, Namespace: "shop", PermissionLevel: access.PermissionAdmin},
		{ClusterID: 2, Namespace: "*", PermissionLevel: access.PermissionRead},
		{ClusterID: 3, Namespace: "*", PermissionLevel: access.PermissionWrite},
	})
	if ids := backupClusterIDs(grants); !reflect.DeepEqual(ids, []uint{2, 3}) {
		t.Fatalf("unexpected authorized clusters %v", ids)
	}
}

func TestSubmittedBackupIdentityAndCoverage(t *testing.T) {
	ctx := context.Background()
	obj := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "velero.io/v1", "kind": "Backup",
		"metadata": map[string]any{"name": "shop", "namespace": veleroNamespace, "uid": "original-uid"},
		"spec":     map[string]any{"storageLocation": "archive", "hooks": "private-data"},
		"status":   map[string]any{"phase": "Completed", "volumeSnapshotsCompleted": int64(0), "csiVolumeSnapshotsAttempted": int64(2)},
	}}
	client := fake.NewSimpleDynamicClient(runtime.NewScheme(), obj)
	if uid, err := submitTo(ctx, client, "Backup", "shop", map[string]any{}); err == nil || uid != "" {
		t.Fatal("conflicting backup must not be adopted")
	}
	if uid, err := submitTo(ctx, client, "Backup", "missing-uid", map[string]any{}); err == nil || uid != "" {
		t.Fatal("unidentified backup must not count as submitted")
	}
	client.PrependReactor("create", "backups", func(action ktesting.Action) (bool, runtime.Object, error) {
		return true, obj, nil
	})
	uid, err := submitTo(ctx, client, "Backup", "shop", map[string]any{})
	if err != nil || uid != "original-uid" {
		t.Fatalf("missing server identity: %q %v", uid, err)
	}
	for _, bad := range []string{"", "different"} {
		if got, err := readSubmitted(ctx, client, veleroBackupGVR, "shop", bad); err == nil || got != nil {
			t.Fatal("read a different backup by name alone")
		}
	}
	found, err := readSubmitted(ctx, client, veleroBackupGVR, "shop", uid)
	if err != nil {
		t.Fatal(err)
	}
	check := readBackupCheck(found)
	if check.StorageLocation != "archive" || check.SnapshotsCompleted == nil || *check.SnapshotsCompleted != 0 ||
		check.SnapshotsAttempted != nil || check.CSICompleted != nil || check.CSIAttempted == nil || *check.CSIAttempted != 2 {
		t.Fatalf("missing statistics must stay unknown: %+v", check)
	}
	view := backupView{BackupRecord: model.BackupRecord{VeleroUID: uid}, Submitted: true, Check: check}
	body, err := json.Marshal(view)
	if err != nil || strings.Contains(string(body), uid) || strings.Contains(string(body), "private-data") {
		t.Fatal("backup response exposed private object fields")
	}
}

// Supply read snapshots and observe writes via GORM callbacks, without a live DB.
func backupTestDB(t *testing.T, plan model.BackupSchedule, blocked bool) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(postgres.Open("host=127.0.0.1 port=1 user=unused dbname=unused sslmode=disable"),
		&gorm.Config{DisableAutomaticPing: true, SkipDefaultTransaction: true, DryRun: true})
	if err != nil {
		t.Fatal(err)
	}
	sqlDB, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { sqlDB.Close() })
	db.Callback().Query().Replace("gorm:query", func(tx *gorm.DB) {
		switch dest := tx.Statement.Dest.(type) {
		case *model.BackupSchedule:
			*dest = plan
		case *model.AgentApprovalSetting:
			dest.Enabled = blocked
		case *model.Cluster:
			dest.Environment = "production"
		case *model.Role:
			dest.Name = "admin"
		default:
			t.Fatalf("unexpected query %T", dest)
		}
		tx.RowsAffected = 1
	})
	return db
}

func TestBlockedCronDoesNotRecordSubmission(t *testing.T) {
	plan := model.BackupSchedule{ID: 1, ClusterID: 1, Status: "active", VeleroConfirmed: true, Schedule: "@daily", TTL: "24h"}
	db := backupTestDB(t, plan, true)
	fail := func(tx *gorm.DB) { t.Fatalf("blocked cron wrote %T", tx.Statement.Dest) }
	db.Callback().Create().Before("gorm:create").Register("test:no_create", fail)
	db.Callback().Update().Before("gorm:update").Register("test:no_update", fail)
	NewScheduler(db, nil, NewHandler(db)).trigger(plan.ID)
}

func TestInvalidBackupScopePersistsSubmissionFailure(t *testing.T) {
	db := backupTestDB(t, model.BackupSchedule{}, false)
	record := &model.BackupRecord{ID: 7, ClusterID: 1, Namespaces: `[""]`, Status: "pending"}
	saved := false
	db.Callback().Update().After("gorm:update").Register("test:save_failure", func(tx *gorm.DB) {
		saved = tx.Statement.Dest == record
		tx.RowsAffected = 1
	})
	if err := NewHandler(db).executeBackup(context.Background(), record, "24h", ""); err != nil {
		t.Fatal(err)
	}
	if !saved || record.Status != "failed" || record.Phase != "SubmitFailed" || record.CompletedAt == nil ||
		record.Errors == 0 || record.VeleroUID != "" {
		t.Fatal("invalid scope must persist a terminal failure without an external UID")
	}
}

func TestUnconfirmedScheduleRequiresExplicitEnable(t *testing.T) {
	plan := model.BackupSchedule{ID: 1, ClusterID: 1, Status: "unconfirmed", Schedule: "@daily", TTL: "24h", UpdatedAt: time.Now()}
	db := backupTestDB(t, plan, true)
	previous := model.DB
	model.DB = db
	t.Cleanup(func() { model.DB = previous })
	h := NewHandler(db)
	db.Callback().Update().Before("gorm:update").Register("test:no_enable", func(tx *gorm.DB) {
		t.Fatal("blocked request modified the plan")
	})
	for _, tt := range []struct {
		handle gin.HandlerFunc
		body   string
		want   int
	}{
		{h.UpdateBackupSchedule, `{"status":"active","velero_confirmed":true}`, http.StatusBadRequest},
		{h.ResumeBackupSchedule, `{}`, http.StatusBadRequest},
		{h.ResumeBackupSchedule, `{"confirm_velero":true,"updated_at":"2000-01-01T00:00:00Z"}`, http.StatusConflict},
		{h.ResumeBackupSchedule, `{"confirm_velero":true}`, http.StatusConflict},
	} {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Params = gin.Params{{Key: "id", Value: "1"}}
		c.Request = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tt.body))
		c.Set("user_id", uint(1))
		c.Set("role_id", uint(1))
		c.Set(authz.ContextAuthorizerKey, authz.NewAuthorizer(nil, nil, nil))
		tt.handle(c)
		if w.Code != tt.want {
			t.Fatalf("request %s returned %d, want %d", tt.body, w.Code, tt.want)
		}
	}
	if inactiveStatus(plan) != "unconfirmed" {
		t.Fatal("clearing cron must preserve pending confirmation")
	}
}
