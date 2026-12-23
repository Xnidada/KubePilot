package appcenter

import (
	"path"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/utils/ptr"
)

type version struct {
	UID        string `json:"uid"`
	Generation int64  `json:"generation"`
}

func (v version) matches(d *apps.Deployment) bool {
	return d.DeletionTimestamp == nil && v.UID != "" && string(d.UID) == v.UID && d.Generation == v.Generation
}

// Work from the current object. Updating an image must not rewrite other
// containers, probes, environment sources, volumes, affinities or annotations.
func (r *request) change(c *gin.Context) {
	var in struct {
		version
		Container  string     `json:"container"`
		Image      string     `json:"image"`
		Resources  *capacity  `json:"resources"`
		Env        []envInput `json:"env"`
		Restart    bool       `json:"restart"`
		Storage    *storage   `json:"storage"`
		PullSecret string     `json:"pullSecret"`
	}
	if !bind(c, &in) || !r.require(c, "deployments", "view") {
		return
	}
	api := r.client.AppsV1().Deployments(r.ns)
	d, err := api.Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil {
		fail(c, "读取应用", err)
		return
	}
	if !in.matches(d) {
		response.Error(c, 409, "应用已变更，请刷新后重新查看差异")
		return
	}
	p := &d.Spec.Template.Spec
	var ct *core.Container
	for i := range p.Containers {
		if p.Containers[i].Name == in.Container {
			ct = &p.Containers[i]
		}
	}
	if ct == nil {
		response.BadRequest(c, "请指定要修改的容器")
		return
	}
	if in.Image != "" {
		if !validateImage(in.Image) {
			response.BadRequest(c, "请填写有效镜像名称和版本")
			return
		}
		ct.Image = in.Image
	}
	if in.PullSecret != "" {
		if !r.require(c, "secrets", "view") {
			return
		}
		if len(validation.IsDNS1123Subdomain(in.PullSecret)) != 0 {
			response.BadRequest(c, "仓库凭据名称无效")
			return
		}
		s, err := r.client.CoreV1().Secrets(r.ns).Get(r.ctx, in.PullSecret, meta.GetOptions{})
		if err != nil || s.DeletionTimestamp != nil || s.Type != core.SecretTypeDockerConfigJson {
			response.BadRequest(c, "镜像仓库凭据不可用")
			return
		}
		ref := core.LocalObjectReference{Name: in.PullSecret}
		if !slices.Contains(p.ImagePullSecrets, ref) {
			p.ImagePullSecrets = append(p.ImagePullSecrets, ref)
		}
	}
	if in.Resources != nil {
		res, err := in.Resources.resources()
		if err != nil {
			response.BadRequest(c, err.Error())
			return
		}
		if ct.Resources.Requests == nil {
			ct.Resources.Requests = core.ResourceList{}
		}
		if ct.Resources.Limits == nil {
			ct.Resources.Limits = core.ResourceList{}
		}
		for k, v := range res.Requests {
			ct.Resources.Requests[k] = v
		}
		for k, v := range res.Limits {
			ct.Resources.Limits[k] = v
		}
	}
	if in.Restart {
		if d.Spec.Template.Annotations == nil {
			d.Spec.Template.Annotations = map[string]string{}
		}
		d.Spec.Template.Annotations["kubectl.kubernetes.io/restartedAt"] = time.Now().UTC().Format(time.RFC3339Nano)
	}
	if in.Storage != nil {
		if in.Storage.Existing == "" || in.Storage.validate() != nil || ptr.Deref(d.Spec.Replicas, 1) > 1 {
			response.BadRequest(c, "请为单实例应用选择已有数据卷和有效的绝对路径")
			return
		}
		if !r.ensureNoPolicy(c, d.Name) {
			return
		}
		if _, err := r.existingClaim(in.Storage, "", true); err != nil {
			response.BadRequest(c, err.Error())
			return
		}
		for _, m := range ct.VolumeMounts {
			existing, proposed := strings.TrimSuffix(path.Clean(m.MountPath), "/")+"/", in.Storage.Mount+"/"
			if strings.HasPrefix(existing, proposed) || strings.HasPrefix(proposed, existing) {
				response.BadRequest(c, "目录与已有挂载重叠，请选择其他路径")
				return
			}
		}
		for _, v := range p.Volumes {
			if v.Name == "kp-data" || v.PersistentVolumeClaim != nil {
				response.BadRequest(c, "已有数据卷，请在专业模式核对挂载")
				return
			}
		}
		mountData(d, ct, in.Storage.Existing, in.Storage.Mount)
	}
	if err := checkEnv(in.Env); err != nil {
		response.BadRequest(c, err.Error())
		return
	}
	if t := catalogEntry(d.Labels[templateKey]); t != nil && ct.Name == d.Name {
		if err := checkTemplateInputs(t, in.Env, false); err != nil {
			response.BadRequest(c, err.Error())
			return
		}
	}
	secret := applyEnv(r.ns, r.name, uuid.NewString(), ct, in.Env)
	if secret != nil {
		if !r.require(c, "secrets", "create") {
			return
		}
		if _, err = api.Update(r.ctx, d, meta.UpdateOptions{DryRun: []string{meta.DryRunAll}}); err != nil {
			fail(c, "更新预检", err)
			return
		}
		if _, err = r.client.CoreV1().Secrets(r.ns).Create(r.ctx, secret, meta.CreateOptions{}); err != nil {
			fail(c, "保存敏感变量", err)
			return
		}
	}
	updated, err := api.Update(r.ctx, d, meta.UpdateOptions{})
	if err != nil {
		if secret != nil {
			response.Error(c, 409, "已保留新凭据 "+secret.Name+"，应用更新未确认，请刷新核对")
			return
		}
		fail(c, "更新应用", err)
		return
	}
	response.Success(c, gin.H{"generation": updated.Generation, "uid": updated.UID})
}

