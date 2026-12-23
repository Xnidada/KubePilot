package appcenter

import (
	"fmt"
	"maps"
	"net"
	"slices"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	discovery "k8s.io/api/discovery/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/utils/ptr"
)

func (r *request) detail(c *gin.Context) {
	d, err := r.client.AppsV1().Deployments(r.ns).Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil {
		fail(c, "获取应用", err)
		return
	}
	results := gin.H{"name": d.Name, "namespace": d.Namespace, "uid": d.UID, "generation": d.Generation, "observed": d.Status.ObservedGeneration,
		"status": k8s.DeploymentState(d), "desired": ptr.Deref(d.Spec.Replicas, 1), "ready": d.Status.ReadyReplicas,
		"available": d.Status.AvailableReplicas, "updated": d.Status.UpdatedReplicas, "created": d.CreationTimestamp,
		"managed": d.Labels[managedBy] == "kubepilot", "template": d.Labels[templateKey], "revision": d.Annotations["deployment.kubernetes.io/revision"],
		"access": d.Annotations["kubepilot.io/access"], "strategy": d.Spec.Strategy.Type}
	var warnings []string
	warn := func(msg string) { warnings = append(warnings, msg) }
	containers := []gin.H{}
	volumes := []gin.H{}
	for _, ct := range d.Spec.Template.Spec.Containers {
		env := []gin.H{}
		for _, e := range ct.Env {
			source := "配置值"
			if e.ValueFrom != nil {
				source = "外部引用"
				if e.ValueFrom.SecretKeyRef != nil {
					source = "敏感变量"
				}
			}
			env = append(env, gin.H{"name": e.Name, "source": source})
		}
		var ports []int32
		for _, p := range ct.Ports {
			ports = append(ports, p.ContainerPort)
		}
		containers = append(containers, gin.H{"name": ct.Name, "image": ct.Image, "env": env, "ports": ports, "cpu": ct.Resources.Limits.Cpu().MilliValue(),
			"memory": ct.Resources.Limits.Memory().Value() >> 20, "requestCPU": ct.Resources.Requests.Cpu().MilliValue(), "requestMemory": ct.Resources.Requests.Memory().Value() >> 20})
	}
	results["containers"] = containers
	for _, vol := range d.Spec.Template.Spec.Volumes {
		mounts := []string{}
		for _, ct := range d.Spec.Template.Spec.Containers {
			for _, m := range ct.VolumeMounts {
				if m.Name == vol.Name {
					mounts = append(mounts, ct.Name+" · "+m.MountPath)
				}
			}
		}
		info := gin.H{"name": vol.Name, "mounts": mounts, "type": "其他"}
		switch {
		case vol.PersistentVolumeClaim != nil:
			n := vol.PersistentVolumeClaim.ClaimName
			info["type"] = "PVC"
			info["name"] = n
			if r.can("pvcs", "view") {
				v, err := r.client.CoreV1().PersistentVolumeClaims(r.ns).Get(r.ctx, n, meta.GetOptions{})
				if err != nil {
					warn("无法核实数据卷 " + n + " 是否已绑定")
				} else {
					info["status"] = v.Status.Phase
					info["class"] = v.Spec.StorageClassName
					info["size"] = v.Spec.Resources.Requests.Storage().String()
				}
			}
		case vol.HostPath != nil:
			info["type"] = "HostPath"
		case vol.EmptyDir != nil:
			info["type"] = "EmptyDir"
		case vol.Secret != nil:
			info["type"] = "Secret"
		case vol.ConfigMap != nil:
			info["type"] = "ConfigMap"
		}
		volumes = append(volumes, info)
	}
	results["volumes"] = volumes
	pods, owners, err := r.ownedPods(d)
	if err == nil {
		r.instances(d, pods, owners, results)
	} else {
		warn(err.Error())
	}
	if r.can("services", "view") {
		r.entries(d, pods, results, warn)
	} else {
		warn("未授权查看访问入口")
	}
	if r.can("hpas", "view") {
		list, err := r.client.AutoscalingV2().HorizontalPodAutoscalers(r.ns).List(r.ctx, meta.ListOptions{})
		if err != nil {
			warn("无法检查自动扩容配置")
		} else {
			results["policies"] = []gin.H{}
			for _, h := range list.Items {
				if targets(h.Spec.ScaleTargetRef, d.Name) {
					results["policies"] = append(results["policies"].([]gin.H), gin.H{"name": h.Name, "uid": h.UID, "min": h.Spec.MinReplicas, "max": h.Spec.MaxReplicas, "managed": belongs(d, &h)})
				}
			}
		}
	}
	for _, cond := range d.Status.Conditions {
		if cond.Status == core.ConditionFalse && cond.Type == apps.DeploymentProgressing || cond.Status == core.ConditionTrue && cond.Type == apps.DeploymentReplicaFailure {
			results["reason"] = cond.Reason
		}
	}
	results["warnings"] = warnings
	response.Success(c, results)
}

