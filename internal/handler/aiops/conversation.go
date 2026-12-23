package aiops

import (
	"slices"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	aiopsService "github.com/kubepilot/kubepilot/internal/service/aiops"
	"gorm.io/gorm"
)

// canBrowseAllConversations allows admins and the explicit aiviewer role to
// inspect other users' Agent conversations. Mutating APIs stay owner-scoped.
func (h *Handler) canBrowseAllConversations(c *gin.Context) bool {
	roleID, ok := c.Get("role_id")
	if !ok {
		return false
	}
	var role model.Role
	if err := h.db.First(&role, roleID).Error; err != nil {
		return false
	}
	return canBrowseEveryConversation(role)
}

func canBrowseEveryConversation(role model.Role) bool {
	return role.IsSystem || role.Name == "admin" || role.Name == "aiviewer"
}

func (h *Handler) loadConversation(c *gin.Context, convID string, forWrite bool) (*model.ChatConversation, bool) {
	userID, _ := c.Get("user_id")
	query := h.db.Where("id = ?", convID)
	if forWrite || !h.canBrowseAllConversations(c) {
		query = query.Where("user_id = ?", userID)
	}
	var conversation model.ChatConversation
	if err := query.First(&conversation).Error; err != nil {
		response.NotFound(c, "conversation not found")
		return nil, false
	}
	return &conversation, true
}

// validateAgentConversation makes an Agent run owner-scoped even though
// aiviewer/admin may browse other users' conversations. Browsing is read-only:
// no user may run tools with another user's conversation as its memory.
// A conversation is bound to the first cluster on which it is used, so it
// cannot later be used to leak context across clusters.
func (h *Handler) validateAgentConversation(c *gin.Context, conversationID, clusterID uint) bool {
	if conversationID == 0 {
		return true
	}

	conversation, ok := h.loadConversation(c, strconv.FormatUint(uint64(conversationID), 10), true)
	if !ok {
		return false
	}

	if conversation.ClusterID != nil {
		if *conversation.ClusterID != clusterID {
			response.BadRequest(c, "conversation belongs to a different cluster")
			return false
		}
		c.Request = c.Request.WithContext(aiopsService.WithConversationVersion(c.Request.Context(), conversation))
		return true
	}

	// A populated legacy conversation may mix several clusters. Only an empty
	// conversation can be safely bound on its first Agent use.
	result := h.db.Model(&model.ChatConversation{}).
		Where("id = ? AND user_id = ? AND cluster_id IS NULL AND NOT EXISTS (SELECT 1 FROM chat_messages WHERE conversation_id = chat_conversations.id)", conversation.ID, c.GetUint("user_id")).
		Update("cluster_id", clusterID)
	if result.Error != nil {
		response.InternalError(c, "failed to bind conversation to cluster")
		return false
	}
	if result.RowsAffected != 1 {
		response.BadRequest(c, "unbound conversation contains messages or belongs to a different cluster; create a new conversation")
		return false
	}
	c.Request = c.Request.WithContext(aiopsService.WithConversationVersion(c.Request.Context(), conversation))
	return true
}

// ListConversations 获取对话列表（所有者自己的；aiviewer/admin 可见全部）
func (h *Handler) ListConversations(c *gin.Context) {
	userID, _ := c.Get("user_id")

	query := h.db.Model(&model.ChatConversation{}).Preload("User").Order("updated_at DESC")
	if !h.canBrowseAllConversations(c) {
		query = query.Where("user_id = ?", userID)
	}

	var conversations []model.ChatConversation
	if err := query.Find(&conversations).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	type ConversationInfo struct {
		ID           uint   `json:"id"`
		Title        string `json:"title"`
		ClusterID    *uint  `json:"cluster_id"`
		UserID       uint   `json:"user_id"`
		Username     string `json:"username"`
		RealName     string `json:"real_name,omitempty"`
		MessageCount int    `json:"message_count"`
		Mine         bool   `json:"mine"`
		CreatedAt    string `json:"created_at"`
		UpdatedAt    string `json:"updated_at"`
	}

	uid := userID.(uint)
	result := make([]ConversationInfo, 0, len(conversations))
	ids := make([]uint, 0, len(conversations))
	index := make(map[uint]int, len(conversations))
	for _, conv := range conversations {
		ids = append(ids, conv.ID)
		index[conv.ID] = len(result)
		result = append(result, ConversationInfo{
			ID:        conv.ID,
			Title:     conv.Title,
			ClusterID: conv.ClusterID,
			UserID:    conv.UserID,
			Username:  conv.User.Username,
			RealName:  conv.User.RealName,
			Mine:      conv.UserID == uid,
			CreatedAt: conv.CreatedAt.Format("2006-01-02 15:04:05"),
			UpdatedAt: conv.UpdatedAt.Format("2006-01-02 15:04:05"),
		})
	}

	// Count only visible conversations. Chunk the unpaginated list to keep
	// large admin views below PostgreSQL's bind parameter limit.
	for batch := range slices.Chunk(ids, 10000) {
		var counts []struct {
			ConversationID uint
			Total          int
		}
		h.db.Model(&model.ChatMessage{}).
			Select("conversation_id, COUNT(*) AS total").
			Where("conversation_id IN ?", batch).Group("conversation_id").Scan(&counts)
		for _, row := range counts {
			result[index[row.ConversationID]].MessageCount = row.Total
		}
	}

	response.Success(c, result)
}

