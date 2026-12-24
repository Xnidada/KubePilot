package router

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/kubepilot/kubepilot/internal/authz"
	authhandler "github.com/kubepilot/kubepilot/internal/handler/auth"
	clusterhandler "github.com/kubepilot/kubepilot/internal/handler/cluster"
	"github.com/kubepilot/kubepilot/internal/handler/workload"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/middleware"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/crypto"
	"github.com/kubepilot/kubepilot/internal/pkg/logger"
	"github.com/kubepilot/kubepilot/internal/pkg/utils"
	"github.com/kubepilot/kubepilot/internal/service/auth"
	"github.com/kubepilot/kubepilot/internal/service/cluster"
	"github.com/kubepilot/kubepilot/internal/testutil"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
)

func TestPostgresWorkloadTargetsForSeededRoles(t *testing.T) {
	db := testutil.Postgres(t, &model.Role{}, &model.User{}, &model.LoginLog{}, &model.UserTwoFactor{}, &model.AgentApprovalSetting{},
		&model.Cluster{}, &model.UserCluster{}, &model.UserGroup{}, &model.UserGroupMember{}, &model.GroupCluster{})
	previousDB, previousManager := model.DB, k8s.Manager
	t.Cleanup(func() { model.DB, k8s.Manager = previousDB, previousManager })
	model.DB = db
	_ = logger.GetLogger()
	password := uuid.NewString()
	t.Setenv("KUBEPILOT_BOOTSTRAP_ADMIN_PASSWORD", uuid.NewString())
	t.Setenv("KUBEPILOT_SEED_DEMO_USERS", "true")
	t.Setenv("KUBEPILOT_DEMO_PASSWORD", password)
	if err := model.SeedData(); err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&[]model.Cluster{
		{ID: 1, Name: "shared", DisplayName: "Team", Environment: "staging", Status: "connected"},
		{ID: 2, Name: "lab", DisplayName: "Lab", Environment: "development", Status: "connected"},
		{ID: 3, Name: "unassigned"},
	}).Error; err != nil {
		t.Fatal(err)
	}

	k8s.InitClientManager(1, 1, nil)
	cfg := []byte(`apiVersion: v1
kind: Config
clusters: [{name: test, cluster: {server: "http://127.0.0.1:1"}}]
contexts: [{name: test, context: {cluster: test, user: test}}]
current-context: test
users: [{name: test, user: {}}]
`)
	if err := k8s.Manager.RegisterClient(1, cfg, "default"); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.Manager.GetClient(1)
	if err != nil {
		t.Fatal(err)
	}
	objects := []runtime.Object{&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "release"}}}
	for _, ns := range []string{"dev", "ops", "qa"} {
		objects = append(objects,
			&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: ns}},
			&appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: "api"}},
			&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: "api-0", UID: "pod-id"}},
		)
	}
	client.Clientset, client.MetricsClient, client.Discovery = fake.NewSimpleClientset(objects...), nil, nil

	// Mount the normal handlers and policies without starting any background workers.
	jwt := utils.NewJWTManager(uuid.NewString(), time.Minute, "targets-test")
	login := authhandler.NewHandler(auth.NewService(db, jwt), db)
	clusters := clusterhandler.NewHandler(cluster.NewService(db, ""))
	workloads := workload.NewHandler()
	_, authorizer := SetupAuthorizer(db)
	r := gin.New()
	r.POST("/api/v1/auth/login", login.Login)
	api := r.Group("/api/v1", middleware.AuthMiddleware(jwt), func(c *gin.Context) {
		c.Set(authz.ContextAuthorizerKey, authorizer)
		c.Next()
	}, middleware.PolicyAuthzMiddleware(authorizer), middleware.ProductionWriteGate(db))
	api.GET("/profile/workload-targets", clusters.WorkloadTargets)
	api.GET("/clusters", clusters.List)
	api.GET("/clusters/:id/namespaces", clusters.GetNamespaces)
	api.GET("/clusters/:id/workloads/deployments", workloads.ListDeployments)
	api.GET("/clusters/:id/workloads/pods", workloads.ListPods)
	api.POST("/clusters/:id/workloads/pods", workloads.CreatePod)
	api.POST("/clusters/:id/workloads/ingresses", workloads.CreateIngress)
	api.POST("/clusters/:id/workloads/networkpolicies", workloads.CreateNetworkPolicy)
	api.POST("/clusters/:id/workloads/pvcs", workloads.CreatePVC)
	api.POST("/clusters/:id/workloads/services", workloads.CreateService)
	api.GET("/clusters/:id/workloads/services/:ns/:name", workloads.GetService)
	api.PUT("/clusters/:id/workloads/services/:ns/:name", workloads.UpdateService)
	api.POST("/clusters/:id/workloads/configmaps", workloads.CreateConfigMap)
	api.GET("/clusters/:id/workloads/configmaps/:ns/:name", workloads.GetConfigMap)
	api.PUT("/clusters/:id/workloads/configmaps/:ns/:name", workloads.UpdateConfigMap)
	api.POST("/clusters/:id/workloads/secrets", workloads.CreateSecret)
	api.GET("/clusters/:id/workloads/secrets/:ns/:name", workloads.GetSecret)
	api.PUT("/clusters/:id/workloads/secrets/:ns/:name", workloads.UpdateSecret)
	api.POST("/clusters/:id/workloads/deployments/enterprise", workloads.CreateEnterpriseDeployment)
	api.PUT("/clusters/:id/workloads/deployments/:ns/:name", workloads.UpdateDeployment)
	api.GET("/clusters/:id/workloads/deployments/:ns/:name", workloads.GetDeployment)

	loginAs := func(t *testing.T, username, role string) auth.LoginResponse {
		t.Helper()
		body, err := json.Marshal(auth.LoginRequest{Username: username, Password: password})
		if err != nil {
			t.Fatal(err)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/v1/auth/login", bytes.NewReader(body)))
		var session struct{ Data auth.LoginResponse }
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &session) != nil ||
			session.Data.Token == "" || session.Data.User.RoleName != role || session.Data.User.IsSystem {
			t.Fatalf("unexpected login result for role %s (HTTP %d)", role, rec.Code)
		}
		return session.Data
	}
	request := func(t *testing.T, session auth.LoginResponse, method, path, body string, status int) []byte {
		t.Helper()
		req := httptest.NewRequest(method, "/api/v1"+path, bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+session.Token)
		out := httptest.NewRecorder()
		r.ServeHTTP(out, req)
		if out.Code != status {
			t.Fatalf("%s %s returned HTTP %d for role %s", method, path, out.Code, session.User.RoleName)
		}
		return out.Body.Bytes()
	}

	for _, tc := range []struct{ username, role, ns string }{
		{"developer", "user", "dev"}, {"operator", "operator", "ops"}, {"viewer", "viewer", "qa"},
	} {
		t.Run(tc.role, func(t *testing.T) {
			session := loginAs(t, tc.username, tc.role)
			get := func(path string, result any) {
				t.Helper()
				raw := request(t, session, http.MethodGet, path, "", http.StatusOK)
				if err := json.Unmarshal(raw, result); err != nil {
					t.Fatal(err)
				}
			}
			type clusterPage struct {
				Total, Page, Size int
				Data              []map[string]any
			}
			getPage := func(path string) clusterPage {
				t.Helper()
				var page clusterPage
				get(path, &page)
				return page
			}
			page := getPage("/profile/workload-targets")
			if page.Total != 0 || len(page.Data) != 0 {
				t.Fatal("fresh account should start with an empty environment picker")
			}
			uid := session.User.ID
			var grants []any
			if tc.role == "operator" {
				grants = []any{
					&model.UserGroup{ID: 1, Name: "oncall", Status: 1},
					&model.UserGroupMember{GroupID: 1, UserID: uid, Status: 1},
					&model.GroupCluster{GroupID: 1, ClusterID: 1, Namespace: tc.ns, PermissionLevel: "write", Status: 1},
				}
			} else {
				grants = []any{&model.UserCluster{UserID: uid, ClusterID: 1, Namespace: tc.ns, PermissionLevel: "read"}}
			}
			if tc.role == "viewer" {
				grants = append(grants, &model.UserCluster{UserID: uid, ClusterID: 2, Namespace: "*", PermissionLevel: "read"})
			}
			for _, grant := range grants {
				if err := db.Create(grant).Error; err != nil {
					t.Fatal(err)
				}
			}
			wantPage := 1
			if tc.role == "viewer" {
				page = getPage("/clusters")
				if page.Total != 2 || len(page.Data) != 2 || page.Data[0]["cluster_wide"] != true || page.Data[1]["cluster_wide"] != false {
					t.Fatal("cluster list did not distinguish full and namespace-only access")
				}
				page = getPage("/profile/workload-targets?page=1&size=1")
				if len(page.Data) != 1 || page.Data[0]["name"] != "lab" || page.Data[0]["cluster_wide"] != true {
					t.Fatal("missing whole-cluster target on page one")
				}
				wantPage = 2
			}
			page = getPage("/profile/workload-targets?page=" + strconv.Itoa(wantPage) + "&size=1")
			target := map[string]any{
				"id": float64(1), "name": "shared", "display_name": "Team",
				"environment": "staging", "status": "connected", "cluster_wide": false,
			}
			if page.Total != wantPage || page.Page != wantPage || page.Size != 1 ||
				len(page.Data) != 1 || !reflect.DeepEqual(page.Data[0], target) {
				t.Fatal("namespace target, visible fields or pagination mismatch")
			}
			var spaces struct{ Data []string }
			get("/clusters/1/namespaces", &spaces)
			if !reflect.DeepEqual(spaces.Data, []string{tc.ns}) {
				t.Fatalf("unexpected namespaces: %v", spaces.Data)
			}
			for resource, name := range map[string]string{"deployments": "api", "pods": "api-0"} {
				for _, query := range []string{"", "?ns=" + tc.ns} {
					var rows struct {
						Data []struct{ Namespace, Name string }
					}
					get("/clusters/1/workloads/"+resource+query, &rows)
					if len(rows.Data) != 1 || rows.Data[0].Name != name || rows.Data[0].Namespace != tc.ns {
						t.Fatalf("unexpected %s list for %s: %v", resource, tc.role, rows.Data)
					}
				}
			}
		})
	}

	t.Run("create-update-view", func(t *testing.T) {
		developer := loginAs(t, "developer", "user")
		operator := loginAs(t, "operator", "operator")
		viewer := loginAs(t, "viewer", "viewer")
		if err := db.Create(&[]model.UserCluster{
			{UserID: developer.User.ID, ClusterID: 1, Namespace: "release", PermissionLevel: "write"},
			{UserID: operator.User.ID, ClusterID: 1, Namespace: "release", PermissionLevel: "write"},
			{UserID: viewer.User.ID, ClusterID: 1, Namespace: "release", PermissionLevel: "read"},
		}).Error; err != nil {
			t.Fatal(err)
		}
		const base = "/clusters/1/workloads/deployments"
		const detail = base + "/release/web"
		request(t, developer, http.MethodPost, base+"/enterprise?ns=release",
			`{"namespace":"release","name":"web","replicas":1,"containers":[{"name":"web","image":"web:v1"}]}`, http.StatusCreated)
		checkImage := func(want string) {
			t.Helper()
			var result struct {
				Data struct {
					Containers []struct{ Name, Image string }
				}
			}
			raw := request(t, viewer, http.MethodGet, detail, "", http.StatusOK)
			if err := json.Unmarshal(raw, &result); err != nil {
				t.Fatal(err)
			}
			containers := result.Data.Containers
			if len(containers) != 1 || containers[0].Name != "web" || containers[0].Image != want {
				t.Fatalf("expected image %s, got %v", want, containers)
			}
		}
		checkImage("web:v1")
		request(t, operator, http.MethodPut, detail,
			`{"containers":[{"name":"web","image":"web:v2"}]}`, http.StatusOK)
		checkImage("web:v2")
	})

	t.Run("secret-metadata-and-text", func(t *testing.T) {
		role := model.Role{Name: "text-fixture", Permissions: model.PermissionList{
			{Resource: "secrets", Actions: []string{"view", "view_data", "create", "edit"}},
		}.ToJSON()}
		if err := db.Create(&role).Error; err != nil {
			t.Fatal(err)
		}
		hash, err := crypto.HashPassword(password)
		if err != nil {
			t.Fatal(err)
		}
		user := model.User{Username: "text-fixture", Email: "text@example.invalid", Password: hash, Status: 1, RoleID: role.ID}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		viewer := loginAs(t, "viewer", "viewer")
		if err := db.Create(&[]model.UserCluster{
			{UserID: user.ID, ClusterID: 1, Namespace: "texts", PermissionLevel: "write"},
			{UserID: user.ID, ClusterID: 1, Namespace: "metadata", PermissionLevel: "read"},
			{UserID: viewer.User.ID, ClusterID: 1, Namespace: "texts", PermissionLevel: "read"},
		}).Error; err != nil {
			t.Fatal(err)
		}
		editor := loginAs(t, user.Username, role.Name)
		const base = "/clusters/1/workloads/secrets"
		const item = base + "/texts/sample"
		checkMetadata := func(raw []byte) {
			t.Helper()
			var res struct{ Data map[string]any }
			if err := json.Unmarshal(raw, &res); err != nil {
				t.Fatal(err)
			}
			if _, hasValues := res.Data["data"]; hasValues || res.Data["revealed"] != false ||
				!reflect.DeepEqual(res.Data["keys"], []any{"mode"}) {
				t.Fatal("expected key metadata only")
			}
		}
		checkMetadata(request(t, editor, http.MethodPost, base+"?ns=texts",
			`{"namespace":"texts","name":"sample","data":{"mode":"demo"}}`, http.StatusCreated))
		checkMetadata(request(t, viewer, http.MethodGet, item, "", http.StatusOK))
		checkMetadata(request(t, editor, http.MethodGet, item, "", http.StatusOK))
		request(t, viewer, http.MethodGet, item+"?reveal=true", "", http.StatusForbidden)
		request(t, editor, http.MethodGet, base+"/metadata/sample?reveal=true", "", http.StatusForbidden)
		request(t, editor, http.MethodPut, item, `{"data":{"mode":" 示例=a "}}`, http.StatusOK)
		var result struct {
			Data struct {
				Revealed bool
				Data     map[string][]byte
			}
		}
		raw := request(t, editor, http.MethodGet, item+"?reveal=true", "", http.StatusOK)
		if err := json.Unmarshal(raw, &result); err != nil || !result.Data.Revealed || string(result.Data.Data["mode"]) != " 示例=a " {
			t.Fatal("expected exact text round trip with the dedicated data permission")
		}
	})

	t.Run("scoped-network-storage", func(t *testing.T) {
		// These create actions are not granted to the built-in project roles.
		// Use a separate fixture, leaving the seeded roles and accounts intact.
		role := model.Role{Name: "network-storage", Permissions: model.PermissionList{
			{Resource: "ingresses", Actions: []string{"view", "create"}},
			{Resource: "networkpolicies", Actions: []string{"view", "create"}},
			{Resource: "pvcs", Actions: []string{"view", "create"}},
			{Resource: "namespaces", Actions: []string{"view"}},
			{Resource: "services", Actions: []string{"view"}},
		}.ToJSON()}
		if err := db.Create(&role).Error; err != nil {
			t.Fatal(err)
		}
		hash, err := crypto.HashPassword(password)
		if err != nil {
			t.Fatal(err)
		}
		user := model.User{Username: "network-storage", Email: "network-storage@example.invalid", Password: hash, Status: 1, RoleID: role.ID}
		if err := db.Create(&user).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&model.UserCluster{UserID: user.ID, ClusterID: 1, Namespace: "release", PermissionLevel: "write"}).Error; err != nil {
			t.Fatal(err)
		}
		session := loginAs(t, user.Username, role.Name)
		create := func(resource, body string, result any) {
			t.Helper()
			raw := request(t, session, http.MethodPost, "/clusters/1/workloads/"+resource+"?ns=release", body, http.StatusCreated)
			if err := json.Unmarshal(raw, result); err != nil {
				t.Fatal(err)
			}
		}
		const web = `"namespace":"release","host":"web.example.invalid","paths":[{"path":"/","service":"web","port":8080}]`
		var ing struct{ Data networkingv1.Ingress }
		create("ingresses", `{"name":"web",`+web+`}`, &ing)
		if ing.Data.Namespace != "release" || ing.Data.Spec.IngressClassName != nil || len(ing.Data.Spec.Rules) != 1 {
			t.Fatal("default Ingress class must be omitted")
		}
		httpRule := ing.Data.Spec.Rules[0].HTTP
		if httpRule == nil || len(httpRule.Paths) != 1 || httpRule.Paths[0].Backend.Service == nil ||
			httpRule.Paths[0].Backend.Service.Name != "web" || httpRule.Paths[0].Backend.Service.Port.Number != 8080 {
			t.Fatal("backend service or port changed")
		}
		create("ingresses", `{"name":"other","class_name":"nginx",`+web+`}`, &ing)
		if ing.Data.Spec.IngressClassName == nil || *ing.Data.Spec.IngressClassName != "nginx" {
			t.Fatal("explicit Ingress class lost")
		}
		request(t, session, http.MethodPost, "/clusters/1/workloads/ingresses?ns=release",
			`{"name":"empty","namespace":"release","host":"web.example.invalid","paths":[]}`, http.StatusBadRequest)
		var policy struct{ Data networkingv1.NetworkPolicy }
		create("networkpolicies", `{"name":"web","namespace":"release","pod_selector":{"app":"web"},"policy_types":["Ingress"]}`, &policy)
		if policy.Data.Namespace != "release" || policy.Data.Spec.PodSelector.MatchLabels["app"] != "web" ||
			!reflect.DeepEqual(policy.Data.Spec.PolicyTypes, []networkingv1.PolicyType{networkingv1.PolicyTypeIngress}) {
			t.Fatal("unexpected policy target or direction")
		}
		var claim struct{ Data corev1.PersistentVolumeClaim }
		create("pvcs", `{"namespace":"release","name":"files","capacity":"1Gi","access_modes":["ReadWriteOnce"]}`, &claim)
		if claim.Data.Namespace != "release" || claim.Data.Spec.Resources.Requests.Storage().String() != "1Gi" ||
			!reflect.DeepEqual(claim.Data.Spec.AccessModes, []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce}) {
			t.Fatal("unexpected volume request")
		}
	})

	t.Run("namespace-config-and-service", func(t *testing.T) {
		operator := loginAs(t, "operator", "operator")
		viewer := loginAs(t, "viewer", "viewer")
		for _, grant := range []model.UserCluster{
			{UserID: operator.User.ID, ClusterID: 1, Namespace: "team-web", PermissionLevel: "write"},
			{UserID: viewer.User.ID, ClusterID: 1, Namespace: "team-web", PermissionLevel: "read"},
		} {
			if err := db.Create(&grant).Error; err != nil {
				t.Fatal(err)
			}
		}
		const base = "/clusters/1/workloads/"
		request(t, operator, http.MethodPost, base+"pods?ns=team-web",
			`{"namespace":"team-web","name":"demo","image":"web:v1"}`, http.StatusCreated)
		request(t, operator, http.MethodPost, base+"configmaps?ns=team-web",
			`{"namespace":"team-web","name":"settings","data":{"file":"a=1\n b=2\n","empty":""}}`, http.StatusCreated)
		const cm = base + "configmaps/team-web/settings"
		request(t, operator, http.MethodPut, cm,
			`{"data":{"file":"a=1\n b=2\n","empty":"","changed":"yes"}}`, http.StatusOK)
		var config struct{ Data corev1.ConfigMap }
		if err := json.Unmarshal(request(t, viewer, http.MethodGet, cm, "", http.StatusOK), &config); err != nil {
			t.Fatal(err)
		}
		if config.Data.Namespace != "team-web" || config.Data.Name != "settings" ||
			!reflect.DeepEqual(config.Data.Data, map[string]string{"file": "a=1\n b=2\n", "empty": "", "changed": "yes"}) {
			t.Fatal("config metadata or multi-line data changed")
		}
		request(t, operator, http.MethodPut, cm, `{"resource_version":"stale","data":{}}`, http.StatusConflict)
		request(t, operator, http.MethodPost, base+"services?ns=team-web",
			`{"namespace":"team-web","name":"demo","selector":{"app":"demo","zone":""},"ports":[{"port":8080,"targetPort":80}]}`, http.StatusCreated)
		const svc = base + "services/team-web/demo"
		verifyPort := func(target any, node float64) {
			t.Helper()
			var result struct {
				Data struct {
					Ports    []map[string]any
					Selector map[string]string
				}
			}
			if err := json.Unmarshal(request(t, viewer, http.MethodGet, svc, "", http.StatusOK), &result); err != nil {
				t.Fatal(err)
			}
			if len(result.Data.Ports) != 1 || result.Data.Ports[0]["target_port"] != target ||
				!reflect.DeepEqual(result.Data.Selector, map[string]string{"app": "demo", "zone": ""}) {
				t.Fatal("service port or selector did not round trip")
			}
			if node != 0 && result.Data.Ports[0]["node_port"] != node {
				t.Fatal("node port changed")
			}
		}
		verifyPort(float64(80), 0)
		request(t, operator, http.MethodPut, svc,
			`{"type":"NodePort","ports":[{"port":8081,"target_port":"http","node_port":31081}]}`, http.StatusOK)
		verifyPort("http", 31081)
		request(t, operator, http.MethodPut, svc,
			`{"type":"NodePort","ports":[{"port":8081,"targetPort":80,"nodePort":31081}]}`, http.StatusOK)
		request(t, operator, http.MethodPut, svc, `{"uid":"stale","ports":[]}`, http.StatusConflict)
		verifyPort(float64(80), 31081)
	})
}
