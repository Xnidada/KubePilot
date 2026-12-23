package k8s

import (
	"context"
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

// ClaimInUse also checks templates. A scaled-down workload can still depend
// on its data when another application tries to mount or delete the claim.
func ClaimInUse(ctx context.Context, k kubernetes.Interface, ns, name string) (bool, error) {
	references := func(s core.PodSpec) bool {
		for _, v := range s.Volumes {
			if v.PersistentVolumeClaim != nil && v.PersistentVolumeClaim.ClaimName == name {
				return true
			}
		}
		return false
	}
	opts := meta.ListOptions{}
	pods, err := k.CoreV1().Pods(ns).List(ctx, opts)
	if err != nil {
		return false, err
	}
	for _, p := range pods.Items {
		if references(p.Spec) {
			return true, nil
		}
	}
	ds, err := k.AppsV1().Deployments(ns).List(ctx, opts)
	if err != nil {
		return false, err
	}
	for _, d := range ds.Items {
		if references(d.Spec.Template.Spec) {
			return true, nil
		}
	}
	sets, err := k.AppsV1().StatefulSets(ns).List(ctx, opts)
	if err != nil {
		return false, err
	}
	for _, s := range sets.Items {
		if references(s.Spec.Template.Spec) {
			return true, nil
		}
		for _, c := range s.Spec.VolumeClaimTemplates {
			prefix := c.Name + "-" + s.Name + "-"
			if len(name) > len(prefix) && name[:len(prefix)] == prefix {
				return true, nil
			}
		}
	}
	daemons, err := k.AppsV1().DaemonSets(ns).List(ctx, opts)
	if err != nil {
		return false, err
	}
	for _, d := range daemons.Items {
		if references(d.Spec.Template.Spec) {
			return true, nil
		}
	}
	rs, err := k.AppsV1().ReplicaSets(ns).List(ctx, opts)
	if err != nil {
		return false, err
	}
	for _, d := range rs.Items {
		if references(d.Spec.Template.Spec) {
			return true, nil
		}
	}
	jobs, err := k.BatchV1().Jobs(ns).List(ctx, opts)
	if err != nil {
		return false, err
	}
	for _, job := range jobs.Items {
		if references(job.Spec.Template.Spec) {
			return true, nil
		}
	}
	crons, err := k.BatchV1().CronJobs(ns).List(ctx, opts)
	if err != nil {
		return false, err
	}
	for _, cron := range crons.Items {
		if references(cron.Spec.JobTemplate.Spec.Template.Spec) {
			return true, nil
		}
	}
	return false, nil
}
