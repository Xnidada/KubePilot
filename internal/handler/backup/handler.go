package backup

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/middleware"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"gorm.io/gorm"
	"k8s.io/apimachinery/pkg/util/validation"
)

// Handler 备份处理器
type Handler struct {
	db        *gorm.DB
	scheduler *Scheduler
}

// NewHandler 创建备份处理器
func NewHandler(db *gorm.DB, scheduler ...*Scheduler) *Handler {
	h := &Handler{db: db}
	if len(scheduler) > 0 {
		h.scheduler = scheduler[0]
	}
	return h
}

// SetScheduler attaches a cron scheduler (used by the backup module Start hook).
func (h *Handler) SetScheduler(scheduler *Scheduler) {
	h.scheduler = scheduler
}

// ListBackupSchedules 获取备份计划列表
func (h *Handler) ListBackupSchedules(c *gin.Context) {
	q := h.listQuery(c, false)
	if q == nil {
		return
	}
	var schedules []model.BackupSchedule
	if err := q.Find(&schedules).Error; err != nil {
		response.InternalError(c, "获取备份计划失败")
		return
	}
	c.JSON(200, gin.H{"code": 0, "message": "success", "data": schedules, "timezone": time.Now().Format("MST -07:00")})
}

// CreateBackupSchedule 创建备份计划
func (h *Handler) CreateBackupSchedule(c *gin.Context) {
	var req struct {
		Name            string   `json:"name" binding:"required"`
		ClusterID       uint     `json:"cluster_id" binding:"required"`
		Namespaces      []string `json:"namespaces"`
		Resources       []string `json:"resources"`
		Schedule        string   `json:"schedule" binding:"required"`
		TTL             string   `json:"ttl"`
		StorageLocation string   `json:"storage_location"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if !authz.EnsureScope(c, "backups", "create", req.ClusterID, "*") {
		return
	}

	if req.TTL == "" {
		req.TTL = "720h" // 30 天
	}

	if err := ValidateCron(req.Schedule); err != nil {
		response.BadRequest(c, "invalid cron schedule: "+err.Error())
		return
	}
	if strings.TrimSpace(req.Schedule) == "" {
		response.BadRequest(c, "invalid cron schedule: empty cron expression")
		return
	}

	namespacesJSON, _ := json.Marshal(req.Namespaces)
	resourcesJSON, _ := json.Marshal(req.Resources)

	schedule := model.BackupSchedule{
		Name:            req.Name,
		ClusterID:       req.ClusterID,
		Namespaces:      string(namespacesJSON),
		Resources:       string(resourcesJSON),
		Schedule:        req.Schedule,
		TTL:             req.TTL,
		StorageLocation: req.StorageLocation,
		Status:          "active",
		VeleroConfirmed: true,
	}
	if !h.allowSchedule(c, schedule) {
		return
	}
	if err := h.db.Create(&schedule).Error; err != nil {
		response.InternalError(c, "创建备份计划失败")
		return
	}

	if h.scheduler != nil {
		if err := h.scheduler.Add(schedule); err != nil {
			_ = h.db.Delete(&schedule).Error
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
	}

	response.Created(c, schedule)
}

func needsConfirmation(s model.BackupSchedule) bool {
	return !s.VeleroConfirmed || s.Status == "unconfirmed"
}

func inactiveStatus(s model.BackupSchedule) string {
	if needsConfirmation(s) {
		return "unconfirmed"
	}
	return "paused"
}

func (h *Handler) allowSchedule(c *gin.Context, s model.BackupSchedule) bool {
	if strings.TrimSpace(s.Schedule) == "" || ValidateCron(s.Schedule) != nil {
		response.BadRequest(c, "请先修正备份时间表达式")
		return false
	}
	record := &model.BackupRecord{Namespaces: s.Namespaces, Resources: s.Resources}
	if _, err := backupSpec(record, s.TTL, s.StorageLocation); err != nil {
		response.BadRequest(c, err.Error())
		return false
	}
	return middleware.AllowProductionWrite(c, h.db, s.ClusterID)
}

// DeleteBackupSchedule 删除备份计划
func (h *Handler) DeleteBackupSchedule(c *gin.Context) {
	id := c.Param("id")
	var schedule model.BackupSchedule
	if err := h.db.First(&schedule, "id = ?", id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "delete", schedule.ClusterID, "*") {
		return
	}
	if err := h.db.Delete(&schedule).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		h.scheduler.Remove(schedule.ID)
	}
	response.SuccessWithMessage(c, "schedule deleted", nil)
}

// UpdateBackupSchedule updates a backup schedule. Schedule: omit=no change, ""=clear cron.
func (h *Handler) UpdateBackupSchedule(c *gin.Context) {
	id := c.Param("id")
	var schedule model.BackupSchedule
	if err := h.db.First(&schedule, "id = ?", id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "create", schedule.ClusterID, "*") {
		return
	}

	var req struct {
		Name            string    `json:"name"`
		Namespaces      *[]string `json:"namespaces"`
		Resources       *[]string `json:"resources"`
		Schedule        *string   `json:"schedule"`
		TTL             string    `json:"ttl"`
		StorageLocation *string   `json:"storage_location"`
		Status          *string   `json:"status"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	updates := map[string]interface{}{}
	next := schedule
	if req.Name != "" {
		updates["name"] = req.Name
	}
	if req.Namespaces != nil {
		if !validNamespaces(*req.Namespaces, nil) {
			response.BadRequest(c, "请核对命名空间，不能包含空项或通配符")
			return
		}
		b, _ := json.Marshal(*req.Namespaces)
		next.Namespaces = string(b)
		updates["namespaces"] = next.Namespaces
	}
	if req.Resources != nil {
		b, _ := json.Marshal(*req.Resources)
		next.Resources = string(b)
		updates["resources"] = next.Resources
	}
	if req.TTL != "" {
		next.TTL = req.TTL
		updates["ttl"] = req.TTL
	}
	if req.StorageLocation != nil {
		next.StorageLocation = *req.StorageLocation
		updates["storage_location"] = next.StorageLocation
	}
	if req.Status != nil {
		st := strings.TrimSpace(*req.Status)
		if st != "active" && st != "paused" {
			response.BadRequest(c, "status must be active or paused")
			return
		}
		if needsConfirmation(schedule) {
			response.BadRequest(c, "旧备份计划需要先确认启用 Velero")
			return
		}
		next.Status = st
		updates["status"] = next.Status
	}
	if req.Schedule != nil {
		if err := ValidateCron(*req.Schedule); err != nil {
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
		next.Schedule = *req.Schedule
		updates["schedule"] = next.Schedule
		if strings.TrimSpace(*req.Schedule) == "" {
			next.Status = inactiveStatus(schedule)
			updates["status"] = next.Status
		}
	}
	if needsConfirmation(schedule) {
		next.Status = "unconfirmed"
		updates["status"] = next.Status
	}
	if next.Status == "active" && !h.allowSchedule(c, next) {
		return
	}

	if len(updates) == 0 {
		response.Success(c, schedule)
		return
	}
	result := h.db.Model(&schedule).Where("updated_at = ?", schedule.UpdatedAt).Updates(updates)
	if result.Error != nil {
		response.InternalError(c, "更新备份计划失败")
		return
	}
	if result.RowsAffected != 1 {
		response.Error(c, 409, "备份计划已变更，请刷新后重试")
		return
	}
	if err := h.db.First(&schedule, schedule.ID).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		if err := h.scheduler.Sync(schedule); err != nil {
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
	}
	response.Success(c, schedule)
}

// PauseBackupSchedule stops cron for a schedule without deleting it.
func (h *Handler) PauseBackupSchedule(c *gin.Context) {
	id := c.Param("id")
	var schedule model.BackupSchedule
	if err := h.db.First(&schedule, "id = ?", id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "create", schedule.ClusterID, "*") {
		return
	}
	if err := h.db.Model(&schedule).Update("status", inactiveStatus(schedule)).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if err := h.db.First(&schedule, schedule.ID).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		h.scheduler.Remove(schedule.ID)
	}
	response.Success(c, schedule)
}

// ResumeBackupSchedule re-registers cron for a paused schedule.
func (h *Handler) ResumeBackupSchedule(c *gin.Context) {
	id := c.Param("id")
	var schedule model.BackupSchedule
	if err := h.db.First(&schedule, "id = ?", id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "create", schedule.ClusterID, "*") {
		return
	}
	if needsConfirmation(schedule) {
		var input struct {
			Confirm   bool       `json:"confirm_velero"`
			UpdatedAt *time.Time `json:"updated_at"`
		}
		if c.ShouldBindJSON(&input) != nil || !input.Confirm {
			response.BadRequest(c, "请确认允许将数据写入 Velero 存储")
			return
		}
		if input.UpdatedAt != nil && !input.UpdatedAt.Equal(schedule.UpdatedAt) {
			response.Error(c, 409, "备份范围或计划已变更，请刷新后重新确认")
			return
		}
	}
	if !h.allowSchedule(c, schedule) {
		return
	}
	result := h.db.Model(&schedule).Where("updated_at = ?", schedule.UpdatedAt).
		Updates(map[string]any{"status": "active", "velero_confirmed": true})
	if result.Error != nil {
		response.InternalError(c, "启用备份计划失败")
		return
	}
	if result.RowsAffected != 1 {
		response.Error(c, 409, "备份计划已变更，请刷新后重新确认")
		return
	}
	if err := h.db.First(&schedule, schedule.ID).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		if err := h.scheduler.Add(schedule); err != nil {
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
	}
	response.Success(c, schedule)
}

// ClearBackupCron clears the cron expression and pauses the schedule.
func (h *Handler) ClearBackupCron(c *gin.Context) {
	id := c.Param("id")
	var schedule model.BackupSchedule
	if err := h.db.First(&schedule, "id = ?", id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "create", schedule.ClusterID, "*") {
		return
	}
	if err := h.db.Model(&schedule).Updates(map[string]interface{}{
		"schedule": "",
		"status":   inactiveStatus(schedule),
	}).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if err := h.db.First(&schedule, schedule.ID).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	if h.scheduler != nil {
		h.scheduler.Remove(schedule.ID)
	}
	response.Success(c, schedule)
}

// CreateBackup 创建手动备份
func (h *Handler) CreateBackup(c *gin.Context) {
	var req struct {
		ClusterID        uint     `json:"cluster_id" binding:"required"`
		BackupName       string   `json:"backup_name" binding:"required"`
		Namespaces       []string `json:"namespaces"`
		ProjectNamespace *string  `json:"project_namespace"`
		Resources        []string `json:"resources"`
		TTL              string   `json:"ttl"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}
	if !authz.EnsureScope(c, "backups", "create", req.ClusterID, "*") {
		return
	}

	if req.TTL == "" {
		req.TTL = "720h"
	}
	if !validNamespaces(req.Namespaces, req.ProjectNamespace) {
		response.BadRequest(c, "请核对项目空间，不能包含空项、通配符或其他空间")
		return
	}
	if len(validation.IsDNS1123Label(req.BackupName)) != 0 {
		response.BadRequest(c, "备份名称限小写字母、数字和短横线，最多 63 个字符")
		return
	}
	if ttl, err := time.ParseDuration(req.TTL); err != nil || ttl <= 0 {
		response.BadRequest(c, "保留时间必须是正数，例如 720h")
		return
	}
	if !middleware.AllowProductionWrite(c, h.db, req.ClusterID) {
		return
	}
	if ok, err := VeleroAvailable(c.Request.Context(), req.ClusterID); err != nil || !ok {
		response.BadRequest(c, "Velero 未安装或不可访问，未创建备份")
		return
	}

	namespacesJSON, _ := json.Marshal(req.Namespaces)
	resourcesJSON, _ := json.Marshal(req.Resources)

	now := time.Now()
	record := model.BackupRecord{
		ClusterID:  req.ClusterID,
		BackupName: req.BackupName,
		Namespaces: string(namespacesJSON),
		Resources:  string(resourcesJSON),
		Status:     "pending",
		StartedAt:  now,
	}

	if err := h.db.Create(&record).Error; err != nil {
		response.InternalError(c, "无法保存备份记录")
		return
	}

	if err := h.executeBackup(c.Request.Context(), &record, req.TTL, ""); err != nil {
		response.InternalError(c, "无法保存提交状态，请先到 Velero 核对，避免重复提交")
		return
	}
	if record.Status == "failed" || record.VeleroUID == "" {
		response.Error(c, 409, "未能确认 Velero 已接受备份，请核对同名备份、存储配置和权限")
		return
	}

	response.Created(c, backupView{BackupRecord: record, Submitted: true})
}

// RunScheduledBackup creates a backup record from a schedule and executes it.
func (h *Handler) RunScheduledBackup(schedule *model.BackupSchedule) {
	if needsConfirmation(*schedule) || schedule.Status != "active" || strings.TrimSpace(schedule.Schedule) == "" {
		return
	}
	if blocked, err := model.ProductionWriteBlocked(h.db, schedule.ClusterID); err != nil || blocked {
		return
	}
	now := time.Now()
	sid := schedule.ID
	record := model.BackupRecord{
		ScheduleID: &sid,
		ClusterID:  schedule.ClusterID,
		BackupName: fmt.Sprintf("kp-%d-%d", schedule.ID, now.Unix()),
		Namespaces: schedule.Namespaces,
		Resources:  schedule.Resources,
		Status:     "pending",
		StartedAt:  now,
	}
	if err := h.db.Create(&record).Error; err != nil {
		return
	}
	if err := h.executeBackup(context.Background(), &record, schedule.TTL, schedule.StorageLocation); err != nil ||
		record.Status == "failed" || record.VeleroUID == "" {
		return
	}
	// A cron trigger is not a submission. Only a persisted UID confirms one.
	h.db.Model(schedule).UpdateColumn("last_backup", time.Now())
}

// ListBackupRecords 获取备份记录列表
func (h *Handler) ListBackupRecords(c *gin.Context) {
	q := h.listQuery(c, false)
	if q == nil {
		return
	}
	var records []model.BackupRecord
	if err := q.Limit(100).Find(&records).Error; err != nil {
		response.InternalError(c, "获取备份记录失败")
		return
	}
	views := make([]backupView, 0, len(records))
	for _, record := range records {
		views = append(views, backupView{BackupRecord: record, Submitted: record.VeleroUID != ""})
	}
	response.Success(c, views)
}

// GetBackupRecord 获取备份记录详情
func (h *Handler) GetBackupRecord(c *gin.Context) {
	id := c.Param("id")
	var record model.BackupRecord
	if err := h.db.Preload("Cluster", clusterSummary).First(&record, "id = ?", id).Error; err != nil {
		response.NotFound(c, "backup not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "view", record.ClusterID, "*") {
		return
	}
	response.Success(c, backupView{
		BackupRecord: record,
		Submitted:    record.VeleroUID != "",
		Check:        checkBackup(c.Request.Context(), record),
	})
}

// CreateRestore 创建恢复
func (h *Handler) CreateRestore(c *gin.Context) {
	var req struct {
		BackupID   uint     `json:"backup_id" binding:"required"`
		ClusterID  uint     `json:"cluster_id" binding:"required"`
		Namespaces []string `json:"namespaces"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	var backup model.BackupRecord
	if err := h.db.First(&backup, req.BackupID).Error; err != nil {
		response.NotFound(c, "backup not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "execute", backup.ClusterID, "*") {
		return
	}
	if !authz.EnsureScope(c, "backups", "execute", req.ClusterID, "*") {
		return
	}
	if !validNamespaces(req.Namespaces, nil) {
		response.BadRequest(c, "请核对恢复范围，不能包含空项或通配符")
		return
	}
	if !middleware.AllowProductionWrite(c, h.db, req.ClusterID) {
		return
	}

	if backup.Status != "completed" || backup.Phase != "Completed" || backup.Errors != 0 || backup.VeleroUID == "" || backup.ClusterID != req.ClusterID {
		response.BadRequest(c, "仅可恢复同一集群中经过 Velero 核验的完整备份")
		return
	}
	obj, err := objectStatus(c.Request.Context(), req.ClusterID, veleroBackupGVR, backup.BackupName, backup.VeleroUID)
	if err != nil || statusOf(obj, false)["status"] != "completed" {
		response.BadRequest(c, "原始备份已过期、不可用或状态异常")
		return
	}
	namespacesJSON, _ := json.Marshal(req.Namespaces)

	now := time.Now()
	restore := model.RestoreRecord{
		BackupID:    req.BackupID,
		ClusterID:   req.ClusterID,
		RestoreName: fmt.Sprintf("restore-%d", now.UnixNano()),
		Namespaces:  string(namespacesJSON),
		Status:      "pending",
		StartedAt:   now,
	}

	if err := h.db.Create(&restore).Error; err != nil {
		response.InternalError(c, "无法保存恢复记录")
		return
	}

	spec := map[string]any{"backupName": backup.BackupName}
	if len(req.Namespaces) > 0 {
		spec["includedNamespaces"] = stringsToAny(req.Namespaces)
	}
	uid, err := submit(c.Request.Context(), req.ClusterID, "Restore", restore.RestoreName, spec)
	restore.Status, restore.Phase, restore.VeleroUID = "in_progress", "Submitted", uid
	if err != nil {
		restore.Status, restore.Phase, restore.Errors = "failed", "SubmitFailed", 1
		finished := time.Now()
		restore.CompletedAt = &finished
	}
	if h.db.Save(&restore).Error != nil {
		response.InternalError(c, "无法保存恢复状态，请在 Velero 中核对")
		return
	}
	if err != nil {
		response.Error(c, 409, "Velero 未接受恢复，请检查目标集群和备份")
		return
	}
	response.Created(c, restoreView{RestoreRecord: restore, Submitted: true})
}

// ListRestoreRecords 获取恢复记录列表
func (h *Handler) ListRestoreRecords(c *gin.Context) {
	q := h.listQuery(c, true)
	if q == nil {
		return
	}
	var records []model.RestoreRecord
	if err := q.Preload("Backup").Limit(100).Find(&records).Error; err != nil {
		response.InternalError(c, "获取恢复记录失败")
		return
	}
	views := make([]restoreView, 0, len(records))
	for _, record := range records {
		views = append(views, restoreView{RestoreRecord: record, Submitted: record.VeleroUID != ""})
	}
	response.Success(c, views)
}
