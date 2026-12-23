package workload

import (
	"context"
	"errors"

	apps "k8s.io/api/apps/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// Keep manual scaling from fighting an autoscaler. A revision that restores
// an exclusive data mount needs the same checks as a new installation.
func canSetReplicas(ctx context.Context, client kubernetes.Interface, d *apps.Deployment, n int32, manual bool) error {
	exclusive := false
	if d.Labels["app.kubernetes.io/managed-by"] == "kubepilot" {
		for _, v := range d.Spec.Template.Spec.Volumes {
			if v.PersistentVolumeClaim != nil {
				exclusive = true
				break
			}
		}
	}
	if exclusive && n > 1 {
		return errors.New("应用使用独占数据卷，只能运行一个实例")
	}
	if !manual && !exclusive {
		return nil
	}
	items, err := client.AutoscalingV2().HorizontalPodAutoscalers(d.Namespace).List(ctx, meta.ListOptions{})
	if err != nil {
		return errors.New("暂时无法核对自动扩容策略，请稍后重试")
	}
	for _, h := range items.Items {
		if h.Spec.ScaleTargetRef.Kind == "Deployment" && h.Spec.ScaleTargetRef.Name == d.Name {
			return errors.New("当前由自动扩容策略管理，请先核对策略，避免实例数冲突")
		}
	}
	return nil
}
