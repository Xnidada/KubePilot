package k8s

import (
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
)

// DeploymentState distinguishes an accepted update from a fully observed rollout.
func DeploymentState(d *apps.Deployment) string {
	if d.DeletionTimestamp != nil {
		return "Terminating"
	}
	if d.Spec.Paused {
		return "RolloutPaused"
	}
	if d.Spec.Replicas == nil {
		return "Unknown"
	}
	n := *d.Spec.Replicas
	if n == 0 {
		return "Stopped"
	}
	s := d.Status
	if s.ObservedGeneration < d.Generation {
		return "Updating"
	}
	for _, c := range s.Conditions {
		if (c.Type == apps.DeploymentProgressing && c.Status == core.ConditionFalse) ||
			(c.Type == apps.DeploymentReplicaFailure && c.Status == core.ConditionTrue) {
			return "Failed"
		}
	}
	if s.UpdatedReplicas != n || s.Replicas != n || s.ReadyReplicas != n || s.AvailableReplicas != n {
		return "Updating"
	}
	return "Active"
}

func PodState(p *core.Pod) string {
	if p.DeletionTimestamp != nil {
		return "Terminating"
	}
	if p.Status.Phase == core.PodFailed || p.Status.Phase == core.PodSucceeded {
		return string(p.Status.Phase)
	}
	for _, group := range [][]core.ContainerStatus{p.Status.InitContainerStatuses, p.Status.ContainerStatuses} {
		for _, c := range group {
			if c.State.Waiting != nil && c.State.Waiting.Reason != "" {
				return c.State.Waiting.Reason
			}
			if c.State.Terminated != nil && c.State.Terminated.ExitCode != 0 {
				return c.State.Terminated.Reason
			}
		}
	}
	if p.Status.Phase == core.PodRunning {
		for _, c := range p.Status.Conditions {
			if c.Type == core.PodReady && c.Status == core.ConditionTrue {
				return "Running"
			}
		}
		return "NotReady"
	}
	return string(p.Status.Phase)
}
