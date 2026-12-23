package workload

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/k8s"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
)

func TestListNodesGPUSummary(t *testing.T) {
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
	fakeClient := fake.NewSimpleClientset(
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "cpu"}},
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "gpu"}, Status: corev1.NodeStatus{
			Capacity:    corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("8")},
			Allocatable: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("3")},
		}},
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "missing-allocatable"}, Status: corev1.NodeStatus{
			Capacity: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
		}},
	)
	client.Clientset = fakeClient
	router := gin.New()
	router.GET("/clusters/:id/workloads/nodes", NewHandler().ListNodes)
	request := func(query string, status int) []map[string]string {
		t.Helper()
		fakeClient.ClearActions()
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/clusters/1/workloads/nodes"+query, nil))
		if rec.Code != status {
			t.Fatalf("status %d, want %d: %s", rec.Code, status, rec.Body)
		}
		actions := fakeClient.Actions()
		if len(actions) != 1 || !actions[0].Matches("list", "nodes") {
			t.Fatalf("expected a single node list, got %v", actions)
		}
		var result struct {
			Data []map[string]string `json:"data"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result.Data
	}

	base := request("", http.StatusOK)
	withGPU := request("?include_gpu=1", http.StatusOK)
	want := map[string][2]string{"cpu": {"0", "0"}, "gpu": {"8", "3"}, "missing-allocatable": {"1", "0"}}
	if len(withGPU) != len(want) {
		t.Fatalf("unexpected rows: %v", withGPU)
	}
	for _, row := range withGPU {
		got := [2]string{row["gpu_capacity"], row["gpu_allocatable"]}
		if got != want[row["name"]] {
			t.Errorf("unexpected GPU fields: %v", row)
		}
		delete(row, "gpu_capacity")
		delete(row, "gpu_allocatable")
	}
	if !reflect.DeepEqual(base, withGPU) {
		t.Errorf("default node fields changed: %v vs %v", base, withGPU)
	}

	fakeClient.PrependReactor("list", "nodes", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(corev1.Resource("nodes"), "", errors.New("denied"))
	})
	if data := request("?include_gpu=1", http.StatusInternalServerError); data != nil {
		t.Fatalf("failed list returned node data: %v", data)
	}
}
