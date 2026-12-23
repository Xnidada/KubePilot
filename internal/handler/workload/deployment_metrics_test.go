package workload

import (
	"fmt"
	"reflect"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	metricsv1beta1 "k8s.io/metrics/pkg/apis/metrics/v1beta1"
)

func TestAggregateDeploymentMetrics(t *testing.T) {
	replicas := int32(3)
	deployments := []appsv1.Deployment{
		{ObjectMeta: metav1.ObjectMeta{Namespace: "b", Name: "web"}},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "idle"}},
		{
			ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "web"},
			Spec:       appsv1.DeploymentSpec{Replicas: &replicas},
			Status:     appsv1.DeploymentStatus{ReadyReplicas: 2, AvailableReplicas: 1},
		},
	}
	owned := func(namespace, name, kind, owner string) metav1.ObjectMeta {
		return metav1.ObjectMeta{
			Namespace: namespace, Name: name,
			OwnerReferences: []metav1.OwnerReference{{Kind: "Other"}, {Kind: kind, Name: owner}},
		}
	}
	sets := []appsv1.ReplicaSet{
		{ObjectMeta: owned("a", "old", "Deployment", "web")},
		{ObjectMeta: owned("a", "new", "Deployment", "web")},
		{ObjectMeta: owned("b", "old", "Deployment", "web")},
		{ObjectMeta: owned("b", "new", "Deployment", "missing")},
	}
	// Only the first owner of the requested kind is used.
	sets[0].OwnerReferences = append(sets[0].OwnerReferences, metav1.OwnerReference{Kind: "Deployment", Name: "idle"})
	resources := func(cpu, memory string) corev1.ResourceList {
		return corev1.ResourceList{
			corev1.ResourceCPU:    resource.MustParse(cpu),
			corev1.ResourceMemory: resource.MustParse(memory),
		}
	}
	pods := []corev1.Pod{
		{
			ObjectMeta: owned("a", "pod", "ReplicaSet", "old"),
			Spec: corev1.PodSpec{Containers: []corev1.Container{
				{Resources: corev1.ResourceRequirements{Requests: resources("100m", "1536Ki"), Limits: resources("1", "3Mi")}},
				{Resources: corev1.ResourceRequirements{Requests: resources("200m", "2560Ki"), Limits: resources("400m", "9Mi")}},
			}},
		},
		{ObjectMeta: owned("a", "rolling", "ReplicaSet", "new")},
		{ObjectMeta: owned("b", "pod", "ReplicaSet", "old")},
		{ObjectMeta: owned("b", "orphan", "ReplicaSet", "new")},
		{ObjectMeta: owned("a", "job", "Job", "old")},
		{ObjectMeta: owned("a", "unknown", "ReplicaSet", "missing")},
		{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "standalone"}},
	}
	pods[5].OwnerReferences = append(pods[5].OwnerReferences, metav1.OwnerReference{Kind: "ReplicaSet", Name: "old"})
	metrics := []metricsv1beta1.PodMetrics{
		{
			ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "pod"},
			Containers: []metricsv1beta1.ContainerMetrics{
				{Usage: resources("45m", "1536Ki")},
				{Usage: resources("55m", "512Ki")},
			},
		},
		{
			ObjectMeta: metav1.ObjectMeta{Namespace: "b", Name: "pod"},
			Containers: []metricsv1beta1.ContainerMetrics{{Usage: resources("11m", "7Mi")}},
		},
	}
	want := []DeploymentMetricInfo{
		{Namespace: "b", Name: "web", PodCount: 1, CPUUsageM: 11, MemoryUsageMi: 7},
		{Namespace: "a", Name: "idle"},
		{
			Namespace: "a", Name: "web", Replicas: 3, Ready: 2, Available: 1, PodCount: 2,
			CPURequestM: 300, CPULimitM: 1400, MemoryRequestMi: 3, MemoryLimitMi: 12,
			CPUUsageM: 100, MemoryUsageMi: 1, CPUUsagePercent: 33.33, MemoryUsagePercent: 33.33,
		},
	}
	if got := aggregateDeploymentMetrics(deployments, sets, pods, metrics); !reflect.DeepEqual(got, want) {
		t.Fatalf("deployment metrics = %+v, want %+v", got, want)
	}

	for i := range want {
		want[i].CPUUsageM, want[i].MemoryUsageMi = 0, 0
		want[i].CPUUsagePercent, want[i].MemoryUsagePercent = 0, 0
	}
	if got := aggregateDeploymentMetrics(deployments, sets, pods, nil); !reflect.DeepEqual(got, want) {
		t.Fatalf("without metrics-server = %+v, want %+v", got, want)
	}
	if got := aggregateDeploymentMetrics(nil, sets, pods, metrics); got == nil || len(got) != 0 {
		t.Fatalf("empty deployments should return [] instead of null, got %#v", got)
	}
}

func BenchmarkAggregateDeploymentMetrics(b *testing.B) {
	for _, tc := range []struct {
		name              string
		deployments, pods int
	}{
		{"small-5x4", 5, 4},
		{"large-1000x10", 1000, 10},
	} {
		b.Run(tc.name, func(b *testing.B) {
			deployments := make([]appsv1.Deployment, tc.deployments)
			sets := make([]appsv1.ReplicaSet, tc.deployments)
			pods := make([]corev1.Pod, tc.deployments*tc.pods)
			metrics := make([]metricsv1beta1.PodMetrics, len(pods))
			replicas := int32(tc.pods)
			for i := range deployments {
				name := fmt.Sprintf("app-%d", i)
				deployments[i] = appsv1.Deployment{
					ObjectMeta: metav1.ObjectMeta{Namespace: "bench", Name: name},
					Spec:       appsv1.DeploymentSpec{Replicas: &replicas},
					Status:     appsv1.DeploymentStatus{ReadyReplicas: replicas, AvailableReplicas: replicas},
				}
				sets[i].ObjectMeta = metav1.ObjectMeta{
					Namespace: "bench", Name: name + "-rs",
					OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", Name: name}},
				}
				for j := range tc.pods {
					n := i*tc.pods + j
					pods[n].ObjectMeta = metav1.ObjectMeta{
						Namespace: "bench", Name: fmt.Sprintf("%s-rs-%d", name, j),
						OwnerReferences: []metav1.OwnerReference{{Kind: "ReplicaSet", Name: sets[i].Name}},
					}
					pods[n].Spec.Containers = []corev1.Container{{Resources: corev1.ResourceRequirements{
						Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("250m"), corev1.ResourceMemory: resource.MustParse("128Mi")},
						Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("512Mi")},
					}}}
					metrics[n].ObjectMeta = metav1.ObjectMeta{Namespace: "bench", Name: pods[n].Name}
					metrics[n].Containers = []metricsv1beta1.ContainerMetrics{{Usage: corev1.ResourceList{
						corev1.ResourceCPU: resource.MustParse("100m"), corev1.ResourceMemory: resource.MustParse("64Mi"),
					}}}
				}
			}
			b.ReportAllocs()
			for b.Loop() {
				aggregateDeploymentMetrics(deployments, sets, pods, metrics)
			}
		})
	}
}
