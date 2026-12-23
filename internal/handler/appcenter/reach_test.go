package appcenter

import (
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"testing"
)

func TestNodeHTTPAddressBoundToServiceAndPod(t *testing.T) {
	s := &core.Service{Spec: core.ServiceSpec{Type: core.ServiceTypeNodePort, Ports: []core.ServicePort{{Protocol: core.ProtocolTCP, NodePort: 30082}}}}
	n := &core.Node{ObjectMeta: meta.ObjectMeta{Name: "worker"}, Status: core.NodeStatus{Addresses: []core.NodeAddress{{Type: core.NodeInternalIP, Address: "192.168.5.9"}}}}
	p := &core.Pod{Spec: core.PodSpec{NodeName: n.Name}, Status: core.PodStatus{HostIP: "192.168.5.9"}}
	if nodeHTTPAddress(s, p, n) != "192.168.5.9:30082" {
		t.Fatal("missing address")
	}
	for _, addr := range []string{"127.0.0.1", "192.168.5.2", "169.254.169.254", "", "example.invalid"} {
		p.Status.HostIP = addr
		if nodeHTTPAddress(s, p, n) != "" {
			t.Fatal("unexpected address")
		}
	}
	p.Status.HostIP = "192.168.5.9"
	s.Spec.Ports[0].NodePort = 8080
	if nodeHTTPAddress(s, p, n) != "" {
		t.Fatal("non-NodePort")
	}
}
