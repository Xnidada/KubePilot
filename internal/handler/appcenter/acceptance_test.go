package appcenter

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/kubepilot/kubepilot/internal/k8s"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/clientcmd"
)

// Opt-in integration check for a disposable namespace only. Kubernetes resources
// must be absent initially. Do not fall back to another namespace or context.
func acceptanceCluster(t *testing.T) (context.Context, kubernetes.Interface, string, net.IP) {
	t.Helper()
	ns := os.Getenv("KUBEPILOT_TEST_NAMESPACE")
	uid := os.Getenv("KUBEPILOT_TEST_NAMESPACE_UID")
	ip := net.ParseIP(os.Getenv("KUBEPILOT_TEST_NODE_IP"))
	if ns == "" {
		t.Skip("requires a disposable Kubernetes namespace")
	}
	if !strings.HasPrefix(ns, "kp-accept-") || uid == "" || ip == nil || !ip.IsPrivate() {
		t.Fatal("an isolated namespace, UID and private node IP are required")
	}
	cfg, err := clientcmd.NewNonInteractiveDeferredLoadingClientConfig(clientcmd.NewDefaultClientConfigLoadingRules(), &clientcmd.ConfigOverrides{}).ClientConfig()
	if err != nil {
		t.Fatal("load current Kubernetes context")
	}
	k, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		t.Fatal("construct cluster client")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	t.Cleanup(cancel)
	space, err := k.CoreV1().Namespaces().Get(ctx, ns, meta.GetOptions{})
	if err != nil || string(space.UID) != uid || space.Labels["kubepilot.io/purpose"] != "acceptance" {
		t.Fatal("test namespace not verified")
	}
	return ctx, k, ns, ip
}

