package appcenter

import (
	"fmt"
	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	core "k8s.io/api/core/v1"
	network "k8s.io/api/networking/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"strings"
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
				if v.DeletionTimestamp == nil {
					claims = append(claims, gin.H{"name": v.Name, "status": v.Status.Phase, "size": v.Spec.Resources.Requests.Storage().String()})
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
	response.Success(c, gin.H{"classes": classes, "ingresses": ingresses, "claims": claims, "registries": registries, "certs": certs, "warnings": warnings, "grants": grants})
}

func (r *request) checkClaim(s *storage) error {
	if s.Existing != "" {
		if !r.can("pvcs", "view") {
			return fmt.Errorf("没有查看数据卷的权限")
		}
		v, err := r.client.CoreV1().PersistentVolumeClaims(r.ns).Get(r.ctx, s.Existing, meta.GetOptions{})
		if err != nil || v.DeletionTimestamp != nil || v.Status.Phase == core.ClaimLost {
			return fmt.Errorf("所选数据卷不可用")
		}
		if !r.can("pods", "view") {
			return fmt.Errorf("无法检查数据卷是否正在使用，请联系管理员")
		}
		pods, err := r.client.CoreV1().Pods(r.ns).List(r.ctx, meta.ListOptions{})
		if err != nil {
			return fmt.Errorf("无法核实数据卷占用，请稍后再试")
		}
		for _, pod := range pods.Items {
			if pod.Status.Phase == core.PodSucceeded || pod.Status.Phase == core.PodFailed {
				continue
			}
			for _, vol := range pod.Spec.Volumes {
				if vol.PersistentVolumeClaim != nil && vol.PersistentVolumeClaim.ClaimName == s.Existing {
					return fmt.Errorf("已有实例使用此卷，请勿重复挂载")
				}
			}
		}
		return nil
	}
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
	var in install
	if !bind(c, &in) {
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
	b, err := in.build(r.ns)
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
		if err != nil || s.Type != core.SecretTypeDockerConfigJson {
			response.BadRequest(c, "镜像仓库凭据不可用")
			return
		}
	}
	if in.Storage != nil {
		if err := r.checkClaim(in.Storage); err != nil {
			response.BadRequest(c, err.Error())
			return
		}
	}
	if b.hpa != nil && !r.require(c, "hpas", "create") {
		return
	}
	var ing *network.Ingress
	if in.Access == "domain" {
		if !r.require(c, "ingresses", "create") {
			return
		}
		ing, err = r.ingress(in, b.service, "")
		if err != nil {
			response.BadRequest(c, err.Error())
			return
		}
	}
	var jobs []creation
	coreAPI := r.client.CoreV1()
	if b.claim != nil {
		jobs = append(jobs, creation{"数据卷 " + b.claim.Name, func(o meta.CreateOptions) error {
			_, e := coreAPI.PersistentVolumeClaims(r.ns).Create(r.ctx, b.claim, o)
			return e
		}})
	}
	if b.secret != nil {
		jobs = append(jobs, creation{"敏感变量 " + b.secret.Name, func(o meta.CreateOptions) error { _, e := coreAPI.Secrets(r.ns).Create(r.ctx, b.secret, o); return e }})
	}
	var uid string
	jobs = append(jobs, creation{"应用 " + in.Name, func(o meta.CreateOptions) error {
		d, e := r.client.AppsV1().Deployments(r.ns).Create(r.ctx, b.deployment, o)
		if e == nil && len(o.DryRun) == 0 {
			uid = string(d.UID)
		}
		return e
	}}, creation{"访问入口 " + in.Name, func(o meta.CreateOptions) error {
		if uid != "" {
			b.service.Labels[ownedBy] = uid
		}
		_, e := coreAPI.Services(r.ns).Create(r.ctx, b.service, o)
		return e
	}})
	if ing != nil {
		jobs = append(jobs, creation{"域名 " + in.Domain, func(o meta.CreateOptions) error {
			if uid != "" {
				ing.Labels[ownedBy] = uid
			}
			_, e := r.client.NetworkingV1().Ingresses(r.ns).Create(r.ctx, ing, o)
			return e
		}})
	}
	if b.hpa != nil {
		jobs = append(jobs, creation{"自动扩容", func(o meta.CreateOptions) error {
			if uid != "" {
				b.hpa.Labels[ownedBy] = uid
			}
			_, e := r.client.AutoscalingV2().HorizontalPodAutoscalers(r.ns).Create(r.ctx, b.hpa, o)
			return e
		}})
	}
	// Recheck admission on submit. A successful preview never grants future rights.
	names := []string{}
	for _, j := range jobs {
		if err := j.run(meta.CreateOptions{DryRun: []string{meta.DryRunAll}}); err != nil {
			fail(c, "预检"+j.name, err)
			return
		}
		names = append(names, j.name)
	}
	if dry {
		warnings := r.capacityWarnings(b)
		if in.Storage != nil {
			warnings = append(warnings, "使用独占数据卷，更新版本会先停止旧实例。卸载保留数据卷，数据卷不等同于备份")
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
	for i, j := range jobs {
		if err := j.run(meta.CreateOptions{}); err != nil {
			response.SuccessWithMessage(c, stepError(j.name, err), gin.H{"partial": true, "completed": names[:i], "remaining": names[i:], "uid": uid})
			return
		}
	}
	response.Created(c, gin.H{"completed": names, "uid": uid})
}