// CreateConversation 创建对话
func (h *Handler) CreateConversation(c *gin.Context) {
	userID, _ := c.Get("user_id")

	var req struct {
		Title     string `json:"title"`
		ClusterID *uint  `json:"cluster_id"`
		ChatType  string `json:"chat_type"` // chat, agent
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		// 允许空body
		req.Title = "新对话"
	}

	if req.Title == "" {
		req.Title = "新对话"
	}
	if req.ChatType == "" {
		req.ChatType = "chat"
	}

	conversation := &model.ChatConversation{
		UserID:    userID.(uint),
		Title:     req.Title,
		ClusterID: req.ClusterID,
	}

	if err := h.db.Create(conversation).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	response.Created(c, conversation)
}

// GetConversation 获取对话详情
func (h *Handler) GetConversation(c *gin.Context) {
	conversation, ok := h.loadConversation(c, c.Param("id"), false)
	if !ok {
		return
	}

	// 获取消息
	var messages []model.ChatMessage
	h.db.Where("conversation_id = ?", conversation.ID).Order("created_at ASC").Find(&messages)

	type MessageInfo struct {
		ID        uint   `json:"id"`
		Role      string `json:"role"`
		Content   string `json:"content"`
		Extras    string `json:"extras,omitempty"`
		CreatedAt string `json:"created_at"`
	}

	msgList := make([]MessageInfo, 0, len(messages))
	for _, msg := range messages {
		msgList = append(msgList, MessageInfo{
			ID:        msg.ID,
			Role:      msg.Role,
			Content:   msg.Content,
			Extras:    msg.Extras,
			CreatedAt: msg.CreatedAt.Format("2006-01-02T15:04:05Z"),
		})
	}

	var owner model.User
	_ = h.db.Select("id", "username", "real_name").First(&owner, conversation.UserID).Error
	userID, _ := c.Get("user_id")

	response.Success(c, gin.H{
		"id":         conversation.ID,
		"title":      conversation.Title,
		"cluster_id": conversation.ClusterID,
		"user_id":    conversation.UserID,
		"username":   owner.Username,
		"real_name":  owner.RealName,
		"mine":       conversation.UserID == userID.(uint),
		"messages":   msgList,
		"created_at": conversation.CreatedAt,
		"updated_at": conversation.UpdatedAt,
	})
}

