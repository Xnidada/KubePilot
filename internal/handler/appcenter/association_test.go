package appcenter

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	discovery "k8s.io/api/discovery/v1"
	network "k8s.io/api/networking/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	kt "k8s.io/client-go/testing"
	"k8s.io/utils/ptr"
)

func TestOnlyOwnReadyEndpointsAndLocalNodes(t *testing.T) {
	b, _ := sample().build("test")
	d, s := b.deployment, b.service
	d.UID, s.UID = "app", "svc"
	s.Labels[ownedBy] = "app"
	s.Spec.ExternalTrafficPolicy = core.ServiceExternalTrafficPolicyLocal
	s.Spec.Ports[0].NodePort = 31000
	owned := func(uid types.UID) []meta.OwnerReference {
		return []meta.OwnerReference{{Controller: ptr.To(true), UID: uid}}
	}
	rs := &apps.ReplicaSet{ObjectMeta: meta.ObjectMeta{Name: "version", Namespace: "test", UID: "rs", Labels: d.Spec.Template.Labels, OwnerReferences: owned(d.UID)}}
	pod := func(name string, owner types.UID, ready core.ConditionStatus) *core.Pod {
		return &core.Pod{
			ObjectMeta: meta.ObjectMeta{Name: name, UID: types.UID(name), Namespace: "test", Labels: d.Spec.Template.Labels, OwnerReferences: owned(owner)},
			Spec:       core.PodSpec{NodeName: "b"},
			Status:     core.PodStatus{Phase: core.PodRunning, Conditions: []core.PodCondition{{Type: core.PodReady, Status: ready}}},
		}
	}
	node := func(name, ip string) *core.Node {
		return &core.Node{ObjectMeta: meta.ObjectMeta{Name: name}, Status: core.NodeStatus{
			Conditions: []core.NodeCondition{{Type: core.NodeReady, Status: core.ConditionTrue}},
			Addresses:  []core.NodeAddress{{Type: core.NodeInternalIP, Address: ip}},
		}}
	}
	endpoint := func(name string) discovery.Endpoint {
		return discovery.Endpoint{Addresses: []string{"192.0.2.20"}, TargetRef: &core.ObjectReference{Kind: "Pod", Namespace: "test", Name: name, UID: types.UID(name)}, Conditions: discovery.EndpointConditions{Ready: ptr.To(true)}}
	}
	terminating := endpoint("ending")
	terminating.Conditions.Terminating = ptr.To(true)
	slice := &discovery.EndpointSlice{
		ObjectMeta: meta.ObjectMeta{Name: "current", Namespace: "test", Labels: map[string]string{discovery.LabelServiceName: s.Name}, OwnerReferences: owned(s.UID)},
		Endpoints:  []discovery.Endpoint{endpoint("mine"), endpoint("theirs"), endpoint("unready"), terminating},
	}
	duplicate := slice.DeepCopy()
	duplicate.Name = "ipv6"
	duplicate.Endpoints[0].Addresses = []string{"2001:db8::1"}
	old := slice.DeepCopy()
	old.Name = "obsolete"
	old.OwnerReferences = owned("previous-service")
	old.Endpoints = []discovery.Endpoint{endpoint("stale")}
	r, _ := testRequest(d, s, rs, node("a", "192.0.2.1"), node("b", "192.0.2.2"),
		pod("mine", "rs", core.ConditionTrue), pod("stale", "rs", core.ConditionTrue), pod("theirs", "other", core.ConditionTrue),
		pod("unready", "rs", core.ConditionFalse), pod("ending", "rs", core.ConditionTrue), slice, duplicate, old)
	w := call(r.detail, nil)
	type result struct {
		Data struct {
			Services []struct {
				Endpoints *int
				Ports     []struct{ External string }
			}
		}
	}
	var got result
	if json.Unmarshal(w.Body.Bytes(), &got) != nil || len(got.Data.Services) != 1 || ptr.Deref(got.Data.Services[0].Endpoints, -1) != 1 ||
		len(got.Data.Services[0].Ports) != 1 || got.Data.Services[0].Ports[0].External != "192.0.2.2:31000" {
		t.Fatal(w.Body)
	}
	r.allowed = func(res, action, ns string) bool { return res != "replicasets" }
	w = call(r.detail, nil)
	var restricted result
	if json.Unmarshal(w.Body.Bytes(), &restricted) != nil || len(restricted.Data.Services) != 1 || restricted.Data.Services[0].Endpoints != nil ||
		len(restricted.Data.Services[0].Ports) != 1 || restricted.Data.Services[0].Ports[0].External != "" {
		t.Fatalf("unverified endpoints reported as local: %s", w.Body)
	}
}

