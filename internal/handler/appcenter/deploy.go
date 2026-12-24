package appcenter

import (
	"fmt"
	"slices"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	core "k8s.io/api/core/v1"
	network "k8s.io/api/networking/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/utils/ptr"
)

func (r *request) options(c *gin.Context) {
	classes, ingresses, claims, registries, certs := []gin.H{}, []string{}, []gin.H{}, []string{}, []string{}
	var warnings []string
	if r.can("pvcs", "view") {
		items, err := r.client.CoreV1().PersistentVolumeClaims(r.ns).List(r.ctx, meta.ListOptions{})
		if err != nil {
			warnings = append(warnings, "无法读取已有数据卷")
		} else {
			for _, v := range items.Items {
				if writableClaim(&v) {
					claims = append(claims, gin.H{"name": v.Name, "uid": v.UID, "status": v.Status.Phase, "size": v.Spec.Resources.Requests.Storage().String(),
						"class": ptr.Deref(v.Spec.StorageClassName, ""), "sourceApp": v.Labels[application]})
				}
			}
		}
	}
	if r.allowed("storageclasses", "view", "*") {
		items, err := r.client.StorageV1().StorageClasses().List(r.ctx, meta.ListOptions{})
		if err != nil {
			warnings = append(warnings, "存储类型读取失败")
		} else {
			for _, v := range items.Items {
				classes = append(classes, gin.H{"name": v.Name, "default": v.Annotations["storageclass.kubernetes.io/is-default-class"] == "true", "reclaim": v.ReclaimPolicy, "local": strings.Contains(v.Provisioner, "local")})
			}
		}
	}
	if r.can("ingresses", "view") {
		if items, err := r.client.NetworkingV1().IngressClasses().List(r.ctx, meta.ListOptions{}); err == nil {
			for _, v := range items.Items {
				ingresses = append(ingresses, v.Name)
			}
		} else {
			warnings = append(warnings, "无法检查域名入口控制器")
		}
	}
	if r.can("secrets", "view") {
		for kind, out := range map[core.SecretType]*[]string{core.SecretTypeDockerConfigJson: &registries, core.SecretTypeTLS: &certs} {
			if items, err := r.client.CoreV1().Secrets(r.ns).List(r.ctx, meta.ListOptions{FieldSelector: "type=" + string(kind)}); err == nil {
				for _, v := range items.Items {
					if v.Type == kind {
						*out = append(*out, v.Name)
					}
				}
			} else {
				warnings = append(warnings, "凭据列表读取失败")
			}
		}
	}
	grants := map[string]bool{}
	for _, pair := range [][2]string{{"deployments", "create"}, {"services", "create"}, {"secrets", "create"}, {"ingresses", "create"}, {"pvcs", "create"}, {"hpas", "create"}, {"appstore", "create"}} {
		grants[pair[0]] = r.can(pair[0], pair[1])
	}
	// Storage and scaling both require a check for existing HPA policies.
	grants["view_hpas"] = r.can("hpas", "view")
	grants["reuse_claim"] = grants["view_hpas"] && r.can("pvcs", "view") && r.can("pods", "view")
	grants["view_secrets"] = r.can("secrets", "view")
	response.Success(c, gin.H{"classes": classes, "ingresses": ingresses, "claims": claims, "registries": registries, "certs": certs, "warnings": warnings, "grants": grants})
}

func writableClaim(v *core.PersistentVolumeClaim) bool {
	if v.DeletionTimestamp != nil || v.Status.Phase == core.ClaimLost ||
		v.Spec.VolumeMode != nil && *v.Spec.VolumeMode == core.PersistentVolumeBlock {
		return false
	}
	return len(v.Spec.AccessModes) == 0 || slices.ContainsFunc(v.Spec.AccessModes, func(m core.PersistentVolumeAccessMode) bool {
		return m == core.ReadWriteOnce || m == core.ReadWriteOncePod || m == core.ReadWriteMany
	})
}

