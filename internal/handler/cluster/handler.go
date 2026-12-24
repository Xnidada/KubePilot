package cluster

import (
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	"github.com/kubepilot/kubepilot/internal/service/access"
	"github.com/kubepilot/kubepilot/internal/service/cluster"
)

type Handler struct {
	service *cluster.Service
}

func NewHandler(service *cluster.Service) *Handler {
	return &Handler{service: service}
}

func (h *Handler) Create(c *gin.Context) {
	var req cluster.CreateClusterRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	result, err := h.service.Create(&req)
	if err != nil {
		response.BadRequest(c, err.Error())
		return
	}

	response.Created(c, result)
}

func (h *Handler) Get(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	result, err := h.service.GetByID(uint(id))
	if err != nil {
		response.NotFound(c, "cluster not found")
		return
	}

	response.Success(c, result)
}

func (h *Handler) Update(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	var req cluster.UpdateClusterRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	result, err := h.service.Update(uint(id), &req)
	if err != nil {
		response.BadRequest(c, err.Error())
		return
	}

	response.Success(c, result)
}

func (h *Handler) Delete(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	if err := h.service.Delete(uint(id)); err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.NoContent(c)
}

func (h *Handler) List(c *gin.Context) {
	h.list(c, false)
}

// WorkloadTargets supplies the environment picker without granting access to
// cluster management, API server addresses, capacity or other inventory data.
func (h *Handler) WorkloadTargets(c *gin.Context) {
	h.list(c, true)
}

type workloadTarget struct {
	ID          uint   `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"display_name"`
	Environment string `json:"environment"`
	Status      string `json:"status"`
	ClusterWide bool   `json:"cluster_wide"`
}

func (h *Handler) list(c *gin.Context, targetsOnly bool) {
	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	size, _ := strconv.Atoi(c.DefaultQuery("size", "10"))

	if page < 1 {
		page = 1
	}
	if size < 1 || size > 100 {
		size = 10
	}

	roleID, _ := c.Get("role_id")
	userID, ok := c.Get("user_id")
	id, valid := userID.(uint)
	var role model.Role
	if !ok || !valid || id == 0 || roleID == nil || model.DB.First(&role, roleID).Error != nil {
		response.Forbidden(c, "无法核验集群访问权限")
		return
	}
	var ids []uint
	var grants *access.EffectiveAccess
	if !role.IsSystem && role.Name != "admin" {
		effective, err := access.NewService(model.DB).Effective(c.Request.Context(), id)
		if err != nil {
			response.InternalError(c, "无法获取已授权的集群")
			return
		}
		grants = effective
		ids = grants.ClusterIDs(access.PermissionRead)
	}
	result, total, err := h.service.ListAllowed(page, size, ids)
	if err != nil {
		response.InternalError(c, "读取集群失败")
		return
	}
	if targetsOnly {
		targets := make([]workloadTarget, 0, len(result))
		for _, item := range result {
			targets = append(targets, workloadTarget{
				ID: item.ID, Name: item.Name, DisplayName: item.DisplayName,
				Environment: item.Environment, Status: item.Status,
				ClusterWide: grants == nil || grants.CanCluster(item.ID, access.PermissionRead),
			})
		}
		response.PageSuccess(c, targets, total, page, size)
		return
	}
	type listedCluster struct {
		cluster.ClusterResponse
		ClusterWide bool `json:"cluster_wide"`
	}
	list := make([]listedCluster, 0, len(result))
	for _, item := range result {
		list = append(list, listedCluster{
			ClusterResponse: item,
			ClusterWide:     grants == nil || grants.CanCluster(item.ID, access.PermissionRead),
		})
	}
	response.PageSuccess(c, list, total, page, size)
}

func (h *Handler) HealthCheck(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	if err := h.service.HealthCheck(uint(id)); err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.SuccessWithMessage(c, "health check successful", nil)
}

func (h *Handler) GetClusterInfo(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	result, err := h.service.GetClusterInfo(uint(id))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Success(c, result)
}

func (h *Handler) GetNamespaces(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	result, err := h.service.GetNamespaces(uint(id))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	if raw, ok := c.Get("authz_allowed_namespaces"); ok {
		if allowed, castOK := raw.([]string); castOK && len(allowed) > 0 && !(len(allowed) == 1 && allowed[0] == "*") {
			allowedSet := make(map[string]struct{}, len(allowed))
			for _, ns := range allowed {
				allowedSet[ns] = struct{}{}
			}
			filtered := make([]string, 0, len(result))
			for _, ns := range result {
				if _, ok := allowedSet[ns]; ok {
					filtered = append(filtered, ns)
				}
			}
			result = filtered
		}
	}

	response.Success(c, result)
}

func (h *Handler) GetNodes(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	if err != nil {
		response.BadRequest(c, "invalid cluster id")
		return
	}

	result, err := h.service.GetNodes(uint(id))
	if err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Success(c, result)
}
