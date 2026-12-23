package k8s

import (
	"context"
	"errors"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
)

func TestEndpointLookupDoesNotExposeUnrequestedOrUnreadableEndpoints(t *testing.T) {
	client := fake.NewSimpleClientset(
		&corev1.Endpoints{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "empty"}},
		&corev1.Endpoints{ObjectMeta: metav1.ObjectMeta{Namespace: "a", Name: "other"}},
		&corev1.Endpoints{ObjectMeta: metav1.ObjectMeta{Namespace: "b", Name: "empty"}},
	)
	keys := []types.NamespacedName{{Namespace: "a", Name: "empty"}, {Namespace: "a", Name: "missing"}}
	lookup := EndpointLookup(context.Background(), client, keys, false)
	if ep, err := lookup("a", "empty"); err != nil || ep == nil || len(ep.Subsets) != 0 {
		t.Fatalf("empty endpoint: %v, %v", ep, err)
	}
	for _, key := range []types.NamespacedName{keys[1], {Namespace: "a", Name: "other"}, {Namespace: "b", Name: "empty"}} {
		if ep, err := lookup(key.Namespace, key.Name); !apierrors.IsNotFound(err) || ep != nil {
			t.Fatalf("unexpected endpoint for %s: %v, %v", key, ep, err)
		}
	}
	if calls := client.Actions(); len(calls) != 1 || calls[0].GetNamespace() != "a" || !calls[0].Matches("list", "endpoints") {
		t.Fatalf("unexpected calls: %v", calls)
	}

	client.PrependReactor("get", "endpoints", func(ktesting.Action) (bool, runtime.Object, error) {
		return true, &corev1.Endpoints{}, apierrors.NewForbidden(corev1.Resource("endpoints"), "empty", errors.New("denied"))
	})
	single := EndpointLookup(context.Background(), client, keys[:1], true)
	if ep, err := single("a", "empty"); !apierrors.IsForbidden(err) || ep != nil {
		t.Fatalf("denied GET must not look like an idle service: %v, %v", ep, err)
	}
}