// UpdateConversation 更新对话
func (h *Handler) UpdateConversation(c *gin.Context) {
	conversation, ok := h.loadConversation(c, c.Param("id"), true)
	if !ok {
		return
	}

	var req struct {
		Title     string `json:"title"`
		ClusterID *uint  `json:"cluster_id"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request")
		return
	}

	updates := map[string]interface{}{}
	if req.Title != "" {
		updates["title"] = req.Title
	}
	if req.ClusterID != nil && (conversation.ClusterID == nil || *req.ClusterID != *conversation.ClusterID) {
		response.BadRequest(c, "conversation cluster cannot be changed; create a new conversation")
		return
	}

	if len(updates) > 0 {
		if err := h.db.Model(conversation).Updates(updates).Error; err != nil {
			response.InternalError(c, "failed to update conversation")
			return
		}
	}

	response.SuccessWithMessage(c, "conversation updated", nil)
}

// DeleteConversation 删除对话
func (h *Handler) DeleteConversation(c *gin.Context) {
	conversation, ok := h.loadConversation(c, c.Param("id"), true)
	if !ok {
		return
	}

	err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		if err := clearConversationContent(tx, conversation.ID, c.GetUint("user_id")); err != nil {
			return err
		}
		return tx.Delete(conversation).Error
	})
	if err != nil {
		response.InternalError(c, "failed to delete conversation")
		return
	}

	response.SuccessWithMessage(c, "conversation deleted", nil)
}

// ClearConversation 清空对话消息
func (h *Handler) ClearConversation(c *gin.Context) {
	conversation, ok := h.loadConversation(c, c.Param("id"), true)
	if !ok {
		return
	}

	if err := h.db.WithContext(c.Request.Context()).Transaction(func(tx *gorm.DB) error {
		return clearConversationContent(tx, conversation.ID, c.GetUint("user_id"))
	}); err != nil {
		response.InternalError(c, "failed to clear conversation")
		return
	}

	response.SuccessWithMessage(c, "conversation cleared", nil)
}

// Long-term memories and historical usage metrics are managed separately;
// clearing a conversation removes only replayable context and pending writes.
func clearConversationContent(tx *gorm.DB, conversationID, actorID uint) error {
	result := tx.Model(&model.ChatConversation{}).Where("id = ? AND user_id = ?", conversationID, actorID).
		Update("context_version", gorm.Expr("context_version + 1"))
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return gorm.ErrRecordNotFound
	}
	var actions []model.AgentAction
	if err := tx.Where("conversation_id = ? AND user_id = ? AND status IN ?", conversationID, actorID, []string{"pending", "approval_pending", "approved"}).Find(&actions).Error; err != nil {
		return err
	}
	for _, action := range actions {
		result := tx.Model(&model.AgentAction{}).Where("id = ? AND user_id = ? AND status = ?", action.ID, actorID, action.Status).Update("status", "cancelled")
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 1 {
			if err := tx.Create(&model.AgentActionAudit{ActionID: action.ID, ActorID: actorID, Event: "cancelled", Detail: "conversation cleared or deleted"}).Error; err != nil {
				return err
			}
		}
	}
	if err := tx.Where("conversation_id = ?", conversationID).Delete(&model.ChatMessage{}).Error; err != nil {
		return err
	}
	if err := tx.Where("conversation_id = ?", conversationID).Delete(&model.ConversationState{}).Error; err != nil {
		return err
	}
	return tx.Where("conversation_id = ?", conversationID).Delete(&model.AgentToolTrace{}).Error
}

// ListMessages 获取消息列表
func (h *Handler) ListMessages(c *gin.Context) {
	conversation, ok := h.loadConversation(c, c.Param("id"), false)
	if !ok {
		return
	}

	page, _ := strconv.Atoi(c.DefaultQuery("page", "1"))
	size, _ := strconv.Atoi(c.DefaultQuery("size", "100"))
	if page < 1 {
		page = 1
	}
	if size < 1 || size > 500 {
		size = 100
	}

	var messages []model.ChatMessage
	var total int64

	h.db.Model(&model.ChatMessage{}).Where("conversation_id = ?", conversation.ID).Count(&total)
	h.db.Where("conversation_id = ?", conversation.ID).
		Order("created_at ASC").
		Offset((page - 1) * size).
		Limit(size).
		Find(&messages)

	type MessageInfo struct {
		ID        uint   `json:"id"`
		Role      string `json:"role"`
		Content   string `json:"content"`
		Extras    string `json:"extras,omitempty"`
		CreatedAt string `json:"created_at"`
	}

	result := make([]MessageInfo, 0, len(messages))
	for _, msg := range messages {
		result = append(result, MessageInfo{
			ID:        msg.ID,
			Role:      msg.Role,
			Content:   msg.Content,
			Extras:    msg.Extras,
			CreatedAt: msg.CreatedAt.Format("2006-01-02T15:04:05Z"),
		})
	}

	response.PageSuccess(c, result, total, page, size)
}

// AddMessage 添加消息
func (h *Handler) AddMessage(c *gin.Context) {
	conversation, ok := h.loadConversation(c, c.Param("id"), true)
	if !ok {
		return
	}

	var req struct {
		Role    string `json:"role" binding:"required"`
		Content string `json:"content" binding:"required"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.BadRequest(c, "invalid request: "+err.Error())
		return
	}

	if req.Role != "user" && req.Role != "assistant" && req.Role != "system" {
		response.BadRequest(c, "invalid role")
		return
	}

	message := &model.ChatMessage{
		ConversationID: conversation.ID,
		Role:           req.Role,
		Content:        req.Content,
	}

	if err := h.db.Create(message).Error; err != nil {
		response.InternalError(c, err.Error())
		return
	}

	// 更新对话的更新时间
	h.db.Model(conversation).Update("updated_at", message.CreatedAt)

	// 如果是用户的第一条消息，更新对话标题
	if req.Role == "user" {
		var count int64
		h.db.Model(&model.ChatMessage{}).Where("conversation_id = ? AND role = ?", conversation.ID, "user").Count(&count)
		if count == 1 {
			title := req.Content
			if len(title) > 50 {
				title = title[:50] + "..."
			}
			h.db.Model(conversation).Update("title", title)
		}
	}

	response.Created(c, gin.H{
		"id":         message.ID,
		"role":       message.Role,
		"content":    message.Content,
		"created_at": message.CreatedAt,
	})
}

// DeleteMessage 删除消息
func (h *Handler) DeleteMessage(c *gin.Context) {
	conversation, ok := h.loadConversation(c, c.Param("id"), true)
	if !ok {
		return
	}
	msgID := c.Param("msgId")

	var message model.ChatMessage
	if err := h.db.Where("id = ? AND conversation_id = ?", msgID, conversation.ID).First(&message).Error; err != nil {
		response.NotFound(c, "message not found")
		return
	}

	h.db.Delete(&message)

	response.SuccessWithMessage(c, "message deleted", nil)
}
