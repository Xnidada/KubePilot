package router

import (
	"context"
	"github.com/google/uuid"
	"github.com/kubepilot/kubepilot/internal/config"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/module"
	"github.com/kubepilot/kubepilot/internal/modules"
	"github.com/kubepilot/kubepilot/internal/pkg/crypto"
	"github.com/kubepilot/kubepilot/internal/pkg/logger"
	"github.com/kubepilot/kubepilot/internal/pkg/utils"
	"github.com/kubepilot/kubepilot/internal/service/auth"
	"github.com/spf13/viper"
	"go.uber.org/zap"
	"os"
	"strings"
	"testing"
	"time"
)

// Opt-in only. Exercise the production migration sequence without starting
// controllers, notification clients or any listener against restored data.
func TestApplicationUpgradeOnRestore(t *testing.T) {
	dbName := os.Getenv("KUBEPILOT_RESTORE_CHECK")
	if dbName == "" {
		t.Skip("requires disposable restore database")
	}
	if !strings.HasPrefix(dbName, "kubepilot_restore_") || os.Getenv("PGDATABASE") != dbName {
		t.Fatal("refusing non-restore database")
	}
	viper.SetConfigFile(os.Getenv("KUBEPILOT_RESTORE_CONFIG"))
	defer viper.Reset()
	cfg, err := config.Load()
	if err != nil {
		t.Fatal("cannot load protected configuration")
	}
	if !cfg.ModuleEnabled("appstore") {
		t.Fatal("catalog override missing")
	}
	cfg.Database.DBName = dbName
	cfg.Database.Host = os.Getenv("PGHOST")
	cfg.Database.Username = os.Getenv("PGUSER")
	cfg.Database.Password = os.Getenv("PGPASSWORD")
	if err = logger.Init("warn", "json", "stdout"); err != nil {
		t.Fatal("logger init")
	}
	if err = model.InitDatabase("postgres", cfg.Database.DSN(), 1, 6); err != nil {
		t.Fatal("cannot connect to restore")
	}
	defer model.Close()
	var actual string
	if model.DB.Raw("SELECT current_database()").Scan(&actual).Error != nil || actual != dbName {
		t.Fatal("database mismatch")
	}
	registry := module.NewRegistry(cfg.ModuleEnabled, zap.NewNop())
	modules.RegisterAll(registry)
	for iteration := 0; iteration < 2; iteration++ {
		err = model.WithMigrationLock(context.Background(), func() error {
			if err := model.AutoMigrateCore(); err != nil {
				return err
			}
			if err := registry.Migrate(model.DB); err != nil {
				return err
			}
			if err := model.SealStoredSecrets(model.DB, cfg.EncryptKey()); err != nil {
				return err
			}
			return model.SeedData()
		})
		if err != nil {
			t.Fatalf("migration %d failed", iteration+1)
		}
	}
	var count int64
	if model.DB.Model(&model.BackupSchedule{}).Where("velero_confirmed = ?", true).Count(&count).Error != nil || count > 0 {
		t.Fatal("legacy schedule unexpectedly approved")
	}
	var ids []uint
	if model.DB.Model(&model.Cluster{}).Pluck("id", &ids).Error != nil {
		t.Fatal("cluster query")
	}
	adapter := k8s.NewClusterDBAdapter(cfg.EncryptKey())
	for _, id := range ids {
		value, err := adapter.QueryClusterKubeconfig(id)
		if err != nil || len(value) == 0 {
			t.Fatal("configured cluster failed to open")
		}
	}
	// Exercise normal authentication with a throw-away user, never with the
	// credentials of a restored account. Roll the fixture back in all cases.
	tx := model.DB.Begin()
	defer tx.Rollback()
	var role model.Role
	if tx.Where("name = ?", "viewer").First(&role).Error != nil {
		t.Fatal("viewer role missing")
	}
	password := uuid.NewString()
	hash, err := crypto.HashPassword(password)
	if err != nil {
		t.Fatal("password setup")
	}
	name := "restore-" + uuid.NewString()
	user := model.User{Username: name, Email: name + "@example.invalid", Password: hash, Status: 1, RoleID: role.ID}
	if tx.Create(&user).Error != nil {
		t.Fatal("fixture failed")
	}
	svc := auth.NewService(tx, utils.NewJWTManager(uuid.NewString(), time.Minute, "restore-test"))
	res, err := svc.Login(&auth.LoginRequest{Username: name, Password: password})
	if err != nil || res.User.ID != user.ID || res.User.RoleName != "viewer" {
		t.Fatal("isolated user login failed")
	}
	t.Logf("migration repeated, %d cluster configurations opened, no legacy plan auto-approved, temporary viewer login passed", len(ids))
}
