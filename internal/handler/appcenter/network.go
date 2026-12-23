package appcenter

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	network "k8s.io/api/networking/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/utils/ptr"
)

func buildService(d *apps.Deployment, mode string, port int32) (*core.Service, error) {
	if port < 1 || port > 65535 {
		return nil, fmt.Errorf("请填写有效端口")
	}
	if d.Spec.Selector == nil || len(d.Spec.Selector.MatchLabels) == 0 || len(d.Spec.Selector.MatchExpressions) > 0 {
		return nil, fmt.Errorf("此应用的选择条件较复杂，请在专业模式配置入口")
	}
	t := core.ServiceTypeClusterIP
	switch mode {
	case "internal", "domain":
	case "node":
		t = core.ServiceTypeNodePort
	case "external":
		t = core.ServiceTypeLoadBalancer
	default:
		return nil, fmt.Errorf("请选择访问方式")
	}
	svc := &core.Service{ObjectMeta: metadata(d.Namespace, d.Name), Spec: core.ServiceSpec{
		Type: t, Selector: d.Spec.Selector.MatchLabels, Ports: []core.ServicePort{{Name: "main", Port: port, TargetPort: intstr.FromInt32(port), Protocol: core.ProtocolTCP}},
	}}
	if d.UID != "" {
		svc.Labels[ownedBy] = string(d.UID)
	}
	return svc, nil
}

func matches(d *apps.Deployment, s *core.Service) bool {
	return s.Namespace == d.Namespace && len(s.Spec.Selector) > 0 && labels.SelectorFromSet(s.Spec.Selector).Matches(labels.Set(d.Spec.Template.Labels))
}
func belongs(d *apps.Deployment, obj meta.Object) bool {
	l := obj.GetLabels()
	return d.UID != "" && obj.GetNamespace() == d.Namespace && l[ownedBy] == string(d.UID) && l[managedBy] == "kubepilot" && l[application] == d.Name
}
func validHost(host string) bool {
	return strings.Contains(host, ".") && len(validation.IsDNS1123Subdomain(host)) == 0 && net.ParseIP(host) == nil
}

func (r *request) ingress(input install, service *core.Service, uid string) (*network.Ingress, error) {
	if !validHost(input.Domain) {
		return nil, fmt.Errorf("域名格式无效，请填写完整域名，不含协议和路径")
	}
	if input.IngressClass == "" || len(validation.IsDNS1123Subdomain(input.IngressClass)) != 0 {
		return nil, fmt.Errorf("请选择已安装的域名入口控制器")
	}
	if _, err := r.client.NetworkingV1().IngressClasses().Get(r.ctx, input.IngressClass, meta.GetOptions{}); err != nil {
		return nil, fmt.Errorf("域名入口不可用，请让管理员检查 IngressClass")
	}
	if len(service.Spec.Ports) == 0 {
		return nil, fmt.Errorf("服务缺少端口")
	}
	port := service.Spec.Ports[0].Port
	found := false
	for _, p := range service.Spec.Ports {
		if p.Port == input.Port {
			port = p.Port
			found = true
		}
	}
	if !found && len(service.Spec.Ports) > 1 {
		return nil, fmt.Errorf("服务有多个端口，请指定实际服务端口")
	}
	backend := network.IngressBackend{Service: &network.IngressServiceBackend{Name: service.Name, Port: network.ServiceBackendPort{Number: port}}}
	http := &network.HTTPIngressRuleValue{Paths: []network.HTTPIngressPath{{Path: "/", PathType: ptr.To(network.PathTypePrefix), Backend: backend}}}
	ing := &network.Ingress{ObjectMeta: metadata(r.ns, input.Name), Spec: network.IngressSpec{IngressClassName: &input.IngressClass,
		Rules: []network.IngressRule{{Host: input.Domain, IngressRuleValue: network.IngressRuleValue{HTTP: http}}},
	}}
	if uid != "" {
		ing.Labels[ownedBy] = uid
	}
	if input.TLS != "" {
		if !r.can("secrets", "view") || len(validation.IsDNS1123Subdomain(input.TLS)) != 0 {
			return nil, fmt.Errorf("没有证书查看权限或名称无效")
		}
		secret, err := r.client.CoreV1().Secrets(r.ns).Get(r.ctx, input.TLS, meta.GetOptions{})
		if err != nil || secret.Type != core.SecretTypeTLS {
			return nil, fmt.Errorf("找不到所选 TLS 证书")
		}
		if err := certificate(secret.Data, input.Domain); err != nil {
			return nil, err
		}
		ing.Spec.TLS = []network.IngressTLS{{Hosts: []string{input.Domain}, SecretName: input.TLS}}
	}
	return ing, nil
}

