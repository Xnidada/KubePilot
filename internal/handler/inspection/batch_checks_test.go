package inspection

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	corev1 "k8s.io/api/core/v1"
	networkingv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
)

func checkRequests(t *testing.T, client *fake.Clientset, resource string, expected ...string) {
	t.Helper()
	var actual []string
	for _, action := range client.Actions() {
		if action.GetResource().Resource == resource {
			actual = append(actual, action.GetVerb()+"/"+action.GetNamespace())
		}
	}
	if !reflect.DeepEqual(actual, expected) {
		t.Fatalf("%s: got %v, want %v", resource, actual, expected)
	}
}

func denyList(action ktesting.Action) (bool, runtime.Object, error) {
	return true, nil, errors.New("denied")
}

func TestInspectionQuotaBatchAndRestrictedFallback(t *testing.T) {
	ctx := context.Background()
	client := fake.NewSimpleClientset(
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "a"}},
		&corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "b"}},
		&corev1.ResourceQuota{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "quota"}},
		&corev1.LimitRange{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "limit"}},
	)
	rule := &model.InspectionRule{CheckID: "namespace.quotas"}
	check := func() []model.InspectionResult {
		client.ClearActions()
		return (&InspectionHandler{}).checkNamespaces(ctx, &k8s.ClusterClient{Clientset: client}, rule)
	}
	batch := check()
	checkRequests(t, client, "resourcequotas", "list/")
	checkRequests(t, client, "limitranges", "list/")
	if len(batch) != 2 || batch[0].Status != "pass" || batch[1].Status != "warn" ||
		!strings.Contains(batch[0].Evidence, `"resource_quotas":1`) {
		t.Fatalf("unexpected quota findings: %+v", batch)
	}
	client.PrependReactor("list", "resourcequotas", func(action ktesting.Action) (bool, runtime.Object, error) {
		if action.GetNamespace() == "" {
			return denyList(action)
		}
		return false, nil, nil
	})
	if fallback := check(); !reflect.DeepEqual(fallback, batch) {
		t.Fatalf("quota fallback changed evidence: %+v", fallback)
	}
	checkRequests(t, client, "resourcequotas", "list/", "list/a", "list/b")
	checkRequests(t, client, "limitranges", "list/")
	rule.Namespaces = " a "
	client.PrependReactor("list", "resourcequotas", denyList)
	restricted := check()
	checkRequests(t, client, "resourcequotas", "list/a")
	checkRequests(t, client, "limitranges", "list/a")
	if len(restricted) != 1 || restricted[0].Status != "unknown" || !strings.Contains(restricted[0].Evidence, `"limit_ranges":1`) {
		t.Fatalf("missing quota error or valid limit count: %+v", restricted)
	}
}

func TestInspectionServiceBatchAndRestrictedFallback(t *testing.T) {
	ctx := context.Background()
	client := fake.NewSimpleClientset(
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "missing"}},
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "web", Labels: map[string]string{"app": "web"}}},
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "b", Name: "web"}},
		&corev1.Endpoints{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "web"}, Subsets: []corev1.EndpointSubset{
			{Addresses: []corev1.EndpointAddress{{}, {}}, NotReadyAddresses: []corev1.EndpointAddress{{}}},
			{Addresses: []corev1.EndpointAddress{{}}},
		}},
		&corev1.Endpoints{ObjectMeta: metav1.ObjectMeta{Namespace: "b", Name: "web"}},
	)
	rule := &model.InspectionRule{CheckID: "service.backends"}
	check := func() []model.InspectionResult {
		client.ClearActions()
		return (&InspectionHandler{}).checkServices(ctx, &k8s.ClusterClient{Clientset: client}, rule)
	}
	batch := check()
	checkRequests(t, client, "endpoints", "list/")
	if len(batch) != 3 || batch[0].Status != "fail" || batch[1].Status != "pass" ||
		!strings.Contains(batch[1].Evidence, `"ready_addresses":3`) || batch[2].Status != "fail" {
		t.Fatalf("unexpected backend findings: %+v", batch)
	}
	rule.Namespaces = "a"
	if got := check(); !reflect.DeepEqual(got, batch[:2]) {
		t.Fatalf("wrong restricted findings: %+v", got)
	}
	checkRequests(t, client, "endpoints", "list/a")
	client.PrependReactor("list", "endpoints", denyList)
	if got := check(); !reflect.DeepEqual(got, batch[:2]) {
		t.Fatalf("GET fallback changed findings: %+v", got)
	}
	checkRequests(t, client, "endpoints", "list/a", "get/a", "get/a")
	rule.Labels = "app=web"
	client.PrependReactor("get", "endpoints", denyList)
	if got := check(); len(got) != 1 || got[0].Status != "unknown" || !strings.Contains(got[0].Message, "denied") {
		t.Fatalf("denied endpoint GET misreported: %+v", got)
	}
	checkRequests(t, client, "endpoints", "get/a")
}

func TestInspectionIngressBatchKeepsMissingBackendOrder(t *testing.T) {
	ingress := func(ns string, services ...string) *networkingv1.Ingress {
		http := &networkingv1.HTTPIngressRuleValue{}
		for _, name := range services {
			http.Paths = append(http.Paths, networkingv1.HTTPIngressPath{
				Backend: networkingv1.IngressBackend{Service: &networkingv1.IngressServiceBackend{Name: name}},
			})
		}
		return &networkingv1.Ingress{
			ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: "ingress"},
			Spec: networkingv1.IngressSpec{Rules: []networkingv1.IngressRule{
				{Host: "example.test", IngressRuleValue: networkingv1.IngressRuleValue{HTTP: http}},
			}},
		}
	}
	client := fake.NewSimpleClientset(
		ingress("a", "web", "db", "api", "db"), ingress("b", "db"),
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "web"}},
		&corev1.Service{ObjectMeta: metav1.ObjectMeta{Namespace: "b", Name: "db"}},
	)
	rule := &model.InspectionRule{CheckID: "ingress.backends"}
	check := func() []model.InspectionResult {
		client.ClearActions()
		return (&InspectionHandler{}).checkIngresses(context.Background(), &k8s.ClusterClient{Clientset: client}, rule)
	}
	batch := check()
	checkRequests(t, client, "services", "list/")
	if len(batch) != 2 || batch[0].Status != "fail" || batch[1].Status != "pass" ||
		!strings.Contains(batch[0].Evidence, `"missing_services":["db","api","db"]`) {
		t.Fatalf("wrong backend order or scope: %+v", batch)
	}
	rule.Namespaces = "a"
	if got := check(); !reflect.DeepEqual(got, batch[:1]) {
		t.Fatalf("wrong restricted findings: %+v", got)
	}
	checkRequests(t, client, "services", "list/a")
	client.PrependReactor("list", "services", denyList)
	if got := check(); !reflect.DeepEqual(got, batch[:1]) {
		t.Fatalf("GET fallback changed evidence: %+v", got)
	}
	checkRequests(t, client, "services", "list/a", "get/a", "get/a", "get/a", "get/a")
	rule.Namespaces = "b"
	client.PrependReactor("get", "services", denyList)
	if got := check(); len(got) != 1 || got[0].Status != "fail" {
		t.Fatalf("denied backend not reported: %+v", got)
	}
	checkRequests(t, client, "services", "get/b")
	rule.CheckID = "ingress.tls"
	check()
	checkRequests(t, client, "services")
}
