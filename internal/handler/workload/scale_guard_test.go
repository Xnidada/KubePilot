package workload

import (
	"context"
	"strings"
	"testing"

	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

func TestExclusiveVolumeScalingAndRollback(t *testing.T) {
	d := &apps.Deployment{ObjectMeta: meta.ObjectMeta{Name: "shop", Namespace: "team", Labels: map[string]string{"app.kubernetes.io/managed-by": "kubepilot"}}}
	h := &autoscaling.HorizontalPodAutoscaler{ObjectMeta: meta.ObjectMeta{Namespace: "team", Name: "scale-shop"}}
	h.Spec.ScaleTargetRef.Kind = "Deployment"
	h.Spec.ScaleTargetRef.Name = "shop"
	k := fake.NewSimpleClientset(h)
	ctx := context.Background()
	if canSetReplicas(ctx, k, d, 1, true) == nil {
		t.Fatal("manual scaling during autoscaling")
	}
	if err := canSetReplicas(ctx, k, d, 2, false); err != nil {
		t.Fatal("stateless history rollback blocked", err)
	}
	d.Spec.Template.Spec.Volumes = []core.Volume{{VolumeSource: core.VolumeSource{PersistentVolumeClaim: &core.PersistentVolumeClaimVolumeSource{ClaimName: "data"}}}}
	if canSetReplicas(ctx, k, d, 1, false) == nil {
		t.Fatal("HPA and exclusive storage must not be combined by rollback")
	}
	if canSetReplicas(ctx, fake.NewSimpleClientset(), d, 2, true) == nil {
		t.Fatal("exclusive data mount scaled up")
	}
	if err := canSetReplicas(ctx, fake.NewSimpleClientset(), d, 1, false); err != nil {
		t.Fatal(err)
	}
}

func TestRevisionDescriptionNamesAndNeverValues(t *testing.T) {
	from := core.PodSpec{Containers: []core.Container{{Name: "shop", Env: []core.EnvVar{{Name: "ACCESS_KEY", Value: "private-old"}}}}}
	to := from.DeepCopy()
	to.Containers[0].Env[0].Value = "private-new"
	to.Volumes = []core.Volume{{Name: "data", VolumeSource: core.VolumeSource{HostPath: &core.HostPathVolumeSource{Path: "/private-host"}}}}
	changes := strings.Join(templateChanges(from, *to), ",")
	if strings.Contains(changes, "private") || !strings.Contains(changes, "ACCESS_KEY") || !strings.Contains(changes, "data") {
		t.Fatal("unexpected revision detail")
	}
}