func certificate(data map[string][]byte, domain string) error {
	pair, err := tls.X509KeyPair(data[core.TLSCertKey], data[core.TLSPrivateKeyKey])
	if err != nil {
		return fmt.Errorf("请检查 PEM 证书和配套私钥")
	}
	cert, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil || time.Now().Before(cert.NotBefore) || time.Now().After(cert.NotAfter) {
		return fmt.Errorf("证书无效或不在有效期内")
	}
	if domain != "" && cert.VerifyHostname(domain) != nil {
		return fmt.Errorf("证书未覆盖所填域名")
	}
	return nil
}

func (r *request) credential(c *gin.Context) {
	var in struct{ Name, Kind, Registry, Username, Password, Cert, Key string }
	if !bind(c, &in) {
		return
	}
	if len(validation.IsDNS1123Subdomain(in.Name)) != 0 {
		response.BadRequest(c, "请填写有效的凭据名称")
		return
	}
	s := &core.Secret{ObjectMeta: meta.ObjectMeta{Name: in.Name, Namespace: r.ns}}
	switch in.Kind {
	case "registry":
		u, err := url.Parse("https://" + in.Registry)
		if err != nil || u.Hostname() == "" || u.User != nil || u.Host != in.Registry || in.Username == "" || in.Password == "" {
			response.BadRequest(c, "请填写仓库域名和端口、账号及密码或令牌")
			return
		}
		cfg, _ := json.Marshal(gin.H{"auths": gin.H{in.Registry: gin.H{"auth": base64.StdEncoding.EncodeToString([]byte(in.Username + ":" + in.Password))}}})
		s.Type = core.SecretTypeDockerConfigJson
		s.Data = map[string][]byte{core.DockerConfigJsonKey: cfg}
	case "tls":
		s.Type = core.SecretTypeTLS
		s.Data = map[string][]byte{core.TLSCertKey: []byte(in.Cert), core.TLSPrivateKeyKey: []byte(in.Key)}
		if err := certificate(s.Data, ""); err != nil {
			response.BadRequest(c, err.Error())
			return
		}
	default:
		response.BadRequest(c, "凭据类型无效")
		return
	}
	if _, err := r.client.CoreV1().Secrets(r.ns).Create(r.ctx, s, meta.CreateOptions{}); err != nil {
		fail(c, "保存凭据", err)
		return
	}
	response.Created(c, gin.H{"name": in.Name})
}