type ownedResource struct {
	kind, name      string
	uid             types.UID
	resourceVersion string
	delete          func(meta.DeleteOptions) error
}

// Explicit deletion means each resource still requires its own delete grant.
// Data claims, versioned Secrets and external dependencies are always retained.
func (r *request) remove(c *gin.Context) {
	var in struct {
		version
		Confirm string   `json:"confirm"`
		Related []string `json:"related"`
	}
	if !bind(c, &in) || !r.require(c, "deployments", "view") {
		return
	}
	if in.Confirm != r.ns+"/"+r.name {
		response.BadRequest(c, "请输入完整的命名空间和应用名确认卸载")
		return
	}
	api := r.client.AppsV1().Deployments(r.ns)
	d, err := api.Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil {
		fail(c, "读取应用", err)
		return
	}
	if !in.matches(d) {
		response.Error(c, 409, "卸载目标已变更，请重新确认")
		return
	}
	var children []ownedResource
	if d.Labels[managedBy] == "kubepilot" {
		if !r.require(c, "services", "view") || !r.require(c, "ingresses", "view") || !r.require(c, "hpas", "view") {
			return
		}
		svcs := r.client.CoreV1().Services(r.ns)
		ing := r.client.NetworkingV1().Ingresses(r.ns)
		hpa := r.client.AutoscalingV2().HorizontalPodAutoscalers(r.ns)
		if v, err := ing.Get(r.ctx, r.name, meta.GetOptions{}); err == nil {
			if managedIngress(d, v) {
				// Match the current detail page even if the route was repointed
				// after the operator opened the confirmation dialog.
				name := v.Spec.Rules[0].HTTP.Paths[0].Backend.Service.Name
				backend, e := svcs.Get(r.ctx, name, meta.GetOptions{})
				if e != nil && !apierrors.IsNotFound(e) {
					fail(c, "核对域名目标服务", e)
					return
				}
				if e == nil && matches(d, backend) {
					children = append(children, ownedResource{"ingresses", v.Name, v.UID, v.ResourceVersion, func(o meta.DeleteOptions) error { return ing.Delete(r.ctx, v.Name, o) }})
				}
			}
		} else if !apierrors.IsNotFound(err) {
			fail(c, "核对域名", err)
			return
		}
		if v, err := hpa.Get(r.ctx, r.name, meta.GetOptions{}); err == nil {
			if belongs(d, v) && targets(v.Spec.ScaleTargetRef, d.Name) {
				children = append(children, ownedResource{"hpas", v.Name, v.UID, v.ResourceVersion, func(o meta.DeleteOptions) error { return hpa.Delete(r.ctx, v.Name, o) }})
			}
		} else if !apierrors.IsNotFound(err) {
			fail(c, "核对扩容策略", err)
			return
		}
		if v, err := svcs.Get(r.ctx, r.name, meta.GetOptions{}); err == nil {
			if managedService(d, v) {
				children = append(children, ownedResource{"services", v.Name, v.UID, v.ResourceVersion, func(o meta.DeleteOptions) error { return svcs.Delete(r.ctx, v.Name, o) }})
			}
		} else if !apierrors.IsNotFound(err) {
			fail(c, "核对入口", err)
			return
		}
	}
	var names []string
	for _, v := range children {
		if !r.require(c, v.kind, "delete") {
			return
		}
		names = append(names, v.kind+"/"+v.name+"/"+string(v.uid))
	}
	sort.Strings(names)
	sort.Strings(in.Related)
	if !slices.Equal(names, in.Related) {
		response.Error(c, 409, "关联资源已改变，请刷新并重新确认卸载范围")
		return
	}
	deleted := []string{}
	for _, v := range children {
		if err := v.delete(meta.DeleteOptions{Preconditions: &meta.Preconditions{UID: &v.uid, ResourceVersion: &v.resourceVersion}}); err != nil && !apierrors.IsNotFound(err) {
			response.SuccessWithMessage(c, stepError("移除"+v.kind, err), gin.H{"partial": true, "completed": deleted})
			return
		}
		deleted = append(deleted, v.kind+"/"+v.name)
	}
	err = api.Delete(r.ctx, r.name, meta.DeleteOptions{Preconditions: &meta.Preconditions{UID: &d.UID, ResourceVersion: &d.ResourceVersion}})
	if err != nil {
		response.SuccessWithMessage(c, stepError("卸载应用", err), gin.H{"partial": true, "completed": deleted})
		return
	}
	response.Success(c, gin.H{"completed": append(deleted, "deployments/"+d.Name)})
}
