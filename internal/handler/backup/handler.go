package backup

import (
	"context"
	"encoding/json"
	"fmt"
	"k8s.io/apimachinery/pkg/util/validation"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/middleware"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"gorm.io/gorm"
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
	var schedules []model.BackupSchedule
	if err := h.db.Preload("Cluster").Order("created_at DESC").Find(&schedules).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, schedules)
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

	if err := h.db.Create(&schedule).Error; err != nil {
		response.InternalError(c, err.Error())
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

// DeleteBackupSchedule 删除备份计划
func (h *Handler) DeleteBackupSchedule(c *gin.Context) {
	id := c.Param("id")
	var schedule model.BackupSchedule
	if err := h.db.First(&schedule, id).Error; err != nil {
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
	if err := h.db.First(&schedule, id).Error; err != nil {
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
		StorageLocation string    `json:"storage_location"`
		Status          *string   `json:"status"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	updates := map[string]interface{}{}
	if req.Name != "" {
		updates["name"] = req.Name
	}
	if req.Namespaces != nil {
		b, _ := json.Marshal(*req.Namespaces)
		updates["namespaces"] = string(b)
	}
	if req.Resources != nil {
		b, _ := json.Marshal(*req.Resources)
		updates["resources"] = string(b)
	}
	if req.TTL != "" {
		updates["ttl"] = req.TTL
	}
	if req.StorageLocation != "" {
		updates["storage_location"] = req.StorageLocation
	}
	if req.Status != nil {
		st := strings.TrimSpace(*req.Status)
		if st != "active" && st != "paused" {
			response.BadRequest(c, "status must be active or paused")
			return
		}
		if st == "active" && !schedule.VeleroConfirmed {
			response.BadRequest(c, "旧备份计划需要先确认启用 Velero")
			return
		}
		updates["status"] = st
	}
	if req.Schedule != nil {
		if err := ValidateCron(*req.Schedule); err != nil {
			response.BadRequest(c, "invalid cron schedule: "+err.Error())
			return
		}
		updates["schedule"] = *req.Schedule
		if strings.TrimSpace(*req.Schedule) == "" {
			// Clearing cron also pauses the schedule.
			updates["status"] = "paused"
		}
	}

	if len(updates) == 0 {
		response.Success(c, schedule)
		return
	}
	if err := h.db.Model(&schedule).Updates(updates).Error; err != nil {
		response.InternalError(c, err.Error())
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
	if err := h.db.First(&schedule, id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "create", schedule.ClusterID, "*") {
		return
	}
	if err := h.db.Model(&schedule).Update("status", "paused").Error; err != nil {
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
	if err := h.db.First(&schedule, id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "create", schedule.ClusterID, "*") {
		return
	}
	if strings.TrimSpace(schedule.Schedule) == "" {
		response.BadRequest(c, "cannot resume: cron schedule is empty")
		return
	}
	if !schedule.VeleroConfirmed {
		var input struct {
			Confirm bool `json:"confirm_velero"`
		}
		if c.ShouldBindJSON(&input) != nil || !input.Confirm {
			response.BadRequest(c, "请确认允许将数据写入 Velero 存储")
			return
		}
	}
	if err := ValidateCron(schedule.Schedule); err != nil {
		response.BadRequest(c, "请先修正备份时间表达式")
		return
	}
	if err := h.db.Model(&schedule).Updates(map[string]any{"status": "active", "velero_confirmed": true}).Error; err != nil {
		response.InternalError(c, err.Error())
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
	if err := h.db.First(&schedule, id).Error; err != nil {
		response.NotFound(c, "schedule not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "create", schedule.ClusterID, "*") {
		return
	}
	if err := h.db.Model(&schedule).Updates(map[string]interface{}{
		"schedule": "",
		"status":   "paused",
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
		ClusterID  uint     `json:"cluster_id" binding:"required"`
		BackupName string   `json:"backup_name" binding:"required"`
		Namespaces []string `json:"namespaces"`
		Resources  []string `json:"resources"`
		TTL        string   `json:"ttl"`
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
		response.InternalError(c, err.Error())
		return
	}

	// 异步执行备份
	h.executeBackup(c.Request.Context(), &record, req.TTL, "")
	if record.Status == "failed" {
		response.Error(c, 409, "Velero 未接受备份，请检查同名备份、存储配置和权限")
		return
	}

	response.Created(c, record)
}

// RunScheduledBackup creates a backup record from a schedule and executes it.
func (h *Handler) RunScheduledBackup(schedule *model.BackupSchedule) {
	if !schedule.VeleroConfirmed || schedule.Status != "active" {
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
	h.executeBackup(context.Background(), &record, schedule.TTL, schedule.StorageLocation)
}

// ListBackupRecords 获取备份记录列表
func (h *Handler) ListBackupRecords(c *gin.Context) {
	var records []model.BackupRecord
	if err := h.db.Preload("Cluster").Preload("Schedule").Order("created_at DESC").Limit(100).Find(&records).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, records)
}

// GetBackupRecord 获取备份记录详情
func (h *Handler) GetBackupRecord(c *gin.Context) {
	id := c.Param("id")
	var record model.BackupRecord
	if err := h.db.Preload("Cluster").Preload("Schedule").First(&record, id).Error; err != nil {
		response.NotFound(c, "backup not found")
		return
	}
	if !authz.EnsureScope(c, "backups", "view", record.ClusterID, "*") {
		return
	}
	response.Success(c, record)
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
	if !middleware.AllowProductionWrite(c, h.db, req.ClusterID) {
		return
	}

	if backup.Status != "completed" || backup.Phase != "Completed" || backup.VeleroUID == "" || backup.ClusterID != req.ClusterID {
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
		response.InternalError(c, err.Error())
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
		restore.CompletedAt = &now
	}
	if h.db.Save(&restore).Error != nil {
		response.InternalError(c, "无法保存恢复状态，请在 Velero 中核对")
		return
	}
	if err != nil {
		response.Error(c, 409, "Velero 未接受恢复，请检查目标集群和备份")
		return
	}
	response.Created(c, restore)
}

// ListRestoreRecords 获取恢复记录列表
func (h *Handler) ListRestoreRecords(c *gin.Context) {
	var records []model.RestoreRecord
	if err := h.db.Preload("Backup").Preload("Cluster").Order("created_at DESC").Limit(100).Find(&records).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}
	response.Success(c, records)
}
