package workload

import (
	"context"
	"testing"

	"github.com/kubepilot/kubepilot/internal/k8s"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
)

func TestBatchDeleteUIDPrecondition(t *testing.T) {
	// The fake object tracker does not enforce UID preconditions. Inspect
	// the actual DeleteOptions sent to the API server instead.
	for _, kind := range []string{"Pod", "Deployment"} {
		for _, uid := range []types.UID{"selected", ""} {
			t.Run(kind+"/"+string(uid), func(t *testing.T) {
				meta := metav1.ObjectMeta{Name: "api", Namespace: "team", UID: "selected"}
				client := fake.NewSimpleClientset(&corev1.Pod{ObjectMeta: meta}, &appsv1.Deployment{ObjectMeta: meta})
				ref := ResourceRef{Kind: kind, Namespace: meta.Namespace, Name: meta.Name, UID: uid}
				if err := (&Handler{}).batchDelete(context.Background(), &k8s.ClusterClient{Clientset: client}, ref); err != nil {
					t.Fatal(err)
				}
				actions := client.Actions()
				resource := map[string]string{"Pod": "pods", "Deployment": "deployments"}[kind]
				if len(actions) != 1 || !actions[0].Matches("delete", resource) {
					t.Fatalf("unexpected request: %v", actions)
				}
				action := actions[0].(ktesting.DeleteAction)
				if action.GetNamespace() != meta.Namespace || action.GetName() != meta.Name {
					t.Fatal("unexpected deletion target")
				}
				p := action.GetDeleteOptions().Preconditions
				if uid == "" {
					if p != nil && p.UID != nil {
						t.Fatal("legacy request should omit the UID precondition")
					}
				} else if p == nil || p.UID == nil || *p.UID != uid {
					t.Fatal("missing original UID precondition")
				}
			})
		}
	}
}

func TestBatchRestartChecksDeploymentUID(t *testing.T) {
	for _, uid := range []types.UID{"replaced", "current", ""} {
		t.Run(string(uid), func(t *testing.T) {
			meta := metav1.ObjectMeta{Name: "api", Namespace: "team", UID: "current"}
			client := fake.NewSimpleClientset(&appsv1.Deployment{ObjectMeta: meta})
			ref := ResourceRef{Kind: "Deployment", Namespace: meta.Namespace, Name: meta.Name, UID: uid}
			err := (&Handler{}).batchRestart(context.Background(), &k8s.ClusterClient{Clientset: client}, ref)
			actions := client.Actions()
			if uid == "replaced" {
				if err == nil || len(actions) != 1 || !actions[0].Matches("get", "deployments") {
					t.Fatalf("a replaced object should only be read: %v, %v", err, actions)
				}
				return
			}
			if err != nil || len(actions) != 2 || !actions[1].Matches("update", "deployments") {
				t.Fatalf("matching and legacy requests should restart: %v, %v", err, actions)
			}
			got := actions[1].(ktesting.UpdateAction).GetObject().(*appsv1.Deployment)
			if got.UID != meta.UID || got.Spec.Template.Annotations["kubectl.kubernetes.io/restartedAt"] == "" {
				t.Fatal("restart annotation missing on the selected deployment")
			}
		})
	}
}
