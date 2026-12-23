package appcenter

import (
	"context"
	"encoding/json"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	network "k8s.io/api/networking/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	kt "k8s.io/client-go/testing"
	"k8s.io/utils/ptr"
)

func sample() install {
	return install{Name: "shop", Image: "nginx:stable-alpine", Port: 80, Replicas: 1, Access: "node", Resources: capacity{CPU: 500, Memory: 512}}
}

func TestCatalogBuild(t *testing.T) {
	seen := map[string]bool{}
	for _, item := range Catalog {
		t.Run(item.ID, func(t *testing.T) {
			if seen[item.ID] {
				t.Fatal("duplicate ID")
			}
			seen[item.ID] = true
			in := sample()
			in.Template = item.ID
			in.Image = item.Image
			in.Port = item.Port
			in.Access = "internal"
			in.Resources.Memory = item.Memory
			if item.Mount != "" {
				in.Storage = &storage{Mount: item.Mount, Size: 1}
			}
			for _, field := range item.Inputs {
				v := field.Value
				if field.Secret {
					v = "example-test-value"
				}
				in.Env = append(in.Env, envInput{Name: field.Name, Value: v, Secret: field.Secret})
			}
			b, err := in.build("test")
			if err != nil {
				t.Fatal(err)
			}
			d := b.deployment
			if in.Storage != nil && (b.claim == nil || d.Spec.Strategy.Type != apps.RecreateDeploymentStrategyType || d.Spec.Template.Spec.Containers[0].VolumeMounts[0].MountPath != item.Mount) {
				t.Fatal("missing data mount")
			}
			if !matches(d, b.service) || b.service.Spec.Ports[0].TargetPort.IntVal != in.Port {
				t.Fatal("unroutable service")
			}
			raw, _ := json.Marshal(d)
			if strings.Contains(string(raw), "example-test-value") {
				t.Fatal("secret material in template")
			}
			if item.Internal {
				in.Access = "node"
				if _, err = in.build("test"); err == nil {
					t.Fatal("network restriction not enforced")
				}
			}
		})
	}
}

func TestValidate(t *testing.T) {
	for _, change := range []func(*install){
		func(in *install) { in.Name = "bad name" }, func(in *install) { in.Port = 99999 },
		func(in *install) { in.Env = []envInput{{Name: "A"}, {Name: "A"}} },
		func(in *install) { in.Resources.CPU = -1 }, func(in *install) { in.Image = "https://foo.net/test" },
		func(in *install) { in.Storage = &storage{Size: 1, Mount: "/etc/.."} },
		func(in *install) { in.Storage = &storage{Size: 1, Mount: "/data"}; in.Replicas = 2 },
		func(in *install) { in.Scale = &scalePolicy{Min: 1, Max: 1, CPU: 70} },
		func(in *install) {
			in.Template = "redis"
			in.Port = 6379
			in.Storage = &storage{Mount: "/data", Size: 1}
			in.Access = "internal"
		},
	} {
		in := sample()
		change(&in)
		if _, err := in.build("test"); err == nil {
			t.Fatalf("invalid input accepted: %v", in)
		}
	}
}

func testRequest(objects ...runtime.Object) (*request, *fake.Clientset) {
	client := fake.NewSimpleClientset(objects...)
	return &request{ctx: context.Background(), ns: "test", name: "shop", client: client, catalog: true, allowed: func(string, string, string) bool { return true }}, client
}
func call(f func(*gin.Context), v any) *httptest.ResponseRecorder {
	b, _ := json.Marshal(v)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("POST", "/", strings.NewReader(string(b)))
	f(c)
	return w
}

func TestPermissionAndPreflight(t *testing.T) {
	r, k := testRequest()
	r.allowed = func(res, action, ns string) bool { return ns == "test" && res != "services" }
	if w := call(r.deploy, sample()); w.Code != 403 || len(k.Actions()) != 0 {
		t.Fatalf("partial writes without grants: %s", w.Body)
	}
	r, k = testRequest()
	k.PrependReactor("create", "*", func(a kt.Action) (bool, runtime.Object, error) {
		c := a.(kt.CreateActionImpl)
		if len(c.GetCreateOptions().DryRun) == 0 {
			t.Fatal("wrote before all preflight checks")
		}
		if a.GetResource().Resource == "services" {
			return true, nil, apierrors.NewAlreadyExists(core.Resource("services"), "shop")
		}
		return true, c.GetObject(), nil
	})
	if w := call(r.deploy, sample()); w.Code != 409 {
		t.Fatal(w.Body)
	}
}

func TestPartialFailureNeverClaimsSuccess(t *testing.T) {
	r, k := testRequest()
	k.PrependReactor("create", "*", func(a kt.Action) (bool, runtime.Object, error) {
		c := a.(kt.CreateActionImpl)
		if len(c.GetCreateOptions().DryRun) > 0 {
			return true, c.GetObject(), nil
		}
		if d, ok := c.GetObject().(*apps.Deployment); ok {
			d.UID = "a"
			return true, d, nil
		}
		return true, nil, errors.New("private-value")
	})
	w := call(r.deploy, sample())
	if !strings.Contains(w.Body.String(), `"partial":true`) || strings.Contains(w.Body.String(), "private-value") || !strings.Contains(w.Body.String(), `"uid":"a"`) {
		t.Fatal(w.Body)
	}
}

