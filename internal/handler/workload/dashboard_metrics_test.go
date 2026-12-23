package workload

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/k8s"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	kubernetesfake "k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
	metricsv1beta1 "k8s.io/metrics/pkg/apis/metrics/v1beta1"
	metricsfake "k8s.io/metrics/pkg/client/clientset/versioned/fake"
)

func TestDashboardMetricsReuseOverview(t *testing.T) {
	previous := k8s.Manager
	t.Cleanup(func() { k8s.Manager = previous })
	k8s.InitClientManager(1, 1, nil)
	config := []byte(`apiVersion: v1
kind: Config
clusters:
- name: test
  cluster: {server: "http://127.0.0.1"}
contexts:
- name: test
  context: {cluster: test, user: test}
current-context: test
users:
- name: test
  user: {}
`)
	if err := k8s.Manager.RegisterClient(1, config, "default"); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.Manager.GetClient(1)
	if err != nil {
		t.Fatal(err)
	}
	node := &corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "worker"}}
	node.Status.Capacity = metricResources("4", "4Gi")
	pod := metricPod("team", node.Name, metricResources("500m", "128Mi"))
	pod.Name = "web-pod"
	pod.Status.Phase = corev1.PodRunning
	pod.OwnerReferences = []metav1.OwnerReference{{Kind: "ReplicaSet", Name: "web-rs"}}
	core := kubernetesfake.NewSimpleClientset(node, &pod,
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "empty"}},
		&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "team"}},
		&appsv1.ReplicaSet{ObjectMeta: metav1.ObjectMeta{
			Name: "web-rs", Namespace: "team",
			OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", Name: "web"}},
		}},
	)
	metrics := metricsfake.NewSimpleClientset()
	usage := metricsv1beta1.NodeMetrics{ObjectMeta: node.ObjectMeta, Usage: metricResources("1", "1Gi")}
	metrics.PrependReactor("list", "nodes", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, &metricsv1beta1.NodeMetricsList{Items: []metricsv1beta1.NodeMetrics{usage}}, nil
	})
	metrics.PrependReactor("list", "pods", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, &metricsv1beta1.PodMetricsList{Items: []metricsv1beta1.PodMetrics{{
			ObjectMeta: pod.ObjectMeta,
			Containers: []metricsv1beta1.ContainerMetrics{{Usage: metricResources("250m", "64Mi")}},
		}}}, nil
	})
	client.Clientset, client.MetricsClient = core, metrics
	h := NewHandler()
	router := gin.New()
	router.GET("/:id/overview", h.GetClusterOverview)
	router.GET("/:id/deployments", h.GetDeploymentMetrics)
	router.GET("/:id/nodes", h.GetNodeMetrics)
	get := func(path string) json.RawMessage {
		t.Helper()
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/1/"+path, nil))
		var result struct{ Data json.RawMessage }
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &result) != nil {
			t.Fatalf("%s returned %d: %s", path, rec.Code, rec.Body)
		}
		return result.Data
	}
	overview := get("overview")
	if len(core.Actions()) != 3 || len(metrics.Actions()) != 1 || bytes.Contains(overview, []byte(`"nodes"`)) || bytes.Contains(overview, []byte(`"deployments"`)) {
		t.Fatalf("unexpected default overview: %s", overview)
	}
	deployments, nodes := get("deployments"), get("nodes")
	core.ClearActions()
	metrics.ClearActions()
	data := get("overview?dashboard=1")
	var combined struct {
		ClusterOverview
		Deployments json.RawMessage
		Nodes       json.RawMessage
	}
	if err := json.Unmarshal(data, &combined); err != nil {
		t.Fatal(err)
	}
	base, err := json.Marshal(combined.ClusterOverview)
	if err != nil || !bytes.Equal(base, overview) || !bytes.Equal(combined.Deployments, deployments) || !bytes.Equal(combined.Nodes, nodes) {
		t.Fatalf("combined metrics differ from individual endpoints: %s", data)
	}
	var resources []string
	for _, action := range append(core.Actions(), metrics.Actions()...) {
		resources = append(resources, action.GetVerb()+" "+action.GetResource().Resource)
	}
	want := []string{"list nodes", "list pods", "list deployments", "list replicasets", "list nodes", "list pods"}
	if !reflect.DeepEqual(resources, want) {
		t.Fatalf("unexpected Kubernetes calls: %v", resources)
	}

	// A get-only metrics role can still access per-node usage. The overview keeps its original zero-usage fallback.
	metrics.PrependReactor("list", "*", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("list forbidden")
	})
	metrics.PrependReactor("get", "*", func(action ktesting.Action) (bool, runtime.Object, error) {
		if action.(ktesting.GetAction).GetName() == node.Name {
			return true, &usage, nil
		}
		return true, nil, errors.New("missing metrics")
	})
	metrics.ClearActions()
	data = get("overview?dashboard=1")
	if err := json.Unmarshal(data, &combined); err != nil || !bytes.Equal(combined.Nodes, nodes) || combined.CPUUsageM != 0 || len(metrics.Actions()) != 4 {
		t.Fatalf("get-only fallback failed: %s", data)
	}
	if !bytes.Contains(combined.Deployments, []byte(`"cpu_request_m":500`)) || !bytes.Contains(combined.Deployments, []byte(`"cpu_usage_m":0`)) {
		t.Fatalf("pod metrics fallback lost requested resources: %s", combined.Deployments)
	}

	client.Clientset, client.MetricsClient = kubernetesfake.NewSimpleClientset(), nil
	data = get("overview?dashboard=1")
	if err := json.Unmarshal(data, &combined); err != nil || string(combined.Deployments) != "[]" || string(combined.Nodes) != "[]" {
		t.Fatalf("empty cluster must include both arrays: %s", data)
	}
}