// An explicit repair never replaces an existing Service or an unmanaged Ingress.
func (r *request) network(c *gin.Context) {
	var in struct {
		install
		Service   string `json:"service"`
		UID       string `json:"uid"`
		Replace   string `json:"replace"`
		SwitchUID string `json:"switchUID"`
	}
	if !bind(c, &in) || !r.require(c, "deployments", "view") {
		return
	}
	d, err := r.client.AppsV1().Deployments(r.ns).Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil {
		fail(c, "读取应用", err)
		return
	}
	if string(d.UID) != in.UID || in.UID == "" {
		response.Error(c, 409, "目标已变化，请刷新应用")
		return
	}
	in.Name = r.name
	if in.SwitchUID != "" {
		if !r.require(c, "services", "edit") {
			return
		}
		if t := catalogEntry(d.Labels[templateKey]); t != nil && t.Internal && in.Access != "internal" {
			response.BadRequest(c, "此模板仅允许集群内部访问")
			return
		}
		api := r.client.CoreV1().Services(r.ns)
		old, e := api.Get(r.ctx, d.Name, meta.GetOptions{})
		if e != nil || string(old.UID) != in.SwitchUID || !belongs(d, old) || !matches(d, old) || len(old.Spec.Ports) != 1 {
			response.Error(c, 409, "入口不归当前应用独立管理或已更改，请刷新后检查")
			return
		}
		svc, e := buildService(d, in.Access, in.Port)
		if e != nil {
			response.BadRequest(c, e.Error())
			return
		}
		old.Spec.Type = svc.Spec.Type
		old.Spec.Ports[0].TargetPort = intstr.FromInt32(in.Port)
		if svc.Spec.Type == core.ServiceTypeClusterIP {
			old.Spec.Ports[0].NodePort = 0
			old.Spec.ExternalTrafficPolicy = ""
			old.Spec.HealthCheckNodePort = 0
		}
		if svc.Spec.Type != core.ServiceTypeLoadBalancer {
			old.Spec.AllocateLoadBalancerNodePorts = nil
			old.Spec.LoadBalancerClass = nil
		}
		if _, err = api.Update(r.ctx, old, meta.UpdateOptions{}); err != nil {
			fail(c, "修改访问范围", err)
			return
		}
		response.Success(c, gin.H{"service": old.Name})
		return
	}
	if in.Service == "" {
		if !r.require(c, "services", "create") {
			return
		}
		if in.Access == "domain" {
			response.BadRequest(c, "请先创建内部访问入口，再绑定域名")
			return
		}
		if t := catalogEntry(d.Labels[templateKey]); t != nil && t.Internal && in.Access != "internal" {
			response.BadRequest(c, "此模板仅允许集群内部访问")
			return
		}
		svc, err := buildService(d, in.Access, in.Port)
		if err != nil {
			response.BadRequest(c, err.Error())
			return
		}
		if _, err = r.client.CoreV1().Services(r.ns).Create(r.ctx, svc, meta.CreateOptions{}); err != nil {
			fail(c, "添加入口", err)
			return
		}
		response.Created(c, gin.H{"service": svc.Name})
		return
	}
	if len(validation.IsDNS1035Label(in.Service)) != 0 {
		response.BadRequest(c, "无效的服务名")
		return
	}
	if t := catalogEntry(d.Labels[templateKey]); t != nil && t.Internal {
		response.BadRequest(c, "此模板仅允许集群内部访问")
		return
	}
	action := "create"
	if in.Replace != "" {
		action = "edit"
	}
	if !r.require(c, "ingresses", action) {
		return
	}
	svc, err := r.client.CoreV1().Services(r.ns).Get(r.ctx, in.Service, meta.GetOptions{})
	if err != nil || !matches(d, svc) {
		response.BadRequest(c, "服务没有指向当前应用，请刷新后重新选择")
		return
	}
	ing, err := r.ingress(in.install, svc, in.UID)
	if err != nil {
		response.BadRequest(c, err.Error())
		return
	}
	api := r.client.NetworkingV1().Ingresses(r.ns)
	if in.Replace == "" {
		_, err = api.Create(r.ctx, ing, meta.CreateOptions{})
	} else {
		old, getErr := api.Get(r.ctx, ing.Name, meta.GetOptions{})
		if getErr != nil || !belongs(d, old) || string(old.UID) != in.Replace || len(old.Spec.Rules) != 1 || old.Spec.Rules[0].HTTP == nil || len(old.Spec.Rules[0].HTTP.Paths) != 1 {
			response.Error(c, 409, "入口已变更或不归当前应用管理，请使用专业模式")
			return
		}
		old.Spec = ing.Spec
		_, err = api.Update(r.ctx, old, meta.UpdateOptions{})
	}
	if err != nil {
		fail(c, "绑定域名", err)
		return
	}
	response.Success(c, gin.H{"host": in.Domain})
}

