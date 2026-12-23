// Package appcenter provides namespace-scoped application workflows.
// All changes use the same production gate and resource grants as expert pages.
package appcenter

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/pkg/response"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/client-go/kubernetes"
	metrics "k8s.io/metrics/pkg/client/clientset/versioned"
)

const (
	managedBy   = "app.kubernetes.io/managed-by"
	application = "kubepilot.io/application"
	ownedBy     = "kubepilot.io/deployment-uid"
	templateKey = "kubepilot.io/template"
	instanceKey = "kubepilot.io/instance"
)

type request struct {
	ctx      context.Context
	client   kubernetes.Interface
	metrics  metrics.Interface
	ns, name string
	catalog  bool
	allowed  func(resource, action, ns string) bool
}

func (r *request) can(resource, action string) bool { return r.allowed(resource, action, r.ns) }

type endpoint struct {
	method, path, resource, action string
	handle                         func(*request, *gin.Context)
}

var endpoints = []endpoint{
	{"GET", "/options", "deployments", "view", (*request).options},
	{"POST", "/preview", "deployments", "create", (*request).preview},
	{"POST", "/deploy", "deployments", "create", (*request).deploy},
	{"POST", "/credentials", "secrets", "create", (*request).credential},
	{"GET", "/detail/:name", "deployments", "view", (*request).detail},
	{"PUT", "/detail/:name", "deployments", "edit", (*request).change},
	{"POST", "/detail/:name/network", "services", "view", (*request).network},
	{"POST", "/detail/:name/scale-policy", "hpas", "create", (*request).autoscale},
	{"POST", "/detail/:name/remove", "deployments", "delete", (*request).remove},
	{"GET", "/detail/:name/reach", "services", "view", (*request).reach},
	{"GET", "/detail/:name/dns", "ingresses", "view", (*request).dns},
}

func RegisterPolicies(reg *authz.Registry) {
	for _, e := range endpoints {
		reg.MustRegister(e.method, "/api/v1/clusters/:id/workloads/apps/:ns"+e.path, authz.Policy{Resource: e.resource, Action: e.action, Scope: authz.ScopeNamespace})
	}
}

func RegisterRoutes(parent *gin.RouterGroup, store bool) {
	apps := parent.Group("/apps/:ns")
	for _, e := range endpoints {
		apps.Handle(e.method, e.path, func(c *gin.Context) {
			id, err := strconv.ParseUint(c.Param("id"), 10, 32)
			ns, name := c.Param("ns"), c.Param("name")
			if err != nil || id == 0 || len(validation.IsDNS1123Label(ns)) != 0 || (name != "" && len(validation.IsDNS1123Subdomain(name)) != 0) {
				response.BadRequest(c, "请确认集群、命名空间和应用名称")
				return
			}
			client, err := k8s.Manager.GetClient(uint(id))
			if err != nil {
				response.Error(c, 503, "集群未连接，请联系管理员检查连接状态")
				return
			}
			ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
			defer cancel()
			c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 512<<10)
			grants := map[string]bool{}
			r := &request{ctx: ctx, client: client.Clientset, metrics: client.MetricsClient, ns: ns, name: name, catalog: store}
			r.allowed = func(res, action, scope string) bool {
				key := res + "/" + action + "/" + scope
				if _, ok := grants[key]; !ok {
					grants[key] = authz.RequireScope(c, res, action, uint(id), scope) == nil
				}
				return grants[key]
			}
			e.handle(r, c)
		})
	}
}

// Do not echo Kubernetes validation payloads, which may contain environment
// values or credentials. Give users the affected step and a recovery action.
func stepError(step string, err error) string {
	reason := "调用集群失败，请刷新核对当前状态"
	switch {
	case apierrors.IsAlreadyExists(err):
		reason = "名称已被使用，请检查同名资源或更换名称"
	case apierrors.IsConflict(err):
		reason = "资源已变更，请刷新后重试"
	case apierrors.IsNotFound(err):
		reason = "找不到资源，请刷新后检查名称与命名空间"
	case apierrors.IsForbidden(err):
		reason = "集群拒绝操作，请检查配额、准入策略和权限"
	case apierrors.IsInvalid(err) || apierrors.IsBadRequest(err):
		reason = "参数不符合要求，请检查名称、端口、镜像、挂载和资源规格"
	}
	return fmt.Sprintf("%s失败，%s", step, reason)
}
func fail(c *gin.Context, step string, err error) {
	code := 409
	if apierrors.IsNotFound(err) {
		code = 404
	}
	response.Error(c, code, stepError(step, err))
}
func bind(c *gin.Context, target any) bool {
	if err := c.ShouldBindJSON(target); err != nil {
		response.BadRequest(c, "请检查必填项和数字格式")
		return false
	}
	return true
}
func (r *request) require(c *gin.Context, resource, action string) bool {
	if r.can(resource, action) {
		return true
	}
	response.Forbidden(c, "当前空间缺少 "+resource+" 的 "+action+" 权限，请联系管理员开通")
	return false
}
