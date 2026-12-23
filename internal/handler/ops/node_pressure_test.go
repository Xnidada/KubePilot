package ops

import (
	"reflect"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
)

func TestNodeAllocations(t *testing.T) {
	container := corev1.Container{Resources: corev1.ResourceRequirements{Requests: corev1.ResourceList{
		corev1.ResourceCPU:    resource.MustParse("125m"),
		corev1.ResourceMemory: resource.MustParse("768Ki"),
	}}}
	pods := &corev1.PodList{Items: []corev1.Pod{
		{Spec: corev1.PodSpec{NodeName: "a", Containers: []corev1.Container{container, container}}},
		{Spec: corev1.PodSpec{NodeName: "b", Containers: []corev1.Container{container}}},
		{Spec: corev1.PodSpec{NodeName: "a"}},
		{Spec: corev1.PodSpec{Containers: []corev1.Container{container}}},
	}}
	want := map[string]nodeAllocation{
		"a": {count: 2, cpuMilli: 250, memoryBytes: 1536 * 1024},
		"b": {count: 1, cpuMilli: 125, memoryBytes: 768 * 1024},
	}
	if got := nodeAllocations(pods); !reflect.DeepEqual(got, want) {
		t.Fatalf("allocations = %+v, want %+v", got, want)
	}
	if len(nodeAllocations(nil)) != 0 {
		t.Fatal("unavailable pods should leave allocations empty")
	}
}
