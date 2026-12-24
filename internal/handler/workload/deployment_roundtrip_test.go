package workload

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/k8s"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/utils/ptr"
)

func TestDeploymentEditJSONRoundTrip(t *testing.T) {
	previous := k8s.Manager
	t.Cleanup(func() { k8s.Manager = previous })
	k8s.InitClientManager(1, 1, nil)
	// Register a test slot, then replace it before sending any handler request.
	config := []byte(`apiVersion: v1
kind: Config
clusters:
- name: test
  cluster: {server: "http://127.0.0.1:1"}
contexts:
- name: test
  context: {cluster: test, user: test}
current-context: test
users:
- name: test
  user: {}
`)
	if err := k8s.Manager.RegisterClient(1, config, "team"); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.Manager.GetClient(1)
	if err != nil {
		t.Fatal(err)
	}
	original := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: "team"}}
	original.Spec.Strategy = appsv1.DeploymentStrategy{
		Type: appsv1.RollingUpdateDeploymentStrategyType,
		RollingUpdate: &appsv1.RollingUpdateDeployment{
			MaxSurge:       ptr.To(intstr.FromString("25%")),
			MaxUnavailable: ptr.To(intstr.FromString("10%")),
		},
	}
	original.Spec.Template.Spec.Containers = []corev1.Container{{
		Name: "api", Image: "api:v1", ImagePullPolicy: corev1.PullIfNotPresent,
		LivenessProbe: &corev1.Probe{
			ProbeHandler:  corev1.ProbeHandler{GRPC: &corev1.GRPCAction{Port: 8090, Service: ptr.To("health")}},
			PeriodSeconds: 15, TimeoutSeconds: 5, SuccessThreshold: 1, FailureThreshold: 4,
		},
		ReadinessProbe: &corev1.Probe{
			ProbeHandler: corev1.ProbeHandler{HTTPGet: &corev1.HTTPGetAction{
				Path: "/ready", Port: intstr.FromString("admin"), Scheme: corev1.URISchemeHTTPS,
				HTTPHeaders: []corev1.HTTPHeader{{Name: "X-Probe", Value: "ready"}},
			}},
			InitialDelaySeconds: 12, PeriodSeconds: 23, TimeoutSeconds: 4, SuccessThreshold: 2, FailureThreshold: 7,
		},
	}}
	fakeClient := fake.NewSimpleClientset(original.DeepCopy())
	client.Clientset, client.MetricsClient, client.Discovery = fakeClient, nil, nil
	h := &Handler{}
	router := gin.New()
	router.GET("/:id/deployments/:ns/:name", h.GetDeployment)
	router.PUT("/:id/deployments/:ns/:name", h.UpdateDeployment)
	const path = "/1/deployments/team/api"
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	var response struct {
		Data struct {
			Surge       string           `json:"max_surge"`
			Unavailable string           `json:"max_unavailable"`
			Containers  []map[string]any `json:"containers"`
		} `json:"data"`
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &response) != nil {
		t.Fatalf("GET returned %d: %s", rec.Code, rec.Body)
	}
	data := response.Data
	if data.Surge != "25%" || data.Unavailable != "10%" || len(data.Containers) != 1 {
		t.Fatalf("unexpected deployment detail: %+v", data)
	}
	data.Containers[0]["image"] = "api:v2"
	body, err := json.Marshal(gin.H{"containers": data.Containers, "max_surge": "40%"})
	if err != nil {
		t.Fatal(err)
	}
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodPut, path, bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT returned %d: %s", rec.Code, rec.Body)
	}
	got, err := fakeClient.AppsV1().Deployments("team").Get(context.Background(), "api", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	want := original.DeepCopy()
	want.Spec.Template.Spec.Containers[0].Image = "api:v2"
	want.Spec.Strategy.RollingUpdate.MaxSurge = ptr.To(intstr.FromString("40%"))
	if !reflect.DeepEqual(got.Spec, want.Spec) {
		t.Fatalf("GET/PUT changed unrelated fields: got %+v, want %+v", got.Spec, want.Spec)
	}
}
