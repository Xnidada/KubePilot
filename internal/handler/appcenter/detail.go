package appcenter

import (
	"net"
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
	if r.can("pods", "view") && r.can("replicasets", "view") {
		r.instances(d, results, warn)
	} else {
		warn("未授权查看实例及所属版本")
	}
	if r.can("services", "view") {
		r.entries(d, results, warn)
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
				if h.Spec.ScaleTargetRef.Kind == "Deployment" && h.Spec.ScaleTargetRef.Name == d.Name {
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
func (r *request) instances(d *apps.Deployment, out gin.H, warn func(string)) {
	opt := meta.ListOptions{LabelSelector: meta.FormatLabelSelector(d.Spec.Selector)}
	sets, err := r.client.AppsV1().ReplicaSets(r.ns).List(r.ctx, opt)
	if err != nil {
		warn("无法确认应用实例归属")
		return
	}
	owners := map[types.UID]string{}
	for _, s := range sets.Items {
		if meta.IsControlledBy(&s, d) {
			owners[s.UID] = s.Annotations["deployment.kubernetes.io/revision"]
		}
	}
	list, err := r.client.CoreV1().Pods(r.ns).List(r.ctx, opt)
	if err != nil {
		warn("读取实例失败")
		return
	}
	cpu, memory := int64(0), int64(0)
	measured := 0
	samples := map[string]capacity{}
	if r.metrics != nil && r.can("metrics", "view") {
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
	for i := range list.Items {
		p := &list.Items[i]
		owner := meta.GetControllerOf(p)
		if owner == nil {
			continue
		}
		rev, ok := owners[owner.UID]
		if !ok {
			continue
		}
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
		info := gin.H{"name": p.Name, "ready": ready, "total": len(p.Spec.Containers), "status": k8s.PodState(p), "reason": reason, "revision": rev, "restarts": restarts, "containers": containers}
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

func (r *request) entries(d *apps.Deployment, out gin.H, warn func(string)) {
	svcs, err := r.client.CoreV1().Services(r.ns).List(r.ctx, meta.ListOptions{})
	if err != nil {
		warn("访问入口查询失败")
		return
	}
	var node string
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
						node = a.Address
						break
					}
				}
				if node != "" {
					break
				}
			}
		}
		break
	}
	names := map[string]bool{}
	services := []gin.H{}
	for i := range svcs.Items {
		s := &svcs.Items[i]
		if !matches(d, s) {
			continue
		}
		names[s.Name] = true
		info := gin.H{"name": s.Name, "uid": s.UID, "type": s.Spec.Type, "managed": belongs(d, s)}
		slices, err := r.client.DiscoveryV1().EndpointSlices(r.ns).List(r.ctx, meta.ListOptions{LabelSelector: discovery.LabelServiceName + "=" + s.Name})
		if err != nil {
			warn("无法核验 " + s.Name + " 的后端实例")
		} else {
			n := 0
			for _, sl := range slices.Items {
				for _, ep := range sl.Endpoints {
					if ptr.Deref(ep.Conditions.Ready, true) && !ptr.Deref(ep.Conditions.Terminating, false) {
						n++
					}
				}
			}
			info["endpoints"] = n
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
			ports = append(ports, gin.H{"port": p.Port, "nodePort": p.NodePort, "target": p.TargetPort.String(), "internal": address, "external": outside, "protocol": p.Protocol})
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
			domains = append(domains, gin.H{"host": host, "ingress": item.Name, "uid": item.UID, "class": item.Spec.IngressClassName, "tls": tls, "managed": belongs(d, item), "addresses": addresses})
		}
	}
	out["domains"] = domains
}
