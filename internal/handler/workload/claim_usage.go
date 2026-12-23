package workload

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	apps "k8s.io/api/apps/v1"
	batch "k8s.io/api/batch/v1"
	core "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
)

type claimUsage struct {
	UID        string           `json:"uid"`
	Complete   bool             `json:"complete"`
	References []claimReference `json:"references"`
}

type claimReference struct {
	Kind   string       `json:"kind"`
	Name   string       `json:"name"`
	Status string       `json:"status"`
	ByName bool         `json:"by_name,omitempty"`
	Mounts []claimMount `json:"mounts"`
}

type claimMount struct {
	Container string `json:"container"`
	Path      string `json:"path"`
	ReadOnly  bool   `json:"read_only"`
}

func (h *Handler) GetPVCUsage(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	ns, name := c.Param("ns"), c.Param("name")
	if err != nil || id == 0 || len(validation.IsDNS1123Label(ns)) != 0 || len(validation.IsDNS1123Subdomain(name)) != 0 {
		response.BadRequest(c, "请指定有效的集群、命名空间及数据卷名称")
		return
	}
	if !authz.EnsureScope(c, "pvcs", "view", uint(id), ns) {
		return
	}
	client, err := k8s.Manager.GetClient(uint(id))
	if err != nil {
		response.InternalError(c, "暂时无法连接集群")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	claim, err := client.Clientset.CoreV1().PersistentVolumeClaims(ns).Get(ctx, name, meta.GetOptions{})
	if apierrors.IsNotFound(err) {
		response.NotFound(c, "数据卷不存在，请刷新列表")
		return
	}
	if err != nil || claim == nil || claim.Namespace != ns || claim.Name != name {
		response.InternalError(c, "暂时无法核对数据卷")
		return
	}
	usage := collectClaimUsage(ctx, client.Clientset, claim, func(resource string) bool {
		return ctx.Err() == nil && authz.RequireScope(c, resource, "view", uint(id), ns) == nil
	})
	response.Success(c, usage)
}

// A denied or failed list must never look like proof that the claim is unused.
func scanClaimReferences[L meta.ListInterface](ctx context.Context, usage *claimUsage, allowed bool,
	list func(context.Context, meta.ListOptions) (L, error), visit func(L)) {
	if !allowed {
		usage.Complete = false
		return
	}
	options := meta.ListOptions{Limit: 250}
	for {
		items, err := list(ctx, options)
		if err != nil {
			usage.Complete = false
			return
		}
		visit(items)
		options.Continue = items.GetContinue()
		if options.Continue == "" {
			return
		}
	}
}

func collectClaimUsage(ctx context.Context, client kubernetes.Interface, claim *core.PersistentVolumeClaim, canView func(string) bool) claimUsage {
	ns := claim.Namespace
	usage := claimUsage{UID: string(claim.UID), Complete: true, References: []claimReference{}}
	add := func(kind string, obj *meta.ObjectMeta, status string, spec *core.PodSpec, templates []core.PersistentVolumeClaim) {
		if obj.Namespace != ns {
			return
		}
		volumes := map[string]bool{}
		for _, v := range spec.Volumes {
			if source := v.PersistentVolumeClaim; source != nil && source.ClaimName == claim.Name {
				volumes[v.Name] = source.ReadOnly
			}
			if kind == "Pod" && v.Ephemeral != nil && obj.Name+"-"+v.Name == claim.Name && meta.IsControlledBy(claim, obj) {
				volumes[v.Name] = false
			}
		}
		// StatefulSet claims may outlive every Pod, including after scale-to-zero.
		// Report a name match as a possible dependency, never as a live mount.
		byName := false
		for _, t := range templates {
			suffix, ok := strings.CutPrefix(claim.Name, t.Name+"-"+obj.Name+"-")
			if !ok {
				continue
			}
			if ordinal, err := strconv.ParseUint(suffix, 10, 32); err == nil && suffix == strconv.FormatUint(ordinal, 10) {
				volumes[t.Name] = false
				byName = true
			}
		}
		if len(volumes) == 0 {
			return
		}
		if obj.DeletionTimestamp != nil {
			status = "Terminating"
		} else if status == "" {
			status = "Unknown"
		}
		usage.References = append(usage.References, claimReference{
			Kind: kind, Name: obj.Name, Status: status, ByName: byName, Mounts: claimMounts(spec, volumes),
		})
	}
	scanClaimReferences(ctx, &usage, canView("pods"), client.CoreV1().Pods(ns).List, func(list *core.PodList) {
		for i := range list.Items {
			p := &list.Items[i]
			add("Pod", &p.ObjectMeta, k8s.PodState(p), &p.Spec, nil)
		}
	})
	scanClaimReferences(ctx, &usage, canView("deployments"), client.AppsV1().Deployments(ns).List, func(list *apps.DeploymentList) {
		for i := range list.Items {
			d := &list.Items[i]
			add("Deployment", &d.ObjectMeta, k8s.DeploymentState(d), &d.Spec.Template.Spec, nil)
		}
	})
	scanClaimReferences(ctx, &usage, canView("statefulsets"), client.AppsV1().StatefulSets(ns).List, func(list *apps.StatefulSetList) {
		for i := range list.Items {
			s := &list.Items[i]
			add("StatefulSet", &s.ObjectMeta, claimReplicaStatus(s.Spec.Replicas, s.Status.ReadyReplicas), &s.Spec.Template.Spec, s.Spec.VolumeClaimTemplates)
		}
	})
	scanClaimReferences(ctx, &usage, canView("daemonsets"), client.AppsV1().DaemonSets(ns).List, func(list *apps.DaemonSetList) {
		for i := range list.Items {
			d := &list.Items[i]
			status := "Unknown"
			if d.Status.DesiredNumberScheduled > 0 {
				status = claimReplicaStatus(&d.Status.DesiredNumberScheduled, d.Status.NumberReady)
			}
			add("DaemonSet", &d.ObjectMeta, status, &d.Spec.Template.Spec, nil)
		}
	})
	scanClaimReferences(ctx, &usage, canView("replicasets"), client.AppsV1().ReplicaSets(ns).List, func(list *apps.ReplicaSetList) {
		for i := range list.Items {
			r := &list.Items[i]
			add("ReplicaSet", &r.ObjectMeta, claimReplicaStatus(r.Spec.Replicas, r.Status.ReadyReplicas), &r.Spec.Template.Spec, nil)
		}
	})
	scanClaimReferences(ctx, &usage, canView("jobs"), client.BatchV1().Jobs(ns).List, func(list *batch.JobList) {
		for i := range list.Items {
			j := &list.Items[i]
			status := "Unknown"
			if j.Spec.Suspend != nil && *j.Spec.Suspend {
				status = "Suspended"
			} else if j.Status.Active > 0 {
				status = "Running"
			}
			for _, condition := range j.Status.Conditions {
				if condition.Status == core.ConditionTrue && (condition.Type == batch.JobComplete || condition.Type == batch.JobFailed) {
					status = string(condition.Type)
				}
			}
			add("Job", &j.ObjectMeta, status, &j.Spec.Template.Spec, nil)
		}
	})
	scanClaimReferences(ctx, &usage, canView("cronjobs"), client.BatchV1().CronJobs(ns).List, func(list *batch.CronJobList) {
		for i := range list.Items {
			j := &list.Items[i]
			status := "Scheduled"
			if j.Spec.Suspend != nil && *j.Spec.Suspend {
				status = "Suspended"
			}
			add("CronJob", &j.ObjectMeta, status, &j.Spec.JobTemplate.Spec.Template.Spec, nil)
		}
	})
	return usage
}

func claimReplicaStatus(desired *int32, ready int32) string {
	switch {
	case desired == nil:
		return "Unknown"
	case *desired == 0:
		return "Stopped"
	case *desired == ready:
		return "Active"
	default:
		return "NotReady"
	}
}

func claimMounts(spec *core.PodSpec, volumes map[string]bool) []claimMount {
	result := []claimMount{}
	appendMounts := func(container string, mounts []core.VolumeMount, devices []core.VolumeDevice) {
		for _, m := range mounts {
			if readOnly, ok := volumes[m.Name]; ok {
				result = append(result, claimMount{Container: container, Path: m.MountPath, ReadOnly: readOnly || m.ReadOnly})
			}
		}
		for _, d := range devices {
			if readOnly, ok := volumes[d.Name]; ok {
				result = append(result, claimMount{Container: container, Path: d.DevicePath, ReadOnly: readOnly})
			}
		}
	}
	for _, c := range spec.InitContainers {
		appendMounts(c.Name, c.VolumeMounts, c.VolumeDevices)
	}
	for _, c := range spec.Containers {
		appendMounts(c.Name, c.VolumeMounts, c.VolumeDevices)
	}
	for _, c := range spec.EphemeralContainers {
		appendMounts(c.Name, c.VolumeMounts, c.VolumeDevices)
	}
	return result
}
