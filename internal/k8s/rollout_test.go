package k8s

import (
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"
	"testing"
)

func TestDeploymentState(t *testing.T) {
	d := &apps.Deployment{}
	d.Spec.Replicas = ptr.To(int32(0))
	if DeploymentState(d) != "Stopped" {
		t.Fatal("zero replicas must not look healthy")
	}
	*d.Spec.Replicas = 1
	d.Generation = 2
	d.Status = apps.DeploymentStatus{ReadyReplicas: 1, Replicas: 1, AvailableReplicas: 1, UpdatedReplicas: 1, ObservedGeneration: 1}
	if DeploymentState(d) != "Updating" {
		t.Fatal("old version still serving")
	}
	d.Status.ObservedGeneration = 2
	if DeploymentState(d) != "Active" {
		t.Fatal("new generation ready")
	}
	d.Status.Conditions = []apps.DeploymentCondition{{Type: apps.DeploymentProgressing, Status: core.ConditionFalse}}
	if DeploymentState(d) != "Failed" {
		t.Fatal("deadline exceeded")
	}
}
func TestUnreadyPod(t *testing.T) {
	p := &core.Pod{Status: core.PodStatus{Phase: core.PodRunning}}
	if PodState(p) != "NotReady" {
		t.Fatal("phase alone is not readiness")
	}
	p.Status.ContainerStatuses = []core.ContainerStatus{{State: core.ContainerState{Waiting: &core.ContainerStateWaiting{Reason: "ImagePullBackOff"}}}}
	if PodState(p) != "ImagePullBackOff" {
		t.Fatal("missing failure reason")
	}
}
