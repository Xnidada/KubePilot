package workload

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/kubepilot/kubepilot/internal/authz"
	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/testutil"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
	"k8s.io/utils/ptr"
)

func TestJobListStatus(t *testing.T) {
	job := batchv1.Job{Spec: batchv1.JobSpec{Suspend: ptr.To(true)}}
	if jobListStatus(&job) != "Stopped" {
		t.Fatal("a suspended job must not be shown as active")
	}
	job.Status.Active = 1
	if jobListStatus(&job) != "Stopped" {
		t.Fatal("the previous active count must not hide suspension")
	}
	job.Spec.Suspend = ptr.To(false)
	job.Status.Failed = 1
	if jobListStatus(&job) != "Active" {
		t.Fatal("a retry is not a terminal failure")
	}
	job.Status.Active = 0
	if jobListStatus(&job) != "Pending" {
		t.Fatal("an idle nonterminal job is pending")
	}
	job.Spec.Suspend = ptr.To(true)
	for kind, expected := range map[batchv1.JobConditionType]string{batchv1.JobComplete: "Complete", batchv1.JobFailed: "Failed"} {
		job.Status.Conditions = []batchv1.JobCondition{{Type: kind, Status: corev1.ConditionTrue}}
		if jobListStatus(&job) != expected {
			t.Fatalf("expected terminal state %s", expected)
		}
	}
	job.DeletionTimestamp = ptr.To(metav1.Now())
	if jobListStatus(&job) != "Terminating" {
		t.Fatal("deletion takes precedence")
	}
}

func TestWorkloadFormResources(t *testing.T) {
	var fields workloadFormResources
	if err := json.Unmarshal([]byte(`{"cpu_request":"invalid"}`), &fields); err == nil {
		t.Fatal("invalid quantities must not be ignored")
	}
	if err := json.Unmarshal([]byte(`{"cpu_request":"100m","cpu_limit":"500m","memory_request":"64Mi","memory_limit":"128Mi"}`), &fields); err != nil {
		t.Fatal(err)
	}
	r := fields.requirements()
	if r.Requests.Cpu().MilliValue() != 100 || r.Limits.Cpu().MilliValue() != 500 ||
		r.Requests.Memory().Value() != 64<<20 || r.Limits.Memory().Value() != 128<<20 {
		t.Fatal("CPU or memory fields were lost")
	}
}