// Selectors can overlap. Only include Pods whose owner chain ends at this UID.
func (r *request) ownedPods(d *apps.Deployment) (map[types.UID]*core.Pod, map[types.UID]string, error) {
	if !r.can("pods", "view") || !r.can("replicasets", "view") {
		return nil, nil, fmt.Errorf("未授权查看实例及所属版本")
	}
	opt := meta.ListOptions{LabelSelector: meta.FormatLabelSelector(d.Spec.Selector)}
	sets, err := r.client.AppsV1().ReplicaSets(r.ns).List(r.ctx, opt)
	if err != nil {
		return nil, nil, fmt.Errorf("无法确认应用实例归属")
	}
	owners := map[types.UID]string{}
	for _, s := range sets.Items {
		if meta.IsControlledBy(&s, d) {
			owners[s.UID] = s.Annotations["deployment.kubernetes.io/revision"]
		}
	}
	list, err := r.client.CoreV1().Pods(r.ns).List(r.ctx, opt)
	if err != nil {
		return nil, nil, fmt.Errorf("读取实例失败")
	}
	pods := make(map[types.UID]*core.Pod)
	for i := range list.Items {
		p := &list.Items[i]
		if owner := meta.GetControllerOf(p); owner != nil {
			if _, ok := owners[owner.UID]; ok {
				pods[p.UID] = p
			}
		}
	}
	return pods, owners, nil
}

func (r *request) instances(d *apps.Deployment, pods map[types.UID]*core.Pod, owners map[types.UID]string, out gin.H) {
	cpu, memory := int64(0), int64(0)
	measured := 0
	samples := map[string]capacity{}
	if r.metrics != nil && r.can("metrics", "view") {
		opt := meta.ListOptions{LabelSelector: meta.FormatLabelSelector(d.Spec.Selector)}
		metrics, err := r.metrics.MetricsV1beta1().PodMetricses(r.ns).List(r.ctx, opt)
		if err == nil {
			for _, p := range metrics.Items {
				var sum capacity
				for _, ct := range p.Containers {
					sum.CPU += ct.Usage.Cpu().MilliValue()
					sum.Memory += ct.Usage.Memory().Value()
				}
				samples[p.Name] = sum
			}
		}
	}
	items := []gin.H{}
	remainingChecks := 3
	for _, uid := range slices.Sorted(maps.Keys(pods)) {
		p := pods[uid]
		rev := owners[meta.GetControllerOf(p).UID]
		ready, restarts := 0, int32(0)
		reason := ""
		for _, cond := range p.Status.Conditions {
			if cond.Type == core.PodScheduled && cond.Status == core.ConditionFalse {
				reason = cond.Reason
			}
		}
		for _, ct := range p.Status.ContainerStatuses {
			if ct.Ready {
				ready++
			}
			restarts += ct.RestartCount
			if last := ct.LastTerminationState.Terminated; last != nil && last.Reason == "OOMKilled" {
				reason = last.Reason
			}
		}
		containers := []string{}
		for _, ct := range p.Spec.Containers {
			containers = append(containers, ct.Name)
		}
		state := k8s.PodState(p)
		if remainingChecks > 0 && (state == "ImagePullBackOff" || state == "ErrImagePull") {
			if detail := r.pullReason(p); detail != "" {
				reason = detail
			}
			remainingChecks--
		}
		info := gin.H{"name": p.Name, "ready": ready, "total": len(p.Spec.Containers), "status": state, "reason": reason, "revision": rev, "restarts": restarts, "containers": containers}
		if usage, ok := samples[p.Name]; ok {
			cpu += usage.CPU
			memory += usage.Memory
			measured++
			info["cpu"] = usage.CPU
			info["memory"] = usage.Memory >> 20
		}
		items = append(items, info)
	}
	out["pods"] = items
	if measured > 0 {
		out["usage"] = gin.H{"cpu": cpu, "memory": memory >> 20, "measured": measured}
	}
}

