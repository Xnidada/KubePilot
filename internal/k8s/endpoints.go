package k8s

import (
	"context"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
)

// batchLookup indexes only requested objects for the duration of one check.
// A successful list is authoritative even when an object is missing. Single
// objects and failed lists use the original, namespace-scoped GET instead.
func batchLookup[T any](keys []types.NamespacedName, allNamespaces bool, list func(string, func(string, string, T)) bool) func(string, string) (T, bool) {
	values := make(map[types.NamespacedName]T, len(keys))
	counts := make(map[string]int)
	var zero T
	for _, key := range keys {
		if _, ok := values[key]; ok || key.Namespace == "" {
			continue
		}
		values[key] = zero
		counts[key.Namespace]++
	}
	if allNamespaces && len(counts) > 1 {
		counts = map[string]int{metav1.NamespaceAll: len(values)}
	}
	listed := make(map[string]bool)
	for ns, count := range counts {
		if count > 1 {
			listed[ns] = list(ns, func(namespace, name string, value T) {
				key := types.NamespacedName{Namespace: namespace, Name: name}
				if _, ok := values[key]; ok {
					values[key] = value
				}
			})
		}
	}
	return func(namespace, name string) (T, bool) {
		value, requested := values[types.NamespacedName{Namespace: namespace, Name: name}]
		return value, !requested || listed[namespace] || listed[metav1.NamespaceAll]
	}
}

// EndpointLookup resolves selected Services to Endpoints, without exposing
// other entries returned by a bulk LIST.
func EndpointLookup(ctx context.Context, client kubernetes.Interface, keys []types.NamespacedName, allNamespaces bool) func(string, string) (*corev1.Endpoints, error) {
	lookup := batchLookup(keys, allNamespaces, func(ns string, add func(string, string, *corev1.Endpoints)) bool {
		items, err := client.CoreV1().Endpoints(ns).List(ctx, metav1.ListOptions{})
		if err != nil || items == nil {
			return false
		}
		for i := range items.Items {
			ep := &items.Items[i]
			add(ep.Namespace, ep.Name, ep)
		}
		return true
	})
	return func(namespace, name string) (*corev1.Endpoints, error) {
		ep, resolved := lookup(namespace, name)
		if !resolved {
			var err error
			ep, err = client.CoreV1().Endpoints(namespace).Get(ctx, name, metav1.GetOptions{})
			if err != nil {
				return nil, err
			}
		}
		if ep == nil {
			return nil, apierrors.NewNotFound(corev1.Resource("endpoints"), name)
		}
		return ep, nil
	}
}

// ServiceExists checks only the backends referenced by the selected Ingresses.
func ServiceExists(ctx context.Context, client kubernetes.Interface, keys []types.NamespacedName, allNamespaces bool) func(string, string) bool {
	lookup := batchLookup(keys, allNamespaces, func(ns string, add func(string, string, bool)) bool {
		items, err := client.CoreV1().Services(ns).List(ctx, metav1.ListOptions{})
		if err != nil || items == nil {
			return false
		}
		for i := range items.Items {
			svc := &items.Items[i]
			add(svc.Namespace, svc.Name, true)
		}
		return true
	})
	return func(namespace, name string) bool {
		exists, resolved := lookup(namespace, name)
		if !resolved {
			_, err := client.CoreV1().Services(namespace).Get(ctx, name, metav1.GetOptions{})
			return err == nil
		}
		return exists
	}
}
