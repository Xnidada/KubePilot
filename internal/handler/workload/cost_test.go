package workload

import (
	"errors"
	"reflect"
	"testing"

	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/apimachinery/pkg/runtime"
	kubernetesfake "k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
)

func costNamespaces(names ...string) []corev1.Namespace {
	namespaces := make([]corev1.Namespace, len(names))
	for i, name := range names {
		namespaces[i].Name = name
	}
	return namespaces
}

func TestCollectNamespaceCostsBatch(t *testing.T) {
	core := kubernetesfake.NewSimpleClientset()
	client := &k8s.ClusterClient{Clientset: core}
	core.PrependReactor("list", "pods", func(action ktesting.Action) (bool, runtime.Object, error) {
		selector := action.(ktesting.ListAction).GetListRestrictions().Fields
		for _, ns := range []string{"kube-system", "kube-node-lease", "kube-public"} {
			if selector.Matches(fields.Set{"metadata.namespace": ns}) {
				t.Fatalf("requested excluded namespace %q", ns)
			}
		}
		if action.GetNamespace() != "" || !selector.Matches(fields.Set{"metadata.namespace": "dev"}) {
			t.Fatal("expected a cluster-wide list of billable pods")
		}
		return true, &corev1.PodList{Items: []corev1.Pod{
			metricPod("dev", "a", metricResources("250m", "1536Ki"), metricResources("250m", "512Ki")),
			metricPod("unlisted", "a", metricResources("1", "1Gi")),
			metricPod("ops", "b", metricResources("1", "2Mi")),
			metricPod("dev", "b"),
			metricPod("kube-system", "b", metricResources("1", "1Gi")),
		}}, nil
	})
	namespaces := costNamespaces("kube-system", "ops", "empty", "kube-public", "dev", "kube-node-lease")
	config := model.CostConfig{CPUPerUnit: 2, MemPerUnit: 0.5}
	got, total := collectNamespaceCosts(t.Context(), client, namespaces, nil, config)
	want := []namespaceCost{
		{Namespace: "ops", CPURequest: 1000, MemoryRequest: 2, PodCount: 1, CPUCost: 1460, MemoryCost: 730, TotalCost: 2190},
		{Namespace: "empty"},
		{Namespace: "dev", CPURequest: 500, MemoryRequest: 1, PodCount: 2, CPUCost: 730, MemoryCost: 365, TotalCost: 1095},
	}
	if !reflect.DeepEqual(got, want) || total != 3285 || len(core.Actions()) != 1 {
		t.Fatalf("costs = %+v, total %v, requests %d", got, total, len(core.Actions()))
	}
}

func TestCollectNamespaceCostsScopeAndFallback(t *testing.T) {
	for _, tc := range []struct {
		name     string
		allowed  map[string]struct{}
		requests []string
	}{
		{"list forbidden", nil, []string{"", "dev", "denied", "ops"}},
		{"restricted", map[string]struct{}{"dev": {}, "ops": {}}, []string{"dev", "ops"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			core := kubernetesfake.NewSimpleClientset()
			client := &k8s.ClusterClient{Clientset: core}
			var requests []string
			core.PrependReactor("list", "pods", func(action ktesting.Action) (bool, runtime.Object, error) {
				ns := action.GetNamespace()
				requests = append(requests, ns)
				if ns == "" || ns == "denied" {
					return true, nil, errors.New("forbidden")
				}
				return true, &corev1.PodList{Items: []corev1.Pod{metricPod(ns, "a", metricResources("1", "2Mi"))}}, nil
			})
			namespaces := costNamespaces("dev", "denied", "kube-system", "ops")
			got, total := collectNamespaceCosts(t.Context(), client, namespaces, tc.allowed, model.CostConfig{CPUPerUnit: 1})
			if !reflect.DeepEqual(requests, tc.requests) {
				t.Fatalf("requested namespaces = %q, want %q", requests, tc.requests)
			}
			if len(got) != 2 || got[0].Namespace != "dev" || got[1].Namespace != "ops" || total != 1460 {
				t.Fatalf("unexpected costs = %+v, total %v", got, total)
			}
		})
	}
}

func TestCollectNamespaceCostsNoBillableNamespaces(t *testing.T) {
	core := kubernetesfake.NewSimpleClientset()
	client := &k8s.ClusterClient{Clientset: core}
	namespaces := costNamespaces("kube-system", "kube-public", "kube-node-lease")
	got, total := collectNamespaceCosts(t.Context(), client, namespaces, nil, model.CostConfig{})
	if got != nil || total != 0 || len(core.Actions()) != 0 {
		t.Fatalf("expected null and no requests, got %+v, total %v, requests %d", got, total, len(core.Actions()))
	}
}
