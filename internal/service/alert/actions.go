package alert

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	"gorm.io/gorm"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// ExecuteApprovedAction contains the intentionally small, allow-listed action
// surface. New actions must be added explicitly and remain auditable.
func ExecuteApprovedAction(ctx context.Context, db *gorm.DB, action *model.AlertActionRequest) error {
	if action == nil || action.Status != "approved" {
		return fmt.Errorf("action is not approved")
	}
	client, err := k8s.Manager.GetClient(action.ClusterID)
	if err != nil {
		return err
	}
	var payload struct {
		Namespace string `json:"namespace"`
		Name      string `json:"name"`
		Replicas  *int32 `json:"replicas"`
	}
	if err := json.Unmarshal([]byte(action.Payload), &payload); err != nil {
		return fmt.Errorf("invalid action payload: %w", err)
	}
	if payload.Namespace == "" || payload.Name == "" {
		return fmt.Errorf("namespace and name are required")
	}
	var patch []byte
	switch action.ActionType {
	case "restart_deployment":
		patch, _ = json.Marshal(map[string]any{"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{"annotations": map[string]string{"kubepilot.io/restarted-at": time.Now().UTC().Format(time.RFC3339)}}}}})
	case "scale_deployment":
		if payload.Replicas == nil || *payload.Replicas < 0 || *payload.Replicas > 10000 {
			return fmt.Errorf("replicas must be between 0 and 10000")
		}
		patch, _ = json.Marshal(map[string]any{"spec": map[string]any{"replicas": *payload.Replicas}})
	default:
		return fmt.Errorf("unsupported action type %q", action.ActionType)
	}
	_, err = client.Clientset.AppsV1().Deployments(payload.Namespace).Patch(ctx, payload.Name, types.MergePatchType, patch, metav1.PatchOptions{})
	if err != nil {
		return err
	}
	now := time.Now()
	return db.Model(action).Updates(map[string]any{"status": "executed", "executed_at": now, "result": "action executed"}).Error
}
