package workload

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/kubepilot/kubepilot/internal/k8s"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	kubernetesfake "k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
	metricsv1beta1 "k8s.io/metrics/pkg/apis/metrics/v1beta1"
	metricsfake "k8s.io/metrics/pkg/client/clientset/versioned/fake"
)

func metricResources(cpu, memory string) corev1.ResourceList {
	return corev1.ResourceList{
		corev1.ResourceCPU:    resource.MustParse(cpu),
		corev1.ResourceMemory: resource.MustParse(memory),
	}
}

func metricPod(namespace, node string, requests ...corev1.ResourceList) corev1.Pod {
	pod := corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: namespace}, Spec: corev1.PodSpec{NodeName: node}}
	for _, request := range requests {
		pod.Spec.Containers = append(pod.Spec.Containers, corev1.Container{Resources: corev1.ResourceRequirements{Requests: request}})
	}
	return pod
}

func TestCollectNodeMetricsPages(t *testing.T) {
	capacity := metricResources("3", "3Mi")
	capacity[corev1.ResourcePods] = resource.MustParse("110")
	nodes := []corev1.Node{
		{ObjectMeta: metav1.ObjectMeta{Name: "b"}},
		{
			ObjectMeta: metav1.ObjectMeta{Name: "a"},
			Status: corev1.NodeStatus{
				Capacity:   capacity,
				Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: corev1.ConditionTrue}},
				Addresses:  []corev1.NodeAddress{{Type: corev1.NodeInternalIP, Address: "10.1.0.1"}},
			},
		},
	}
	core := kubernetesfake.NewSimpleClientset()
	metrics := metricsfake.NewSimpleClientset()
	core.PrependReactor("list", "pods", func(action ktesting.Action) (bool, runtime.Object, error) {
		opts := action.(interface{ GetListOptions() metav1.ListOptions }).GetListOptions()
		if opts.FieldSelector != "" || opts.Limit == 0 {
			t.Fatalf("expected paginated pod list, got %+v", opts)
		}
		switch opts.Continue {
		case "":
			return true, &corev1.PodList{ListMeta: metav1.ListMeta{Continue: "next"}, Items: []corev1.Pod{
				metricPod("one", "a", metricResources("200m", "1536Ki"), metricResources("300m", "512Ki")),
				metricPod("one", ""),
				metricPod("two", "deleted"),
			}}, nil
		case "next":
			return true, &corev1.PodList{Items: []corev1.Pod{metricPod("two", "a", metricResources("500m", "1536Ki"))}}, nil
		default:
			t.Fatalf("unexpected continuation token %q", opts.Continue)
			return false, nil, nil
		}
	})
	metrics.PrependReactor("list", "*", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, &metricsv1beta1.NodeMetricsList{Items: []metricsv1beta1.NodeMetrics{
			{ObjectMeta: metav1.ObjectMeta{Name: "a"}, Usage: metricResources("1500m", "1Mi")},
			{ObjectMeta: metav1.ObjectMeta{Name: "deleted"}, Usage: metricResources("5", "1Gi")},
		}}, nil
	})
	client := &k8s.ClusterClient{Clientset: core, MetricsClient: metrics}
	got := collectNodeMetrics(t.Context(), client, nodes)
	want := []NodeMetricInfo{
		{Name: "b"},
		{
			Name: "a", Ready: true, IP: "10.1.0.1", CPUCapacityM: 3000, MemoryCapacityMi: 3, PodCapacity: 110,
			PodCount: 2, CPUAllocatedM: 1000, MemoryAllocatedMi: 2, CPUAllocatedPercent: 33.33, MemoryAllocatedPercent: 66.67,
			CPUUsageM: 1500, MemoryUsageMi: 1, CPUUsagePercent: 50, MemoryUsagePercent: 33.33,
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("node metrics = %+v, want %+v", got, want)
	}
	if len(core.Actions()) != 2 || len(metrics.Actions()) != 1 {
		t.Fatalf("expected two pages and one metrics list, got %d and %d", len(core.Actions()), len(metrics.Actions()))
	}
}

