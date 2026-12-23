package appcenter

import (
	"context"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// The caller cannot supply a URL, address, port, path or headers. Limit
// checks to the managed service and the assigned private IP of a ready
// backing Pod's node. Do not use ambient HTTP proxies or follow redirects.
func nodeHTTPAddress(s *core.Service, p *core.Pod, n *core.Node) string {
	if s.Spec.Type != core.ServiceTypeNodePort || len(s.Spec.Ports) != 1 || s.DeletionTimestamp != nil || p.Spec.NodeName != n.Name || n.Name == "" {
		return ""
	}
	port := s.Spec.Ports[0]
	if port.Protocol != core.ProtocolTCP || port.NodePort < 30000 || port.NodePort > 32767 {
		return ""
	}
	hostIP := net.ParseIP(p.Status.HostIP)
	if hostIP == nil || !hostIP.IsPrivate() {
		return ""
	}
	for _, a := range n.Status.Addresses {
		if a.Type == core.NodeInternalIP && hostIP.Equal(net.ParseIP(a.Address)) {
			return net.JoinHostPort(hostIP.String(), strconv.Itoa(int(port.NodePort)))
		}
	}
	return ""
}

func (r *request) reach(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	for _, res := range []string{"deployments", "pods", "replicasets"} {
		if !r.require(c, res, "view") {
			return
		}
	}
	if !r.allowed("nodes", "view", "*") {
		response.Forbidden(c, "没有核对节点地址的权限，请从用户网络手动验证")
		return
	}
	d, err := r.client.AppsV1().Deployments(r.ns).Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil {
		fail(c, "读取应用", err)
		return
	}
	s, err := r.client.CoreV1().Services(r.ns).Get(r.ctx, r.name, meta.GetOptions{})
	if err != nil || !managedService(d, s) || d.DeletionTimestamp != nil || c.Query("uid") != string(d.UID) || c.Query("serviceUID") != string(s.UID) {
		response.Error(c, 409, "应用入口已变化或不归本应用管理，请刷新")
		return
	}
	pods, _, err := r.ownedPods(d)
	if err != nil {
		fail(c, "确认实例", err)
		return
	}
	ready, err := r.readyBackends(s, pods)
	if err != nil {
		fail(c, "确认入口", err)
		return
	}
	address := ""
	for _, p := range ready {
		if p.Spec.NodeName == "" {
			continue
		}
		n, err := r.client.CoreV1().Nodes().Get(r.ctx, p.Spec.NodeName, meta.GetOptions{})
		if err == nil {
			address = nodeHTTPAddress(s, p, n)
		}
		if address != "" {
			break
		}
	}
	if address == "" {
		response.Success(c, gin.H{"status": "unknown", "reason": "尚无可验证的就绪实例或标准内网节点地址"})
		return
	}
	ctx, cancel := context.WithTimeout(r.ctx, 4*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, "http://"+address+"/", nil)
	if err != nil {
		response.BadRequest(c, "无法验证当前入口")
		return
	}
	client := http.Client{
		Transport:     &http.Transport{Proxy: nil, DisableKeepAlives: true, MaxResponseHeaderBytes: 64 << 10},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		response.Success(c, gin.H{"status": "unknown", "reason": "平台未收到 HTTP 响应，请核对服务协议与网络"})
		return
	}
	resp.Body.Close()
	response.Success(c, gin.H{"status": "responded", "code": resp.StatusCode, "address": address})
}
