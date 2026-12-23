package ops

import (
	"errors"
	"reflect"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
)

func TestResourceGraphByNamespace(t *testing.T) {
	// Two namespaces have identical names, but only one has the selected Pod.
	var objects []runtime.Object
	var want ResourceGraph
	for _, ns := range []string{"a", "b"} {
		labels := map[string]string{"app": "api", "tier": "web"}
		selector := &metav1.LabelSelector{MatchExpressions: []metav1.LabelSelectorRequirement{
			{Key: "app", Operator: metav1.LabelSelectorOpIn, Values: []string{"api", "other"}},
		}}
		meta := func(name string, labels map[string]string, owner string) metav1.ObjectMeta {
			m := metav1.ObjectMeta{Name: name, Namespace: ns, Labels: labels}
			if owner != "" {
				m.OwnerReferences = []metav1.OwnerReference{{Name: owner}}
			}
			return m
		}
		dep := func(name string) *appsv1.Deployment {
			return &appsv1.Deployment{ObjectMeta: meta(name, labels, ""), Spec: appsv1.DeploymentSpec{
				Selector: selector, Template: corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels}},
			}}
		}
		objects = append(objects, dep("api"), dep("worker"),
			&appsv1.ReplicaSet{ObjectMeta: meta("rs", labels, "api"), Spec: appsv1.ReplicaSetSpec{Selector: selector}},
			&appsv1.ReplicaSet{ObjectMeta: meta("wrong-label", nil, "api")},
			&appsv1.ReplicaSet{ObjectMeta: meta("wrong-owner", labels, "gone")},
			&corev1.Pod{ObjectMeta: meta("orphan", labels, "")},
			&corev1.Pod{ObjectMeta: meta("wrong-label", nil, "rs")},
			&corev1.Service{ObjectMeta: meta("empty", nil, "")},
			&corev1.Service{ObjectMeta: meta("other", nil, ""), Spec: corev1.ServiceSpec{Selector: map[string]string{"app": "api", "tier": "db"}}},
			&corev1.Service{ObjectMeta: meta("shared", nil, ""), Spec: corev1.ServiceSpec{Selector: labels, Type: corev1.ServiceTypeClusterIP}},
		)
		d, r, s, w := "Deployment/"+ns+"/api", "ReplicaSet/"+ns+"/rs", "Service/"+ns+"/shared", "Deployment/"+ns+"/worker"
		want.Nodes = append(want.Nodes, ResourceNode{d, "Deployment", "api", ns, "0/0"}, ResourceNode{r, "ReplicaSet", "rs", ns, "0/0"})
		want.Edges = append(want.Edges, ResourceEdge{d, r, "owns"})
		if ns == "a" {
			objects = append(objects, &corev1.Pod{ObjectMeta: meta("ready", labels, "rs"), Status: corev1.PodStatus{Phase: corev1.PodRunning}})
			want.Nodes = append(want.Nodes, ResourceNode{"Pod/a/ready", "Pod", "ready", ns, "Running"})
			want.Edges = append(want.Edges, ResourceEdge{r, "Pod/a/ready", "owns"})
		}
		want.Nodes = append(want.Nodes, ResourceNode{s, "Service", "shared", ns, "ClusterIP"}, ResourceNode{w, "Deployment", "worker", ns, "0/0"})
		want.Edges = append(want.Edges, ResourceEdge{s, d, "selects"}, ResourceEdge{s, w, "selects"})
	}
	client := fake.NewSimpleClientset(objects...)
	if got := resourceGraph(t.Context(), client, ""); !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if len(client.Actions()) != 7 {
		t.Fatalf("expected one deployment list and three lists per namespace, got %d requests", len(client.Actions()))
	}
	if got := resourceGraph(t.Context(), client, "empty"); !reflect.DeepEqual(got, ResourceGraph{}) {
		t.Fatalf("empty graph: %+v", got)
	}
}

func TestGraphChildrenFallback(t *testing.T) {
	parents := map[string]*metav1.LabelSelector{
		"x": {MatchLabels: map[string]string{"name": "x"}},
		"y": {MatchLabels: map[string]string{"name": "y"}},
	}
	for _, fail := range []bool{false, true} {
		calls := 0
		got := graphChildren(t.Context(), parents, func(opts metav1.ListOptions, add addChild) (string, error) {
			calls++
			emit := func(name string) {
				add(&metav1.ObjectMeta{OwnerReferences: []metav1.OwnerReference{{Name: name}}, Labels: map[string]string{"name": name}},
					graphChild{node: ResourceNode{Name: name}})
			}
			switch {
			case opts.LabelSelector == "name=x":
				emit("x")
			case opts.LabelSelector == "name=y":
				emit("y")
			case opts.Continue == "":
				emit("x")
				return "page2", nil
			case opts.Continue == "page2" && fail:
				return "", errors.New("expired")
			case opts.Continue == "page2":
				emit("y")
			}
			return "", nil
		})
		expected := 2
		if fail {
			expected = 4
		}
		if calls != expected || len(got["x"]) != 1 || len(got["y"]) != 1 {
			t.Fatalf("fail=%v: %d requests, partial or duplicate data: %+v", fail, calls, got)
		}
	}
}
