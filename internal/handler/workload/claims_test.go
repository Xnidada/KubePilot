package workload

import (
	"context"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/utils/ptr"
	"testing"
)

func TestPausedWorkloadProtectsVolume(t *testing.T) {
	d := &apps.Deployment{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: "web"}}
	d.Spec.Replicas = ptr.To(int32(0))
	d.Spec.Template.Spec.Volumes = []core.Volume{{Name: "volume", VolumeSource: core.VolumeSource{PersistentVolumeClaim: &core.PersistentVolumeClaimVolumeSource{ClaimName: "important"}}}}
	k := fake.NewSimpleClientset(d)
	for ns, want := range map[string]bool{"shop": true, "another": false} {
		got, err := claimInUse(context.Background(), k, ns, "important")
		if got != want || err != nil {
			t.Fatalf("%s in use %v %v", ns, got, err)
		}
	}
}