// A selector can include other controllers, and dual-stack clusters publish
// the same Pod in multiple slices. Count each verified, ready Pod once.
func (r *request) readyBackends(s *core.Service, pods map[types.UID]*core.Pod) (map[types.UID]*core.Pod, error) {
	if pods == nil {
		return nil, fmt.Errorf("无法确认应用实例归属")
	}
	list, err := r.client.DiscoveryV1().EndpointSlices(r.ns).List(r.ctx, meta.ListOptions{LabelSelector: discovery.LabelServiceName + "=" + s.Name})
	if err != nil {
		return nil, err
	}
	ready := make(map[types.UID]*core.Pod)
	for _, sl := range list.Items {
		if sl.DeletionTimestamp != nil || sl.Labels[discovery.LabelServiceName] != s.Name {
			continue
		}
		if owner := meta.GetControllerOf(&sl); owner != nil && owner.UID != s.UID {
			continue
		}
		for _, ep := range sl.Endpoints {
			ref := ep.TargetRef
			if ref == nil || ref.UID == "" || ref.Kind != "Pod" || ref.Namespace != "" && ref.Namespace != r.ns ||
				len(ep.Addresses) == 0 || !ptr.Deref(ep.Conditions.Ready, true) ||
				!ptr.Deref(ep.Conditions.Serving, true) || ptr.Deref(ep.Conditions.Terminating, false) {
				continue
			}
			p := pods[ref.UID]
			if p == nil || p.DeletionTimestamp != nil || p.Status.Phase != core.PodRunning ||
				ref.Name != "" && ref.Name != p.Name {
				continue
			}
			for _, c := range p.Status.Conditions {
				if c.Type == core.PodReady && c.Status == core.ConditionTrue {
					ready[p.UID] = p
					break
				}
			}
		}
	}
	return ready, nil
}