func TestUninstallOwnershipAndRetention(t *testing.T) {
	b, _ := sample().build("test")
	d := b.deployment
	d.UID = "abc"
	d.Generation = 2
	s := b.service
	s.UID = "service"
	s.Labels[ownedBy] = "abc"
	ing := &network.Ingress{ObjectMeta: metadata("test", "shop")}
	ing.Labels[ownedBy] = "previous"
	data := &core.PersistentVolumeClaim{ObjectMeta: metadata("test", "shop-data")}
	r, k := testRequest(d, s, ing, data)
	in := gin.H{"confirm": "test/shop", "generation": 2, "uid": "abc"}
	if w := call(r.remove, in); w.Code != 409 {
		t.Fatal("must display exact scope")
	}
	in["related"] = []string{"services/shop/service"}
	if w := call(r.remove, in); w.Code != 200 {
		t.Fatal(w.Body)
	}
	deleted := []string{}
	for _, a := range k.Actions() {
		if a.GetVerb() == "delete" {
			deleted = append(deleted, a.GetResource().Resource)
		}
	}
	if strings.Join(deleted, ",") != "services,deployments" {
		t.Fatal(deleted)
	}
}
func TestChangePreservesUnrelatedFields(t *testing.T) {
	b, _ := sample().build("test")
	d := b.deployment
	d.UID = "abc"
	d.Generation = 2
	d.Spec.Template.Spec.Containers = append(d.Spec.Template.Spec.Containers, core.Container{Name: "sidecar", Image: "keep"})
	r, k := testRequest(d)
	body := gin.H{"uid": "abc", "generation": 1, "container": "shop", "image": "nginx:alpine"}
	if w := call(r.change, body); w.Code != 409 {
		t.Fatal("expected stale edit rejection")
	}
	body["generation"] = 2
	if w := call(r.change, body); w.Code != 200 {
		t.Fatal(w.Body)
	}
	got, _ := k.AppsV1().Deployments("test").Get(r.ctx, "shop", meta.GetOptions{})
	cts := got.Spec.Template.Spec.Containers
	if len(cts) != 2 || cts[0].Image != "nginx:alpine" || cts[0].ReadinessProbe == nil || cts[1].Image != "keep" {
		t.Fatal("lost unrelated config")
	}
}

func TestRestrictedDetail(t *testing.T) {
	b, _ := sample().build("test")
	d := b.deployment
	d.Spec.Template.Spec.Containers[0].Env = []core.EnvVar{{Name: "TOKEN", Value: "private-value"}}
	r, k := testRequest(d)
	r.allowed = func(res, action, ns string) bool { return res == "deployments" }
	w := call(r.detail, nil)
	if w.Code != 200 || strings.Contains(w.Body.String(), "private-value") || len(k.Actions()) != 1 {
		t.Fatalf("unexpected detail %s", w.Body)
	}
}

func TestDomainAndEndpointReferences(t *testing.T) {
	b, _ := sample().build("test")
	d := b.deployment
	d.UID = "abc"
	r, _ := testRequest(d, b.service, &network.IngressClass{ObjectMeta: meta.ObjectMeta{Name: "web"}})
	in := sample()
	in.Domain = "shop.example.org"
	in.IngressClass = "web"
	ing, err := r.ingress(in, b.service, "abc")
	if err != nil {
		t.Fatal(err)
	}
	if len(ingressHosts(ing, map[string]bool{"shop": true})) != 1 || len(ingressHosts(ing, map[string]bool{"other": true})) != 0 {
		t.Fatal("wrong service association")
	}
	if !belongs(d, ing) || ing.Spec.Rules[0].HTTP.Paths[0].Backend.Service.Port.Number != 80 {
		t.Fatal("wrong ownership or port")
	}
	if validHost("http://example.org") || validHost("127.0.0.1") {
		t.Fatal("invalid domain")
	}
}

func TestOnlyOwnedPods(t *testing.T) {
	b, _ := sample().build("test")
	d := b.deployment
	d.UID = "app"
	rs := &apps.ReplicaSet{ObjectMeta: meta.ObjectMeta{Name: "owned", Namespace: "test", UID: "rs", Labels: d.Spec.Template.Labels, OwnerReferences: []meta.OwnerReference{{Controller: ptr.To(true), UID: d.UID}}}}
	pod := &core.Pod{ObjectMeta: meta.ObjectMeta{Name: "mine", Namespace: "test", Labels: d.Spec.Template.Labels, OwnerReferences: []meta.OwnerReference{{Controller: ptr.To(true), UID: rs.UID}}}}
	unrelated := pod.DeepCopy()
	unrelated.Name = "other"
	unrelated.OwnerReferences[0].UID = "other-rs"
	r, _ := testRequest(d, rs, pod, unrelated)
	w := call(r.detail, nil)
	if !strings.Contains(w.Body.String(), "mine") || strings.Contains(w.Body.String(), "other") {
		t.Fatal(w.Body)
	}
}
