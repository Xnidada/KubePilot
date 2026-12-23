package appcenter

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"maps"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
)

// Only an opaque, single-use handle is returned to the browser. Retain no
// request body or Secret values. A restart invalidates outstanding handles.
type resumeHandle struct {
	Token string `json:"token"`
}

type progress struct {
	instance                                    string
	claim, secret, deployment, service, ingress types.UID
	generation, ingressGeneration               int64
	completed                                   int
}

type ticket struct {
	progress
	digest  [sha256.Size]byte
	expires time.Time
}

var tickets = struct {
	sync.Mutex
	pending map[string]ticket
}{pending: make(map[string]ticket)}

const expiredRetry = "续提凭证已过期、已使用或与原申请不符，请核对已创建的资源后手动补齐"

func (r *request) fingerprint(c *gin.Context, in install, token string) [sha256.Size]byte {
	body, _ := json.Marshal([]any{token, c.GetUint("user_id"), c.Param("id"), r.ns, in})
	return sha256.Sum256(body)
}

func (r *request) remember(c *gin.Context, in install, p progress) *resumeHandle {
	h := &resumeHandle{Token: uuid.NewString()}
	t := ticket{progress: p, expires: time.Now().Add(15 * time.Minute), digest: r.fingerprint(c, in, h.Token)}
	tickets.Lock()
	defer tickets.Unlock()
	for k, v := range tickets.pending {
		if !time.Now().Before(v.expires) {
			delete(tickets.pending, k)
		}
	}
	if len(tickets.pending) >= 512 {
		return nil
	}
	tickets.pending[h.Token] = t
	return h
}

// Check once before looking up any existing resources and atomically consume
// the same handle after admission and before the first new write.
func (r *request) recall(c *gin.Context, in install, h *resumeHandle, consume bool) (progress, bool) {
	if h == nil {
		return progress{instance: uuid.NewString()}, true
	}
	digest := r.fingerprint(c, in, h.Token)
	tickets.Lock()
	defer tickets.Unlock()
	t, ok := tickets.pending[h.Token]
	if !ok || !time.Now().Before(t.expires) || t.digest != digest {
		return progress{}, false
	}
	if consume {
		delete(tickets.pending, h.Token)
	}
	return t.progress, true
}

func (p progress) owns(obj meta.Object, name string, uid types.UID) bool {
	l := obj.GetLabels()
	return uid != "" && obj.GetUID() == uid && obj.GetDeletionTimestamp() == nil &&
		l[managedBy] == "kubepilot" && l[application] == name && l[instanceKey] == p.instance
}

// A retried workload must still point to the exact immutable Secret and PVC
// already created for this application. Never accept names supplied by a client.
func (r *request) checkCompleted(in install, b *bundle, p progress) error {
	const changed = "已创建的资源发生变化或无法核实归属，请刷新后手动核对"
	if b.secret != nil && p.secret != "" {
		if !r.can("secrets", "view") {
			return fmt.Errorf("没有核对已创建敏感变量的权限，请联系管理员")
		}
		s, err := r.client.CoreV1().Secrets(r.ns).Get(r.ctx, b.secret.Name, meta.GetOptions{})
		if err != nil || !p.owns(s, in.Name, p.secret) || s.Immutable == nil || !*s.Immutable ||
			s.Type != b.secret.Type || !maps.EqualFunc(s.Data, b.secret.Data, bytes.Equal) {
			return fmt.Errorf(changed)
		}
	}
	if p.deployment == "" {
		return nil
	}
	if !r.can("deployments", "view") {
		return fmt.Errorf("没有核对已创建应用的权限，请联系管理员")
	}
	d, err := r.client.AppsV1().Deployments(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
	if err != nil || !(version{UID: string(p.deployment), Generation: p.generation}).matches(d) ||
		d.Labels[managedBy] != "kubepilot" || d.Labels[application] != in.Name ||
		d.Spec.Selector == nil || !maps.Equal(d.Spec.Selector.MatchLabels, b.deployment.Spec.Selector.MatchLabels) ||
		d.Spec.Template.Labels[instanceKey] != p.instance {
		return fmt.Errorf(changed)
	}
	if p.service != "" {
		if !r.can("services", "view") {
			return fmt.Errorf("没有核对已创建入口的权限，请联系管理员")
		}
		s, err := r.client.CoreV1().Services(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
		if err != nil || s.UID != p.service || !managedService(d, s) || s.Spec.Type != b.service.Spec.Type ||
			len(s.Spec.Ports) != 1 || s.Spec.Ports[0].Port != in.Port || s.Spec.Ports[0].TargetPort != b.service.Spec.Ports[0].TargetPort {
			return fmt.Errorf(changed)
		}
	}
	if p.ingress != "" {
		if !r.can("ingresses", "view") {
			return fmt.Errorf("没有核对已创建域名的权限，请联系管理员")
		}
		ing, err := r.client.NetworkingV1().Ingresses(r.ns).Get(r.ctx, in.Name, meta.GetOptions{})
		if err != nil || !belongs(d, ing) || ing.UID != p.ingress || ing.Generation != p.ingressGeneration || ing.DeletionTimestamp != nil {
			return fmt.Errorf(changed)
		}
	}
	return nil
}