func (r *request) entries(d *apps.Deployment, pods map[types.UID]*core.Pod, out gin.H, warn func(string)) {
	svcs, err := r.client.CoreV1().Services(r.ns).List(r.ctx, meta.ListOptions{})
	if err != nil {
		warn("访问入口查询失败")
		return
	}
	nodeAddresses := map[string]string{}
	for i := range svcs.Items {
		s := &svcs.Items[i]
		if !matches(d, s) || s.Spec.Type != core.ServiceTypeNodePort || !r.allowed("nodes", "view", "*") {
			continue
		}
		if nodes, err := r.client.CoreV1().Nodes().List(r.ctx, meta.ListOptions{}); err == nil {
			for _, n := range nodes.Items {
				ready := false
				for _, v := range n.Status.Conditions {
					if v.Type == core.NodeReady && v.Status == core.ConditionTrue {
						ready = true
					}
				}
				if !ready {
					continue
				}
				for _, a := range n.Status.Addresses {
					if a.Type == core.NodeInternalIP && net.ParseIP(a.Address) != nil {
						nodeAddresses[n.Name] = a.Address
						break
					}
				}
			}
		}
		break
	}
	names := map[string]bool{}
	byName := map[string]*core.Service{}
	services := []gin.H{}
	for i := range svcs.Items {
		s := &svcs.Items[i]
		if !matches(d, s) {
			continue
		}
		names[s.Name] = true
		byName[s.Name] = s
		info := gin.H{"name": s.Name, "uid": s.UID, "resourceVersion": s.ResourceVersion, "type": s.Spec.Type, "managed": managedService(d, s)}
		backends, err := r.readyBackends(s, pods)
		if err != nil {
			warn("无法核验 " + s.Name + " 的后端实例")
		} else {
			info["endpoints"] = len(backends)
		}
		var node string
		if s.Spec.Type == core.ServiceTypeNodePort {
			local := make(map[string]bool)
			for _, p := range backends {
				local[p.Spec.NodeName] = true
			}
			for _, name := range slices.Sorted(maps.Keys(nodeAddresses)) {
				if s.Spec.ExternalTrafficPolicy != core.ServiceExternalTrafficPolicyLocal || local[name] {
					node = nodeAddresses[name]
					break
				}
			}
		}
		var ports []gin.H
		for _, p := range s.Spec.Ports {
			address := net.JoinHostPort(s.Name+"."+s.Namespace+".svc", strconv.Itoa(int(p.Port)))
			outside := ""
			if s.Spec.Type == core.ServiceTypeNodePort && node != "" && p.NodePort > 0 {
				outside = net.JoinHostPort(node, strconv.Itoa(int(p.NodePort)))
			}
			if s.Spec.Type == core.ServiceTypeLoadBalancer && len(s.Status.LoadBalancer.Ingress) > 0 {
				addr := s.Status.LoadBalancer.Ingress[0]
				host := addr.IP
				if host == "" {
					host = addr.Hostname
				}
				if validHost(host) || net.ParseIP(host) != nil {
					outside = net.JoinHostPort(host, strconv.Itoa(int(p.Port)))
				}
			}
			ports = append(ports, gin.H{"port": p.Port, "nodePort": p.NodePort, "target": p.TargetPort.String(), "internal": address, "external": outside, "protocol": p.Protocol, "appProtocol": ptr.Deref(p.AppProtocol, "")})
		}
		info["ports"] = ports
		services = append(services, info)
	}
	out["services"] = services
	if !r.can("ingresses", "view") {
		warn("未授权查看域名")
		return
	}
	items, err := r.client.NetworkingV1().Ingresses(r.ns).List(r.ctx, meta.ListOptions{})
	if err != nil {
		warn("读取域名失败")
		return
	}
	domains := []gin.H{}
	for i := range items.Items {
		item := &items.Items[i]
		for _, host := range ingressHosts(item, names) {
			valid := ingressPortValid(item, host, byName)
			if !valid {
				warn("域名 " + host + " 的目标服务端口已失效，请重新绑定正确的 TCP 端口")
			}
			tls := ""
			for _, t := range item.Spec.TLS {
				for _, h := range t.Hosts {
					if h == host {
						tls = t.SecretName
					}
				}
			}
			addresses := []string{}
			for _, a := range item.Status.LoadBalancer.Ingress {
				if a.IP != "" {
					addresses = append(addresses, a.IP)
				} else if a.Hostname != "" {
					addresses = append(addresses, a.Hostname)
				}
			}
			domains = append(domains, gin.H{"host": host, "ingress": item.Name, "uid": item.UID, "resourceVersion": item.ResourceVersion, "class": item.Spec.IngressClassName, "tls": tls, "managed": managedIngress(d, item), "addresses": addresses, "backendValid": valid})
		}
	}
	out["domains"] = domains
}