func TestApplicationLifecycleOnCluster(t *testing.T) {
	ctx, k, ns, ip := acceptanceCluster(t)
	name := "kp-lifecycle-" + time.Now().UTC().Format("150405")
	if _, err := k.AppsV1().Deployments(ns).Get(ctx, name, meta.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatal("requires a fresh application name")
	}
	r := &request{client: k, ns: ns, name: name, catalog: true, ctx: ctx, allowed: func(_, _, namespace string) bool { return namespace == ns || namespace == "*" }}
	in := sample()
	in.Template = "nginx"
	in.Name = name
	in.Image = "nginx:1.25.4"
	in.Resources = capacity{CPU: 200, Memory: 128}
	in.Storage = &storage{Mount: "/usr/share/nginx/html", Size: 1}
	in.Env = []envInput{{Name: "KP_TEST", Value: "temporary", Secret: true}}
	if w := call(r.preview, in); w.Code != 200 {
		t.Fatal(w.Body)
	}
	if _, err := k.CoreV1().PersistentVolumeClaims(ns).Get(ctx, name+"-data", meta.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatal("preview persisted a volume")
	}
	if w := call(r.deploy, in); w.Code != 201 {
		t.Fatal(w.Body)
	}
	t.Log("admission preview left no volume; created a real catalog deployment, secret, PVC and service")
	wait := func(expected string) version {
		t.Helper()
		deadline := time.Now().Add(100 * time.Second)
		for ctx.Err() == nil && time.Now().Before(deadline) {
			d, e := k.AppsV1().Deployments(ns).Get(ctx, name, meta.GetOptions{})
			if e == nil && k8s.DeploymentState(d) == "Active" && d.Spec.Template.Spec.Containers[0].Image == expected {
				return version{UID: string(d.UID), Generation: d.Generation}
			}
			time.Sleep(2 * time.Second)
		}
		t.Fatal("expected image not ready")
		return version{}
	}
	v := wait(in.Image)
	kubectl := func(args ...string) {
		t.Helper()
		cmd := exec.CommandContext(ctx, "kubectl", append([]string{"-n", ns}, args...)...)
		if err := cmd.Run(); err != nil {
			t.Fatal("namespace test operation failed", args[0], err)
		}
	}
	kubectl("exec", "deployment/"+name, "--", "sh", "-ec", "set -C; printf 'kp-verified' > /usr/share/nginx/html/index.html")
	svc, err := k.CoreV1().Services(ns).Get(ctx, name, meta.GetOptions{})
	if err != nil || svc.Spec.Ports[0].NodePort == 0 {
		t.Fatal("no NodePort")
	}
	url := "http://" + net.JoinHostPort(ip.String(), strconv.Itoa(int(svc.Spec.Ports[0].NodePort))) + "/index.html"
	probe := func() {
		t.Helper()
		client := http.Client{Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}, Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		for i := 0; i < 20; i++ {
			res, err := client.Get(url)
			if err == nil {
				body, _ := io.ReadAll(io.LimitReader(res.Body, 64))
				res.Body.Close()
				if res.StatusCode == 200 && string(body) == "kp-verified" {
					return
				}
			}
			time.Sleep(time.Second)
		}
		t.Fatal("marker did not survive rollout")
	}
	probe()
	w := call(r.detail, nil)
	var data struct {
		Data struct {
			Services []struct {
				UID       string
				Endpoints int
			}
			Pods []struct{ Name string }
		}
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil || len(data.Data.Services) != 1 || len(data.Data.Pods) != 1 || strings.Contains(w.Body.String(), "temporary") {
		t.Fatal("incomplete application detail or unmasked value")
	}
	if data.Data.Services[0].Endpoints != 1 {
		t.Fatal("wrong count of verified endpoints")
	}
	w = httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest("GET", "/?uid="+v.UID+"&serviceUID="+string(svc.UID), nil)
	r.reach(c)
	var result struct{ Data struct{ Code int } }
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Data.Code != 200 {
		t.Fatal("platform verification failed", w.Body)
	}
	t.Log("ready pod and service discovered; marker HTTP 200; platform verification HTTP 200; no plaintext secret in detail")
	if w := call(r.change, gin.H{"uid": v.UID, "generation": v.Generation, "image": "nginx:alpine", "container": name}); w.Code != 200 {
		t.Fatal(w.Body)
	}
	wait("nginx:alpine")
	probe()
	kubectl("rollout", "undo", "deployment/"+name)
	v = wait(in.Image)
	probe()
	t.Log("version update and rollback preserved the file and served HTTP 200")
	if w := call(r.remove, gin.H{"uid": v.UID, "generation": v.Generation, "confirm": ns + "/" + name, "related": []string{fmt.Sprintf("services/%s/%s", name, svc.UID)}}); w.Code != 200 || strings.Contains(w.Body.String(), "partial") {
		t.Fatal(w.Body)
	}
	if _, err := k.CoreV1().PersistentVolumeClaims(ns).Get(ctx, name+"-data", meta.GetOptions{}); err != nil {
		t.Fatal("uninstall must keep PVC")
	}
	t.Log("uninstall accepted; retained claim verified")
}

// Preview all default templates against real admission. Optionally start a
// selected subset, one at a time, with explicitly supplied test image tags.
// Temporary credentials are generated per test and never written to logs.
func TestCatalogOnCluster(t *testing.T) {
	if os.Getenv("KUBEPILOT_TEST_CATALOG") == "" {
		t.Skip("requires explicit opt-in to template checks")
	}
	var images map[string]string
	if err := json.Unmarshal([]byte(os.Getenv("KUBEPILOT_TEST_CATALOG")), &images); err != nil {
		t.Fatal("expected template IDs mapped to test images, or {} for admission only")
	}
	for id := range images {
		if catalogEntry(id) == nil {
			t.Fatalf("unknown template %s", id)
		}
	}
	for _, item := range Catalog {
		if !t.Run(item.ID, func(t *testing.T) {
			ctx, k, ns, _ := acceptanceCluster(t)
			in := sample()
			in.Name = "kp-template-" + item.ID + "-" + time.Now().UTC().Format("150405")
			in.Image, in.Template, in.Port, in.Access = item.Image, item.ID, item.Port, "internal"
			in.Resources = capacity{CPU: 500, Memory: item.Memory}
			if item.Mount != "" {
				in.Storage = &storage{Size: 1, Mount: item.Mount}
			}
			for _, field := range item.Inputs {
				v := field.Value
				if field.Secret {
					v = uuid.NewString()
				}
				in.Env = append(in.Env, envInput{Name: field.Name, Value: v, Secret: field.Secret})
			}
			r := &request{client: k, ns: ns, name: in.Name, catalog: true, ctx: ctx, allowed: func(_, _, target string) bool { return target == ns || target == "*" }}
			if w := call(r.preview, in); w.Code != 200 {
				t.Fatalf("template admission failed: %s", w.Body)
			}
			t.Log("preflight accepted", item.Image)
			image, run := images[item.ID]
			if !run {
				return
			}
			if image != "" {
				in.Image = image
			}
			w := call(r.deploy, in)
			if w.Code != 201 {
				t.Fatalf("install failed: %s", w.Body)
			}
			var result struct{ Data struct{ UID string } }
			if json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Data.UID == "" {
				t.Fatal("invalid install response")
			}
			deployments := k.AppsV1().Deployments(ns)
			deadline := time.Now().Add(130 * time.Second)
			for {
				d, err := deployments.Get(ctx, in.Name, meta.GetOptions{})
				if err != nil || string(d.UID) != result.Data.UID {
					t.Fatal("unexpected deployment identity")
				}
				if k8s.DeploymentState(d) == "Active" {
					svc, err := k.CoreV1().Services(ns).Get(ctx, in.Name, meta.GetOptions{})
					if err != nil || !managedService(d, svc) || svc.Spec.Type != "ClusterIP" {
						t.Fatal("expected owned internal service")
					}
					pods, _, err := r.ownedPods(d)
					if err != nil {
						t.Fatal(err)
					}
					ready, err := r.readyBackends(svc, pods)
					if err != nil {
						t.Fatal(err)
					}
					if len(ready) == 1 {
						t.Log("ready via internal service", in.Image)
						w = call(r.remove, gin.H{"uid": d.UID, "generation": d.Generation, "confirm": ns + "/" + in.Name, "related": []string{fmt.Sprintf("services/%s/%s", in.Name, svc.UID)}})
						if w.Code != 200 || strings.Contains(w.Body.String(), "partial") {
							t.Fatal("uninstall failed")
						}
						break
					}
				}
				if time.Now().After(deadline) {
					t.Fatalf("template %s did not become ready", in.Name)
				}
				time.Sleep(2 * time.Second)
			}
		}) {
			return
		}
	}
}