func TestNetworkAndScalePreconditions(t *testing.T) {
	b, _ := sample().build("test")
	d, s := b.deployment, b.service
	d.UID, d.Generation = "app", 7
	s.UID, s.ResourceVersion, s.Labels[ownedBy] = "svc", "42", "app"
	ic := &network.IngressClass{ObjectMeta: meta.ObjectMeta{Name: "web"}}
	r, k := testRequest(d, s, ic)
	for _, body := range []gin.H{
		{"uid": "app", "generation": 6, "access": "internal", "switchUID": "svc", "port": 80},
		{"uid": "app", "generation": 7, "serviceVersion": "41", "access": "internal", "switchUID": "svc", "port": 80},
		{"uid": "app", "generation": 7, "serviceUID": "different", "service": "shop", "domain": "shop.example.org", "ingressClass": "web", "port": 80},
	} {
		if w := call(r.network, body); w.Code != 409 {
			t.Fatal(w.Body)
		}
	}
	if w := call(r.autoscale, gin.H{"uid": "app", "generation": 6, "min": 1, "max": 3, "cpu": 60}); w.Code != 409 {
		t.Fatal(w.Body)
	}
	for _, a := range k.Actions() {
		if a.GetVerb() == "update" || a.GetVerb() == "create" {
			t.Fatal("stale configuration wrote to cluster")
		}
	}
	body := gin.H{"uid": "app", "generation": 7, "serviceUID": "svc", "serviceVersion": "42", "service": "shop", "domain": "shop.example.org", "ingressClass": "web", "port": 81}
	if w := call(r.network, body); w.Code != 400 {
		t.Fatal("stale port silently redirected")
	}
	body["port"] = 80
	if w := call(r.network, body); w.Code != 200 {
		t.Fatal(w.Body)
	}
	ing, err := k.NetworkingV1().Ingresses("test").Get(r.ctx, "shop", meta.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	services := map[string]*core.Service{"shop": s}
	backend := ing.Spec.Rules[0].HTTP.Paths[0].Backend.Service
	backend.Port = network.ServiceBackendPort{Name: "main"}
	if !ingressPortValid(ing, "shop.example.org", services) {
		t.Fatal("named TCP port missing")
	}
	backend.Port = network.ServiceBackendPort{Number: 81}
	if ingressPortValid(ing, "shop.example.org", services) {
		t.Fatal("stale backend still valid")
	}
	backend.Port.Number = 80
	s.Spec.Ports[0].Protocol = core.ProtocolUDP
	if ingressPortValid(ing, "shop.example.org", services) {
		t.Fatal("non-TCP backend accepted")
	}
	s.Spec.Selector = map[string]string{managedBy: "kubepilot"}
	if !matches(d, s) || managedService(d, s) {
		t.Fatal("a shared selector should not permit editing or deleting the service")
	}
	d.DeletionTimestamp = ptr.To(meta.Now())
	r, _ = testRequest(d)
	if w := call(r.autoscale, gin.H{"uid": "app", "min": 1, "max": 3, "cpu": 60}); w.Code != 409 {
		t.Fatal("terminating target accepted")
	}
}

func TestUninstallPreservesRepointedIngress(t *testing.T) {
	in := sample()
	b, _ := in.build("test")
	d := b.deployment
	d.UID, d.Generation = "app", 2
	in.Domain, in.IngressClass = "shop.example.org", "web"
	r, _ := testRequest(&network.IngressClass{ObjectMeta: meta.ObjectMeta{Name: "web"}})
	ing, err := r.ingress(in, b.service, "app")
	if err != nil {
		t.Fatal(err)
	}
	ing.UID = "route"
	ing.Spec.Rules[0].HTTP.Paths[0].Backend.Service.Name = "other"
	other := &core.Service{ObjectMeta: metadata("test", "other"), Spec: core.ServiceSpec{Selector: map[string]string{"app": "other"}}}
	r, k := testRequest(d, ing, other)
	body := gin.H{"uid": "app", "generation": 2, "confirm": "test/shop", "related": []string{"ingresses/shop/route"}}
	if w := call(r.remove, body); w.Code != 409 {
		t.Fatal("old removal scope was accepted")
	}
	body["related"] = []string{}
	if w := call(r.remove, body); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if _, err := k.NetworkingV1().Ingresses("test").Get(r.ctx, "shop", meta.GetOptions{}); err != nil {
		t.Fatal("unrelated route was removed")
	}
}

func TestStorageAndScalingStayExclusive(t *testing.T) {
	in := sample()
	b, _ := in.build("test")
	d := b.deployment
	d.UID, d.Generation = "app", 1
	hpa, _ := (scalePolicy{Min: 1, Max: 3, CPU: 60}).build("test", d.Name)
	hpa.Name = "managed-elsewhere"
	v := &core.PersistentVolumeClaim{ObjectMeta: meta.ObjectMeta{Name: "data", Namespace: "test", UID: "vol"}}
	r, _ := testRequest(d, hpa, v)
	body := gin.H{"uid": "app", "generation": 1, "container": d.Name, "storage": storage{Existing: "data", Mount: "/data"}}
	if w := call(r.change, body); w.Code != 409 {
		t.Fatal(w.Body)
	}
	r, _ = testRequest(hpa, v)
	in.Storage = &storage{Existing: "data", Mount: "/data"}
	if w := call(r.preview, in); w.Code != 409 {
		t.Fatal(w.Body)
	}
	d.Spec.Template.Spec.Containers[0].VolumeMounts = []core.VolumeMount{{Name: "config", MountPath: "/data/settings"}}
	r, _ = testRequest(d, v)
	if w := call(r.change, body); w.Code != 400 || !strings.Contains(w.Body.String(), "重叠") {
		t.Fatal(w.Body)
	}
}

func TestDatabaseTemplateLayoutsAndInputs(t *testing.T) {
	for _, id := range []string{"postgres", "mysql"} {
		t.Run(id, func(t *testing.T) {
			item := catalogEntry(id)
			in := sample()
			in.Template, in.Access, in.Port, in.Image = id, "internal", item.Port, item.Image
			in.Storage = &storage{Size: 2, Mount: item.Mount}
			for _, f := range item.Inputs {
				value := f.Value
				if f.Secret {
					value = "example-only"
				}
				in.Env = append(in.Env, envInput{Name: f.Name, Value: value, Secret: f.Secret})
			}
			b, err := in.build("test")
			if err != nil {
				t.Fatal(err)
			}
			mount := b.deployment.Spec.Template.Spec.Containers[0].VolumeMounts[0]
			if mount.SubPath == "" || b.claim.Annotations[dataLayout] != mount.SubPath {
				t.Fatal("missing filesystem subdirectory")
			}
			b.claim.UID = "retained"
			in.Storage = &storage{Existing: b.claim.Name, Mount: item.Mount, UID: "retained"}
			for _, sub := range []string{mount.SubPath, ""} {
				b.claim.Annotations[dataLayout] = sub
				r, k := testRequest(b.claim)
				var observed *apps.Deployment
				k.PrependReactor("create", "*", func(a kt.Action) (bool, runtime.Object, error) {
					create := a.(kt.CreateActionImpl)
					if d, ok := create.GetObject().(*apps.Deployment); ok {
						observed = d
					}
					return true, create.GetObject(), nil
				})
				if w := call(r.preview, in); w.Code != 200 || observed == nil || observed.Spec.Template.Spec.Containers[0].VolumeMounts[0].SubPath != sub {
					t.Fatalf("did not preserve original data layout %q: %s", sub, w.Body)
				}
			}
			if id == "mysql" {
				for i := range in.Env {
					if in.Env[i].Name == "MYSQL_USER" {
						in.Env[i].Value = "root"
					}
				}
				if _, err := in.build("test"); err == nil {
					t.Fatal("mysql application user may not be root")
				}
			}
		})
	}
}