func TestPostgresProfessionalWorkloads(t *testing.T) {
	db := testutil.Postgres(t, &model.Role{}, &model.UserCluster{})
	previousDB, previousManager := model.DB, k8s.Manager
	t.Cleanup(func() { model.DB, k8s.Manager = previousDB, previousManager })
	model.DB = db
	var permissions model.PermissionList
	for _, name := range []string{"statefulsets", "daemonsets", "hpas", "cronjobs"} {
		permissions = append(permissions, model.Permission{Resource: name, Actions: []string{"create"}})
	}
	role := model.Role{Name: "form-test", Permissions: permissions.ToJSON()}
	if err := db.Create(&role).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&model.UserCluster{UserID: 1, ClusterID: 1, Namespace: "team", PermissionLevel: "write"}).Error; err != nil {
		t.Fatal(err)
	}

	k8s.InitClientManager(1, 1, nil)
	config := []byte(`apiVersion: v1
kind: Config
clusters: [{name: test, cluster: {server: "http://127.0.0.1:1"}}]
contexts: [{name: test, context: {cluster: test, user: test}}]
current-context: test
users: [{name: test, user: {}}]
`)
	if err := k8s.Manager.RegisterClient(1, config, "team"); err != nil {
		t.Fatal(err)
	}
	client, err := k8s.Manager.GetClient(1)
	if err != nil {
		t.Fatal(err)
	}
	meta := metav1.ObjectMeta{Name: "paused", Namespace: "team", UID: "original", Generation: 4}
	f := fake.NewSimpleClientset(&batchv1.Job{ObjectMeta: meta, Spec: batchv1.JobSpec{Suspend: ptr.To(true)}}, &batchv1.CronJob{ObjectMeta: meta})
	client.Clientset, client.MetricsClient, client.Discovery = f, nil, nil
	ctx := context.Background()
	h := NewHandler()
	r := gin.New()
	authorizer := authz.NewAuthorizer(nil, authz.NewGORMGrantResolver(db), nil)
	r.Use(func(c *gin.Context) {
		c.Set("user_id", uint(1))
		c.Set("role_id", role.ID)
		c.Set(authz.ContextAuthorizerKey, authorizer)
		c.Next()
	})
	r.POST("/:id/statefulsets", h.CreateStatefulSet)
	r.POST("/:id/daemonsets", h.CreateDaemonSet)
	r.POST("/:id/cronjobs", h.CreateCronJob)
	r.POST("/:id/hpas", h.CreateHPA)
	r.GET("/:id/jobs", h.ListJobs)
	r.PUT("/:id/cronjobs/:ns/:name", h.UpdateCronJob)
	r.DELETE("/:id/jobs/:ns/:name", h.DeleteJob)
	r.DELETE("/:id/cronjobs/:ns/:name", h.DeleteCronJob)
	request := func(method, path, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/1/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		res := httptest.NewRecorder()
		r.ServeHTTP(res, req)
		if res.Code != status {
			t.Fatalf("%s %s: HTTP %d, want %d", method, path, res.Code, status)
		}
		return res.Body.String()
	}
	const input = `"namespace":"team","name":"web","image":"web:v1","resources":{"cpu_request":"125m","memory_limit":"256Mi"}`
	const ports = `,"ports":[{"containerPort":8080}]`
	request(http.MethodPost, "statefulsets?ns=team", "{"+input+ports+`,"replicas":2,"service_name":"headless"}`, http.StatusCreated)
	request(http.MethodPost, "daemonsets?ns=team", "{"+input+ports+"}", http.StatusCreated)
	request(http.MethodPost, "cronjobs?ns=team", "{"+input+`,"schedule":"0 2 * * 1","suspend":true,"successful_history":0,"failed_history":2}`, http.StatusCreated)
	checkContainer := func(c corev1.Container) {
		t.Helper()
		if c.Resources.Requests.Cpu().MilliValue() != 125 || c.Resources.Limits.Memory().Value() != 256<<20 {
			t.Fatal("quota mismatch")
		}
	}
	sts, err := f.AppsV1().StatefulSets("team").Get(ctx, "web", metav1.GetOptions{})
	if err != nil || sts.Spec.ServiceName != "headless" || *sts.Spec.Replicas != 2 || sts.Spec.Template.Spec.Containers[0].Ports[0].ContainerPort != 8080 {
		t.Fatal("StatefulSet form did not round trip")
	}
	checkContainer(sts.Spec.Template.Spec.Containers[0])
	ds, err := f.AppsV1().DaemonSets("team").Get(ctx, "web", metav1.GetOptions{})
	if err != nil || ds.Spec.Template.Spec.Containers[0].Ports[0].ContainerPort != 8080 {
		t.Fatal("DaemonSet port mismatch")
	}
	checkContainer(ds.Spec.Template.Spec.Containers[0])
	cj, err := f.BatchV1().CronJobs("team").Get(ctx, "web", metav1.GetOptions{})
	if err != nil || cj.Spec.Schedule != "0 2 * * 1" || !*cj.Spec.Suspend ||
		ptr.Deref(cj.Spec.SuccessfulJobsHistoryLimit, -1) != 0 || ptr.Deref(cj.Spec.FailedJobsHistoryLimit, -1) != 2 {
		t.Fatal("CronJob schedule or history limits changed")
	}
	checkContainer(cj.Spec.JobTemplate.Spec.Template.Spec.Containers[0])
	const target = `,"name":"autoscale","target_kind":"Deployment","target_name":"web","max_replicas":3}`
	request(http.MethodPost, "hpas?ns=team", `{"namespace":"team"`+target, http.StatusCreated)
	request(http.MethodPost, "hpas?ns=team", `{"namespace":"different"`+target, http.StatusForbidden)
	body := request(http.MethodGet, "jobs?ns=team", "", http.StatusOK)
	if !strings.Contains(body, `"status":"Stopped"`) || !strings.Contains(body, `"uid":"original"`) {
		t.Fatal("suspended Job identity was not exposed")
	}
	request(http.MethodPut, "cronjobs/team/paused", `{"uid":"replaced","suspend":true}`, http.StatusConflict)
	request(http.MethodPut, "cronjobs/team/paused", `{"uid":"original","generation":3,"suspend":true}`, http.StatusConflict)
	request(http.MethodPut, "cronjobs/team/paused", `{"uid":"original","generation":4,"suspend":true}`, http.StatusOK)
	for _, kind := range []string{"jobs", "cronjobs"} {
		request(http.MethodDelete, kind+"/team/paused?uid=original", "", http.StatusOK)
		actions := f.Actions()
		last := actions[len(actions)-1].(ktesting.DeleteAction)
		p := last.GetDeleteOptions().Preconditions
		if p == nil || p.UID == nil || *p.UID != meta.UID {
			t.Fatalf("missing %s UID precondition", kind)
		}
	}
}