func (r *request) existingClaim(s *storage, expected types.UID, checkUse bool) (*core.PersistentVolumeClaim, error) {
	if !r.can("pvcs", "view") {
		return nil, fmt.Errorf("没有查看数据卷的权限")
	}
	v, err := r.client.CoreV1().PersistentVolumeClaims(r.ns).Get(r.ctx, s.Existing, meta.GetOptions{})
	if err != nil || !writableClaim(v) || s.UID != "" && string(v.UID) != s.UID || expected != "" && v.UID != expected {
		return nil, fmt.Errorf("所选数据卷已变更或不支持文件读写，请刷新核对")
	}
	if checkUse {
		if !r.can("pods", "view") {
			return nil, fmt.Errorf("无法检查数据卷是否正在使用，请联系管理员")
		}
		used, err := k8s.ClaimInUse(r.ctx, r.client, r.ns, s.Existing)
		if err != nil {
			return nil, fmt.Errorf("无法核实数据卷占用，请稍后再试")
		}
		if used {
			return nil, fmt.Errorf("仍有实例或工作负载引用此卷，包括已暂停的应用，请勿重复挂载")
		}
	}
	return v, nil
}

func (r *request) checkStorageClass(s *storage) error {
	if !r.can("pvcs", "create") {
		return fmt.Errorf("缺少创建数据卷的权限")
	}
	if s.Class != "" && !r.allowed("storageclasses", "view", "*") {
		return fmt.Errorf("无权指定存储类型，请选择默认存储")
	}
	items, err := r.client.StorageV1().StorageClasses().List(r.ctx, meta.ListOptions{})
	if err != nil {
		return fmt.Errorf("无法确认可用存储，请联系管理员")
	}
	for _, v := range items.Items {
		if (s.Class == "" && v.Annotations["storageclass.kubernetes.io/is-default-class"] == "true") || v.Name == s.Class {
			return nil
		}
	}
	return fmt.Errorf("未找到可用存储类型，请选择已有数据卷或联系管理员配置动态存储")
}

func (r *request) capacityWarnings(d *bundle) []string {
	var out []string
	if !r.allowed("nodes", "view", "*") || !r.allowed("pods", "view", "*") {
		return []string{"无集群容量查看权限，将由调度器核定资源余量"}
	}
	nodes, err := r.client.CoreV1().Nodes().List(r.ctx, meta.ListOptions{})
	if err != nil {
		return []string{"未能读取节点余量，请确认可调度资源"}
	}
	pods, err := r.client.CoreV1().Pods("").List(r.ctx, meta.ListOptions{})
	if err != nil {
		return []string{"无法估算资源余量，请确认可调度资源"}
	}
	free := map[string]capacity{}
	for _, n := range nodes.Items {
		if n.Spec.Unschedulable {
			continue
		}
		for _, cond := range n.Status.Conditions {
			if cond.Type == core.NodeReady && cond.Status == core.ConditionTrue {
				free[n.Name] = capacity{n.Status.Allocatable.Cpu().MilliValue(), n.Status.Allocatable.Memory().Value()}
			}
		}
	}
	for _, p := range pods.Items {
		left, ok := free[p.Spec.NodeName]
		if !ok || p.Status.Phase == core.PodFailed || p.Status.Phase == core.PodSucceeded {
			continue
		}
		for _, ct := range p.Spec.Containers {
			left.CPU -= ct.Resources.Requests.Cpu().MilliValue()
			left.Memory -= ct.Resources.Requests.Memory().Value()
		}
		free[p.Spec.NodeName] = left
	}
	want := d.deployment.Spec.Template.Spec.Containers[0].Resources.Requests
	slots := int64(0)
	for _, left := range free {
		slots += max(0, min(left.CPU/want.Cpu().MilliValue(), left.Memory/want.Memory().Value()))
	}
	if slots < int64(*d.deployment.Spec.Replicas) {
		out = append(out, "估算剩余资源无法容纳全部实例。建议降低规格或减少实例，最终结果以集群调度为准")
	}
	return out
}

func (r *request) preview(c *gin.Context) { r.installApp(c, true) }
func (r *request) deploy(c *gin.Context)  { r.installApp(c, false) }