func ingressHosts(item *network.Ingress, svcNames map[string]bool) []string {
	var hosts []string
	for _, rule := range item.Spec.Rules {
		if rule.HTTP == nil || !validHost(rule.Host) {
			continue
		}
		for _, p := range rule.HTTP.Paths {
			if p.Backend.Service != nil && svcNames[p.Backend.Service.Name] {
				hosts = append(hosts, rule.Host)
				break
			}
		}
	}
	return hosts
}
func (r *request) dns(c *gin.Context) {
	if !r.require(c, "services", "view") || !r.require(c, "deployments", "view") {
		return
	}
	d, err := r.client.AppsV1().Deployments(r.ns).Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil {
		fail(c, "读取应用", err)
		return
	}
	host, name := c.Query("host"), c.Query("ingress")
	if !validHost(host) || len(validation.IsDNS1123Subdomain(name)) > 0 {
		response.BadRequest(c, "请选择当前应用已绑定的域名")
		return
	}
	ing, err := r.client.NetworkingV1().Ingresses(r.ns).Get(r.ctx, name, meta.GetOptions{})
	if err != nil {
		fail(c, "读取域名", err)
		return
	}
	svcs, err := r.client.CoreV1().Services(r.ns).List(r.ctx, meta.ListOptions{})
	if err != nil {
		fail(c, "读取服务", err)
		return
	}
	names := map[string]bool{}
	for i := range svcs.Items {
		if matches(d, &svcs.Items[i]) {
			names[svcs.Items[i].Name] = true
		}
	}
	if !slices.Contains(ingressHosts(ing, names), host) {
		response.BadRequest(c, "域名未绑定此应用")
		return
	}
	ctx, cancel := context.WithTimeout(r.ctx, 4*time.Second)
	defer cancel()
	ips, err := net.DefaultResolver.LookupHost(ctx, host+".")
	if err != nil || len(ips) == 0 {
		response.Success(c, gin.H{"status": "unresolved", "ips": []string{}})
		return
	}
	state := "resolved"
	for _, addr := range ing.Status.LoadBalancer.Ingress {
		if addr.IP != "" {
			if slices.Contains(ips, addr.IP) {
				state = "matched"
				break
			}
			state = "different"
		}
	}
	response.Success(c, gin.H{"status": state, "ips": ips})
}

func (r *request) autoscale(c *gin.Context) {
	var in struct {
		scalePolicy
		UID string
	}
	if !bind(c, &in) || !r.require(c, "deployments", "view") || !r.require(c, "hpas", "view") {
		return
	}
	d, err := r.client.AppsV1().Deployments(r.ns).Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil {
		fail(c, "读取应用", err)
		return
	}
	if string(d.UID) != in.UID || in.UID == "" {
		response.Error(c, 409, "应用已变化，请刷新")
		return
	}
	for _, v := range d.Spec.Template.Spec.Volumes {
		if v.PersistentVolumeClaim != nil {
			response.BadRequest(c, "持久卷应用请先核对多实例写入策略")
			return
		}
	}
	for _, ct := range d.Spec.Template.Spec.Containers {
		if ct.Resources.Requests.Cpu().IsZero() {
			response.BadRequest(c, "每个容器均需配置 CPU 请求")
			return
		}
	}
	hpa, err := in.build(r.ns, r.name)
	if err != nil {
		response.BadRequest(c, err.Error())
		return
	}
	api := r.client.AutoscalingV2().HorizontalPodAutoscalers(r.ns)
	policies, err := api.List(r.ctx, meta.ListOptions{})
	if err != nil {
		fail(c, "核对扩缩容策略", err)
		return
	}
	for _, v := range policies.Items {
		if v.Spec.ScaleTargetRef.Kind == "Deployment" && v.Spec.ScaleTargetRef.Name == d.Name {
			response.Error(c, 409, "已有扩缩容策略，请在专业模式管理")
			return
		}
	}
	hpa.Labels[ownedBy] = in.UID
	if _, err = api.Create(r.ctx, hpa, meta.CreateOptions{}); err != nil {
		fail(c, "创建自动扩容", err)
		return
	}
	response.Created(c, gin.H{"name": hpa.Name})
}