func TestCollectNodeMetricsFallsBackAfterPartialList(t *testing.T) {
	nodes := []corev1.Node{{ObjectMeta: metav1.ObjectMeta{Name: "a"}}, {ObjectMeta: metav1.ObjectMeta{Name: "b"}}}
	core := kubernetesfake.NewSimpleClientset()
	metrics := metricsfake.NewSimpleClientset()
	core.PrependReactor("list", "pods", func(action ktesting.Action) (bool, runtime.Object, error) {
		opts := action.(interface{ GetListOptions() metav1.ListOptions }).GetListOptions()
		switch opts.FieldSelector {
		case "":
			if opts.Continue != "" {
				return true, nil, errors.New("expired continuation")
			}
			return true, &corev1.PodList{ListMeta: metav1.ListMeta{Continue: "next"}, Items: []corev1.Pod{
				metricPod("one", "a", metricResources("1", "1Gi")),
				metricPod("two", "b", metricResources("1", "1Gi")),
			}}, nil
		case "spec.nodeName=a":
			return true, &corev1.PodList{Items: []corev1.Pod{metricPod("one", "a", metricResources("400m", "128Mi"))}}, nil
		default:
			return true, nil, errors.New("pod list unavailable")
		}
	})
	metrics.PrependReactor("list", "*", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("get permission only")
	})
	metrics.PrependReactor("get", "*", func(action ktesting.Action) (bool, runtime.Object, error) {
		if action.(ktesting.GetAction).GetName() == "b" {
			return true, &metricsv1beta1.NodeMetrics{Usage: metricResources("200m", "3Mi")}, nil
		}
		return true, nil, errors.New("metrics unavailable")
	})
	client := &k8s.ClusterClient{Clientset: core, MetricsClient: metrics}
	want := []NodeMetricInfo{
		{Name: "a", PodCount: 1, CPUAllocatedM: 400, MemoryAllocatedMi: 128},
		{Name: "b", CPUUsageM: 200, MemoryUsageMi: 3},
	}
	if got := collectNodeMetrics(t.Context(), client, nodes); !reflect.DeepEqual(got, want) {
		t.Fatalf("fallback metrics = %+v, want %+v", got, want)
	}
	if len(core.Actions()) != 4 || len(metrics.Actions()) != 3 {
		t.Fatalf("expected paginated list and per-node fallbacks, got %d and %d", len(core.Actions()), len(metrics.Actions()))
	}
}

func TestCollectNodeMetricsNoRequests(t *testing.T) {
	core := kubernetesfake.NewSimpleClientset()
	client := &k8s.ClusterClient{Clientset: core}
	if got := collectNodeMetrics(t.Context(), client, nil); got == nil || len(got) != 0 {
		t.Fatalf("expected empty array, got %#v", got)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	collectNodeMetrics(ctx, client, make([]corev1.Node, 3))
	if len(core.Actions()) != 0 {
		t.Fatalf("empty or canceled call made %d requests", len(core.Actions()))
	}
}

func TestAggregateClusterOverview(t *testing.T) {
	nodes := []corev1.Node{
		{Status: corev1.NodeStatus{Capacity: metricResources("1", "1Mi")}},
		{Status: corev1.NodeStatus{Capacity: metricResources("2", "2Mi")}},
	}
	pods := []corev1.Pod{
		metricPod("ns", "a", metricResources("400m", "1536Ki"), metricResources("100m", "512Ki")),
		metricPod("ns", "", metricResources("500m", "1Mi")),
		{}, {}, {},
	}
	for i, phase := range []corev1.PodPhase{corev1.PodRunning, corev1.PodPending, corev1.PodSucceeded, corev1.PodFailed, corev1.PodUnknown} {
		pods[i].Status.Phase = phase
	}
	metrics := &metricsv1beta1.NodeMetricsList{Items: []metricsv1beta1.NodeMetrics{{Usage: metricResources("1500m", "1Mi")}}}
	want := ClusterOverview{
		NodeCount: 2, DeploymentCount: 3, PodCount: 5, PodRunning: 1, PodPending: 1, PodSucceeded: 1, PodFailed: 1,
		CPUCapacityM: 3000, MemoryCapacityMi: 3, CPUAllocatedM: 1000, MemoryAllocatedMi: 2,
		CPUAllocatedPercent: 33.33, MemoryAllocatedPercent: 66.67,
		CPUUsageM: 1500, MemoryUsageMi: 1, CPUUsagePercent: 50, MemoryUsagePercent: 33.33,
	}
	if got := aggregateClusterOverview(nodes, pods, 3, metrics, nil); got != want {
		t.Fatalf("overview = %+v, want %+v", got, want)
	}
	if got := aggregateClusterOverview(nil, nil, 0, nil, nil); got != (ClusterOverview{}) {
		t.Fatalf("empty overview = %+v", got)
	}
}
