package workload

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	apps "k8s.io/api/apps/v1"
	batch "k8s.io/api/batch/v1"
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
	"k8s.io/utils/ptr"
)

func TestGetPVCUsageRequiresScope(t *testing.T) {
	for path, want := range map[string]int{
		"/1/shop/data": http.StatusForbidden,
		"/1/*/data":    http.StatusBadRequest,
		"/0/shop/data": http.StatusBadRequest,
	} {
		w := httptest.NewRecorder()
		router := gin.New()
		router.GET("/:id/:ns/:name", (&Handler{}).GetPVCUsage)
		router.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != want {
			t.Errorf("%s: status %d, want %d", path, w.Code, want)
		}
	}
}

func TestClaimUsageScopedAndMinimal(t *testing.T) {
	claim := &core.PersistentVolumeClaim{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: "data", UID: "claim-uid"}}
	pod := &core.Pod{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: "web-pod"}}
	pod.Status.Phase = core.PodRunning
	pod.Status.Conditions = []core.PodCondition{{Type: core.PodReady, Status: core.ConditionTrue}}
	pod.Spec.Volumes = []core.Volume{
		{Name: "write", VolumeSource: core.VolumeSource{PersistentVolumeClaim: &core.PersistentVolumeClaimVolumeSource{ClaimName: "data"}}},
		{Name: "read", VolumeSource: core.VolumeSource{PersistentVolumeClaim: &core.PersistentVolumeClaimVolumeSource{ClaimName: "data", ReadOnly: true}}},
		{Name: "other", VolumeSource: core.VolumeSource{PersistentVolumeClaim: &core.PersistentVolumeClaimVolumeSource{ClaimName: "private-other"}}},
	}
	pod.Spec.InitContainers = []core.Container{
		{Name: "init", VolumeMounts: []core.VolumeMount{{Name: "write", MountPath: "/init", ReadOnly: true}}},
	}
	pod.Spec.Containers = []core.Container{{
		Name: "server", Image: "private-image", Env: []core.EnvVar{{Name: "KEY", Value: "private-value"}},
		VolumeMounts: []core.VolumeMount{
			{Name: "read", MountPath: "/input"},
			{Name: "write", MountPath: "/output"},
			{Name: "other", MountPath: "/private-path"},
		},
	}}
	pod.Spec.EphemeralContainers = []core.EphemeralContainer{{EphemeralContainerCommon: core.EphemeralContainerCommon{
		Name: "debug", VolumeMounts: []core.VolumeMount{{Name: "write", MountPath: "/inspect", ReadOnly: true}},
	}}}
	otherNS := pod.DeepCopy()
	otherNS.Namespace, otherNS.Name = "other", "private-pod"
	otherClaim := pod.DeepCopy()
	otherClaim.Name = "private-same-namespace"
	otherClaim.Spec.Volumes = otherClaim.Spec.Volumes[2:]
	deployment := &apps.Deployment{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: "paused"}}
	deployment.Spec.Replicas = ptr.To(int32(0))
	deployment.Spec.Template.Spec = pod.Spec
	job := &batch.Job{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: "private-job"}}
	job.Spec.Template.Spec = pod.Spec
	client := fake.NewSimpleClientset(pod, otherNS, otherClaim, deployment, job)
	usage := collectClaimUsage(context.Background(), client, claim, func(resource string) bool {
		return resource == "pods" || resource == "deployments"
	})
	if usage.Complete || usage.UID != string(claim.UID) || len(usage.References) != 2 {
		t.Fatalf("unexpected result: %+v", usage)
	}
	for _, action := range client.Actions() {
		resource := action.GetResource().Resource
		if action.GetNamespace() != "shop" || action.GetVerb() != "list" || (resource != "pods" && resource != "deployments") {
			t.Fatalf("unscoped call: %v", action)
		}
	}
	refs := map[string]claimReference{}
	for _, item := range usage.References {
		refs[item.Kind] = item
	}
	if refs["Deployment"].Status != "Stopped" || refs["Pod"].Status != "Running" {
		t.Fatalf("missing paused application or existing instance: %+v", refs)
	}
	want := map[string]bool{"/input": true, "/output": false, "/init": true, "/inspect": true}
	if len(refs["Pod"].Mounts) != len(want) {
		t.Fatalf("unexpected mounts: %+v", refs["Pod"].Mounts)
	}
	for _, mount := range refs["Pod"].Mounts {
		if readOnly, ok := want[mount.Path]; !ok || readOnly != mount.ReadOnly {
			t.Fatalf("unexpected access: %+v", mount)
		}
		delete(want, mount.Path)
	}
	payload, err := json.Marshal(usage)
	if err != nil || strings.Contains(string(payload), "private-") {
		t.Fatal("response contains unrelated resources or workload configuration")
	}
}

func TestClaimUsageRetainedStatefulSet(t *testing.T) {
	sts := &apps.StatefulSet{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: "db"}}
	sts.Spec.Replicas = ptr.To(int32(0))
	sts.Spec.VolumeClaimTemplates = []core.PersistentVolumeClaim{{ObjectMeta: meta.ObjectMeta{Name: "data"}}}
	sts.Spec.Template.Spec.Containers = []core.Container{{
		Name: "db", VolumeMounts: []core.VolumeMount{{Name: "data", MountPath: "/data"}},
	}}
	client := fake.NewSimpleClientset(sts)
	for _, name := range []string{"data-db-12", "data-db-old", "data-db-01", "data-other-0"} {
		claim := &core.PersistentVolumeClaim{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: name}}
		usage := collectClaimUsage(context.Background(), client, claim, func(string) bool { return true })
		if !usage.Complete || usage.References == nil {
			t.Fatalf("incomplete result for %s", name)
		}
		if name != "data-db-12" {
			if len(usage.References) != 0 {
				t.Fatalf("false template match for %s", name)
			}
			continue
		}
		if len(usage.References) != 1 || !usage.References[0].ByName || usage.References[0].Status != "Stopped" ||
			len(usage.References[0].Mounts) != 1 || usage.References[0].Mounts[0].Path != "/data" {
			t.Fatalf("missing retained claim: %+v", usage)
		}
	}
}

func TestClaimUsageUnavailableLists(t *testing.T) {
	claim := &core.PersistentVolumeClaim{ObjectMeta: meta.ObjectMeta{Namespace: "shop", Name: "data"}}
	client := fake.NewSimpleClientset()
	usage := collectClaimUsage(context.Background(), client, claim, func(string) bool { return false })
	if usage.Complete || len(usage.References) > 0 || len(client.Actions()) > 0 {
		t.Fatal("denied resources must not be queried")
	}
	client.PrependReactor("list", "pods", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("cluster unavailable")
	})
	usage = collectClaimUsage(context.Background(), client, claim, func(string) bool { return true })
	if usage.Complete || len(usage.References) > 0 {
		t.Fatal("a failed list must not be treated as a confirmed empty result")
	}
}
