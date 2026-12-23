package backup

import (
	"context"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"github.com/kubepilot/kubepilot/internal/service/access"
	"gorm.io/gorm"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// The route middleware checks backups:view. Match the detail endpoint's
// cluster-wide grant and apply it before the history limit, including the
// source cluster of legacy cross-cluster restores.
func (h *Handler) listQuery(c *gin.Context, restores bool) *gorm.DB {
	db := h.db.WithContext(c.Request.Context())
	userID, roleID := c.GetUint("user_id"), c.GetUint("role_id")
	var role model.Role
	if userID == 0 || roleID == 0 || db.First(&role, roleID).Error != nil {
		response.Forbidden(c, "无法核验备份访问权限")
		return nil
	}
	q := db.Preload("Cluster", clusterSummary).Order("created_at DESC")
	if role.IsSystem || role.Name == "admin" {
		return q
	}
	grants, err := access.NewService(db).Effective(c.Request.Context(), userID)
	if err != nil {
		response.InternalError(c, "无法读取集群授权")
		return nil
	}
	ids := backupClusterIDs(grants)
	q = q.Where("cluster_id IN ?", ids)
	if restores {
		q = q.Where("backup_id IN (?)", db.Model(&model.BackupRecord{}).Select("id").Where("cluster_id IN ?", ids))
	}
	return q
}

func backupClusterIDs(grants *access.EffectiveAccess) []uint {
	var ids []uint
	for _, id := range grants.ClusterIDs(access.PermissionRead) {
		if id != 0 && grants.CanCluster(id, access.PermissionRead) {
			ids = append(ids, id)
		}
	}
	return ids
}

func clusterSummary(q *gorm.DB) *gorm.DB {
	return q.Select("id", "name", "display_name")
}

type backupView struct {
	model.BackupRecord
	Submitted bool         `json:"velero_submitted"`
	Check     *backupCheck `json:"check,omitempty"`
}

type restoreView struct {
	model.RestoreRecord
	Submitted bool `json:"velero_submitted"`
}

// Only return fields from the UID-matched Backup. The current schedule can
// have a different storage location than a past run.
type backupCheck struct {
	Phase              string `json:"phase"`
	StorageLocation    string `json:"storage_location"`
	SnapshotsAttempted *int64 `json:"snapshots_attempted"`
	SnapshotsCompleted *int64 `json:"snapshots_completed"`
	CSIAttempted       *int64 `json:"csi_attempted"`
	CSICompleted       *int64 `json:"csi_completed"`
}

func checkBackup(parent context.Context, record model.BackupRecord) *backupCheck {
	if record.VeleroUID == "" {
		return nil
	}
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()
	obj, err := objectStatus(ctx, record.ClusterID, veleroBackupGVR, record.BackupName, record.VeleroUID)
	if err != nil {
		return nil
	}
	return readBackupCheck(obj)
}

func readBackupCheck(obj *unstructured.Unstructured) *backupCheck {
	number := func(key string) *int64 {
		v, found, err := unstructured.NestedInt64(obj.Object, "status", key)
		if err != nil || !found {
			return nil
		}
		return &v
	}
	phase, _, _ := unstructured.NestedString(obj.Object, "status", "phase")
	location, _, _ := unstructured.NestedString(obj.Object, "spec", "storageLocation")
	return &backupCheck{
		Phase:              phase,
		StorageLocation:    location,
		SnapshotsAttempted: number("volumeSnapshotsAttempted"),
		SnapshotsCompleted: number("volumeSnapshotsCompleted"),
		CSIAttempted:       number("csiVolumeSnapshotsAttempted"),
		CSICompleted:       number("csiVolumeSnapshotsCompleted"),
	}
}