type creation struct {
	name string
	run  func(meta.CreateOptions) error
}

func (r *request) installApp(c *gin.Context, dry bool) {
	var payload struct {
		install
		Resume *resumeHandle `json:"resume"`
	}
	if !bind(c, &payload) {
		return
	}
	in := payload.install
	p, ok := r.recall(c, in, payload.Resume, false)
	if !ok || dry && payload.Resume != nil {
		response.Error(c, 409, expiredRetry)
		return
	}
	if in.Template != "" {
		if !r.catalog {
			response.BadRequest(c, "应用商店未启用")
			return
		}
		if !r.require(c, "appstore", "create") || !r.require(c, "appstore", "view") {
			return
		}
	}
	if !r.require(c, "services", "create") {
		return
	}
	b, err := in.buildFor(r.ns, p.instance)
	if err != nil {
		response.BadRequest(c, err.Error())
		return
	}
	if b.secret != nil && !r.require(c, "secrets", "create") {
		return
	}
	if in.PullSecret != "" {
		if !r.require(c, "secrets", "view") {
			return
		}
		if len(validation.IsDNS1123Subdomain(in.PullSecret)) != 0 {
			response.BadRequest(c, "请选择有效的镜像仓库凭据")
			return
		}
		s, err := r.client.CoreV1().Secrets(r.ns).Get(r.ctx, in.PullSecret, meta.GetOptions{})
		if err != nil || s.DeletionTimestamp != nil || s.Type != core.SecretTypeDockerConfigJson {
			response.BadRequest(c, "镜像仓库凭据不可用")
			return
		}
	}
	if in.Storage != nil {
		if b.claim != nil && !r.require(c, "pvcs", "create") {
			return
		}
		if b.claim != nil && p.claim == "" {
			err = r.checkStorageClass(in.Storage)
		} else {
			s := *in.Storage
			if b.claim != nil {
				s.Existing = b.claim.Name
			}
			var claim *core.PersistentVolumeClaim
			claim, err = r.existingClaim(&s, p.claim, p.deployment == "")
			if err == nil {
				if b.claim != nil && !p.owns(claim, in.Name, p.claim) {
					response.Error(c, 409, "原申请的数据卷已变化，请核对同名资源")
					return
				}
				if sub := databaseSubPath(in.Template); sub != "" {
					layout := claim.Annotations[dataLayout]
					if b.claim != nil && layout != sub || layout != "" && layout != sub {
						response.Error(c, 409, "数据卷目录与数据库模板不一致，请核对原应用和数据目录")
						return
					}
					if layout == sub {
						b.deployment.Spec.Template.Spec.Containers[0].VolumeMounts[0].SubPath = sub
					}
				}
				p.claim = claim.UID
			}
		}
		if err != nil {
			response.BadRequest(c, err.Error())
			return
		}
	}
	if b.hpa != nil && !r.require(c, "hpas", "create") {
		return
	}
	if in.Storage != nil || b.hpa != nil {
		if !r.ensureNoPolicy(c, in.Name) {
			return
		}
	}
	if payload.Resume != nil {
		if err := r.checkCompleted(in, b, p); err != nil {
			response.Error(c, 409, err.Error())
			return
		}
	}
	var ing *network.Ingress
	if in.Access == "domain" {
		if !r.require(c, "ingresses", "create") {
			return
		}
		ing, err = r.ingress(in, b.service, string(p.deployment))
		if err != nil {
			response.BadRequest(c, err.Error())
			return
		}
	}
	var jobs []creation
	coreAPI := r.client.CoreV1()
	if b.claim != nil {
		jobs = append(jobs, creation{"数据卷 " + b.claim.Name, func(o meta.CreateOptions) error {
			v, e := coreAPI.PersistentVolumeClaims(r.ns).Create(r.ctx, b.claim, o)
			if e == nil && len(o.DryRun) == 0 {
				p.claim = v.UID
			}
			return e
		}})
	}
	if b.secret != nil {
		jobs = append(jobs, creation{"敏感变量 " + b.secret.Name, func(o meta.CreateOptions) error {
			v, e := coreAPI.Secrets(r.ns).Create(r.ctx, b.secret, o)
			if e == nil && len(o.DryRun) == 0 {
				p.secret = v.UID
			}
			return e
		}})
	}
	jobs = append(jobs, creation{"应用 " + in.Name, func(o meta.CreateOptions) error {
		d, e := r.client.AppsV1().Deployments(r.ns).Create(r.ctx, b.deployment, o)
		if e == nil && len(o.DryRun) == 0 {
			p.deployment, p.generation = d.UID, d.Generation
		}
		return e
	}}, creation{"访问入口 " + in.Name, func(o meta.CreateOptions) error {
		if p.deployment != "" {
			b.service.Labels[ownedBy] = string(p.deployment)
		}
		v, e := coreAPI.Services(r.ns).Create(r.ctx, b.service, o)
		if e == nil && len(o.DryRun) == 0 {
			p.service = v.UID
		}
		return e
	}})
	if ing != nil {
		jobs = append(jobs, creation{"域名 " + in.Domain, func(o meta.CreateOptions) error {
			if p.deployment != "" {
				ing.Labels[ownedBy] = string(p.deployment)
			}
			v, e := r.client.NetworkingV1().Ingresses(r.ns).Create(r.ctx, ing, o)
			if e == nil && len(o.DryRun) == 0 {
				p.ingress, p.ingressGeneration = v.UID, v.Generation
			}
			return e
		}})
	}
	if b.hpa != nil {
		jobs = append(jobs, creation{"自动扩容", func(o meta.CreateOptions) error {
			if p.deployment != "" {
				b.hpa.Labels[ownedBy] = string(p.deployment)
			}
			_, e := r.client.AutoscalingV2().HorizontalPodAutoscalers(r.ns).Create(r.ctx, b.hpa, o)
			return e
		}})
	}
	// Recheck admission on submit. A successful preview never grants future rights.
	names := []string{}
	for i, j := range jobs {
		names = append(names, j.name)
		if i < p.completed {
			continue
		}
		if err := j.run(meta.CreateOptions{DryRun: []string{meta.DryRunAll}}); err != nil {
			fail(c, "预检"+j.name, err)
			return
		}
	}
	if dry {
		warnings := r.capacityWarnings(b)
		if in.Storage != nil {
			warnings = append(warnings, "使用独占数据卷，更新版本会先停止旧实例。卸载保留数据卷，数据卷不等同于备份")
			if in.Storage.Existing != "" {
				warnings = append(warnings, "新应用可读写已有数据。请核对原应用、版本和数据目录，数据库的初始化密码不会重置已有账号")
			}
		}
		if in.Access == "node" || in.Access == "external" {
			warnings = append(warnings, "端口的实际可达范围取决于节点网络和防火墙，请核对是否会暴露到公网")
		}
		if in.Access == "external" {
			warnings = append(warnings, "需要集群提供负载均衡器，可能产生云资源费用。分配地址前无法访问")
		}
		if in.Template != "" && in.Image != catalogEntry(in.Template).Image {
			warnings = append(warnings, "使用了自定义模板镜像，请确认版本兼容已有数据和启动参数")
		}
		response.Success(c, gin.H{"steps": names, "warnings": warnings})
		return
	}
	if payload.Resume != nil {
		if _, ok := r.recall(c, in, payload.Resume, true); !ok {
			response.Error(c, 409, expiredRetry)
			return
		}
	}
	for i, j := range jobs {
		if i < p.completed {
			continue
		}
		if err := j.run(meta.CreateOptions{}); err != nil {
			if i == 0 {
				fail(c, j.name, err)
				return
			}
			p.completed = i
			data := gin.H{"partial": true, "completed": names[:i], "remaining": names[i:], "uid": p.deployment}
			if h := r.remember(c, in, p); h != nil {
				data["resume"] = h
			}
			response.SuccessWithMessage(c, stepError(j.name, err), data)
			return
		}
	}
	response.Created(c, gin.H{"completed": names, "uid": p.deployment})
}
