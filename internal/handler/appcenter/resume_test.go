package appcenter

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	network "k8s.io/api/networking/v1"
	storageapi "k8s.io/api/storage/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	kt "k8s.io/client-go/testing"
)

type continuation struct {
	install
	Resume *resumeHandle `json:"resume"`
}

func interrupted(t *testing.T, at string) (*request, *fake.Clientset, continuation) {
	t.Helper()
	in := sample()
	in.Env = []envInput{{Name: "TOKEN", Secret: true, Value: "test-only-not-for-display"}}
	in.Storage = &storage{Mount: "/data", Class: "fast", Size: 1}
	if at == "ingresses" || at == "horizontalpodautoscalers" {
		in.Storage = nil
		in.Access, in.Domain, in.IngressClass = "domain", "shop.example.org", "web"
		in.Scale = &scalePolicy{Min: 1, Max: 3, CPU: 60}
	}
	r, k := testRequest(&storageapi.StorageClass{ObjectMeta: meta.ObjectMeta{Name: "fast"}}, &network.IngressClass{ObjectMeta: meta.ObjectMeta{Name: "web"}})
	k.PrependReactor("create", "*", func(a kt.Action) (bool, runtime.Object, error) {
		create := a.(kt.CreateActionImpl)
		obj := create.GetObject()
		if len(create.GetCreateOptions().DryRun) > 0 {
			return true, obj, nil
		}
		if at == a.GetResource().Resource {
			at = ""
			return true, nil, errors.New("test-only-not-for-display")
		}
		m := obj.(meta.Object)
		m.SetUID(types.UID("uid-" + a.GetResource().Resource))
		m.SetGeneration(1)
		return false, nil, nil
	})
	w := call(r.deploy, in)
	var result struct {
		Data struct {
			Partial bool
			Resume  *resumeHandle
		}
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || !result.Data.Partial ||
		result.Data.Resume == nil || result.Data.Resume.Token == "" || strings.Contains(w.Body.String(), in.Env[0].Value) {
		t.Fatalf("expected resumable partial deployment without secret material: %s", w.Body)
	}
	k.ClearActions()
	return r, k, continuation{in, result.Data.Resume}
}

func TestResumeOnlyPendingSteps(t *testing.T) {
	for _, stage := range []string{"secrets", "deployments", "services", "ingresses", "horizontalpodautoscalers"} {
		t.Run(stage, func(t *testing.T) {
			r, k, in := interrupted(t, stage)
			changed := in
			changed.Port++
			if w := call(r.deploy, changed); w.Code != 409 || len(k.Actions()) != 0 {
				t.Fatal("changed application accepted")
			}
			if w := call(r.deploy, in); w.Code != 201 || strings.Contains(w.Body.String(), in.Env[0].Value) {
				t.Fatal(w.Body)
			}
			var writes []string
			for _, a := range k.Actions() {
				if create, ok := a.(kt.CreateActionImpl); ok && len(create.GetCreateOptions().DryRun) == 0 {
					writes = append(writes, a.GetResource().Resource)
				}
			}
			want := map[string]string{
				"secrets": "secrets,deployments,services", "deployments": "deployments,services", "services": "services",
				"ingresses": "ingresses,horizontalpodautoscalers", "horizontalpodautoscalers": "horizontalpodautoscalers",
			}[stage]
			if strings.Join(writes, ",") != want {
				t.Fatalf("unexpected writes %v", writes)
			}
			d, err := k.AppsV1().Deployments(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
			if err != nil {
				t.Fatal(err)
			}
			s, err := k.CoreV1().Services(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
			if err != nil || !managedService(d, s) {
				t.Fatal("service lost original selector or deployment UID")
			}
			if in.Scale != nil {
				h, err := k.AutoscalingV2().HorizontalPodAutoscalers(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
				if err != nil || !belongs(d, h) || !targets(h.Spec.ScaleTargetRef, d.Name) {
					t.Fatal("autoscaling policy lost deployment association")
				}
				ing, err := k.NetworkingV1().Ingresses(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
				if err != nil || !managedIngress(d, ing) {
					t.Fatal("domain lost deployment association")
				}
			}
			ref := d.Spec.Template.Spec.Containers[0].Env[0].ValueFrom.SecretKeyRef
			secrets, err := k.CoreV1().Secrets(r.ns).List(r.ctx, meta.ListOptions{})
			if err != nil || len(secrets.Items) != 1 || ref.Name != secrets.Items[0].Name {
				t.Fatal("immutable secret not reused")
			}
			k.ClearActions()
			if w := call(r.deploy, in); w.Code != 409 || len(k.Actions()) != 0 {
				t.Fatal("consumed continuation was replayed")
			}
		})
	}
}

func TestResumeRejectsReplacementAndLostGrants(t *testing.T) {
	for _, kind := range []string{"claim", "secret", "deployment", "permission", "expiry", "namespace"} {
		t.Run(kind, func(t *testing.T) {
			r, k, in := interrupted(t, "services")
			switch kind {
			case "claim":
				v, _ := k.CoreV1().PersistentVolumeClaims(r.ns).Get(r.ctx, in.Name+"-data", meta.GetOptions{})
				v.UID = "replacement"
				_, _ = k.CoreV1().PersistentVolumeClaims(r.ns).Update(r.ctx, v, meta.UpdateOptions{})
			case "secret":
				secrets, _ := k.CoreV1().Secrets(r.ns).List(r.ctx, meta.ListOptions{})
				s := secrets.Items[0]
				s.UID = "replacement"
				_, _ = k.CoreV1().Secrets(r.ns).Update(r.ctx, &s, meta.UpdateOptions{})
			case "deployment":
				d, _ := k.AppsV1().Deployments(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
				d.Generation++
				_, _ = k.AppsV1().Deployments(r.ns).Update(r.ctx, d, meta.UpdateOptions{})
			case "permission":
				r.allowed = func(res, action, ns string) bool { return res != "secrets" || action != "view" }
			case "expiry":
				tickets.Lock()
				v := tickets.pending[in.Resume.Token]
				v.expires = time.Now().Add(-time.Minute)
				tickets.pending[in.Resume.Token] = v
				tickets.Unlock()
			case "namespace":
				r.ns = "another"
			}
			k.ClearActions()
			if w := call(r.deploy, in); w.Code < 400 || strings.Contains(w.Body.String(), in.Env[0].Value) {
				t.Fatal(w.Body)
			}
			for _, a := range k.Actions() {
				if a.GetVerb() == "create" || (kind == "permission" && a.GetResource().Resource == "secrets") {
					t.Fatalf("unexpected action %s %s", a.GetVerb(), a.GetResource().Resource)
				}
			}
		})
	}
}

func TestResumeBindsUserClusterAndInput(t *testing.T) {
	r, _, in := interrupted(t, "services")
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Set("user_id", uint(42))
	if _, ok := r.recall(c, in.install, in.Resume, false); ok {
		t.Fatal("cross-user retry")
	}
	c.Set("user_id", uint(0))
	c.Params = gin.Params{{Key: "id", Value: "2"}}
	if _, ok := r.recall(c, in.install, in.Resume, false); ok {
		t.Fatal("cross-cluster retry")
	}
	c.Params = nil
	in.Env[0].Value = "different"
	if _, ok := r.recall(c, in.install, in.Resume, false); ok {
		t.Fatal("changed sensitive input")
	}
}

func TestPausedWorkloadBlocksReattachment(t *testing.T) {
	initial := sample()
	initial.Storage = &storage{Mount: "/data", Existing: "retained"}
	b, _ := initial.build("test")
	*b.deployment.Spec.Replicas = 0
	claim := &core.PersistentVolumeClaim{ObjectMeta: meta.ObjectMeta{Name: "retained", Namespace: "test", UID: "v1"}}
	r, _ := testRequest(claim, b.deployment)
	initial.Name = "another"
	if w := call(r.preview, initial); w.Code != 400 || !strings.Contains(w.Body.String(), "引用") {
		t.Fatal(w.Body)
	}
	r, _ = testRequest(claim)
	initial.Storage.UID = "previous"
	if w := call(r.preview, initial); w.Code != 400 {
		t.Fatal("replaced volume selected")
	}
	initial.Storage.UID = "v1"
	r, k := testRequest(claim)
	k.PrependReactor("list", "deployments", func(kt.Action) (bool, runtime.Object, error) {
		return true, &apps.DeploymentList{}, errors.New("unavailable")
	})
	if w := call(r.preview, initial); w.Code != 400 || !strings.Contains(w.Body.String(), "无法核实") {
		t.Fatal(w.Body)
	}
}
