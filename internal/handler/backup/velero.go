package backup

import (
	"context"
	"fmt"
	"strings"

	"github.com/kubepilot/kubepilot/internal/k8s"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
)

const veleroNamespace = "velero"

var (
	veleroBackupGVR = schema.GroupVersionResource{
		Group: "velero.io", Version: "v1", Resource: "backups",
	}
	veleroRestoreGVR = schema.GroupVersionResource{
		Group: "velero.io", Version: "v1", Resource: "restores",
	}
)

func dynamicClientFor(clusterID uint) (dynamic.Interface, error) {
	client, err := k8s.Manager.GetClient(clusterID)
	if err != nil {
		return nil, err
	}
	return dynamic.NewForConfig(client.Config)
}

// VeleroAvailable reports whether the Velero Backup CRD exists in the cluster.
func VeleroAvailable(ctx context.Context, clusterID uint) (bool, error) {
	client, err := k8s.Manager.GetClient(clusterID)
	if err != nil {
		return false, err
	}
	resources, err := client.Discovery.ServerResourcesForGroupVersion("velero.io/v1")
	if err != nil {
		if apierrors.IsNotFound(err) || strings.Contains(err.Error(), "not found") {
			return false, nil
		}
		return false, err
	}
	for _, r := range resources.APIResources {
		if r.Name == "backups" {
			return true, nil
		}
	}
	return false, nil
}

// Only resources returned by a successful Create are tracked. A conflicting
// object with the same name must never be treated as our backup or restore.
func submit(ctx context.Context, clusterID uint, kind, name string, spec map[string]any) (string, error) {
	dyn, err := dynamicClientFor(clusterID)
	if err != nil {
		return "", err
	}
	return submitTo(ctx, dyn, kind, name, spec)
}

func submitTo(ctx context.Context, dyn dynamic.Interface, kind, name string, spec map[string]any) (string, error) {
	gvr := veleroBackupGVR
	if kind == "Restore" {
		gvr = veleroRestoreGVR
	}
	obj := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "velero.io/v1", "kind": kind,
		"metadata": map[string]any{"name": name, "namespace": veleroNamespace},
		"spec":     spec,
	}}
	result, err := dyn.Resource(gvr).Namespace(veleroNamespace).Create(ctx, obj, metav1.CreateOptions{})
	if err != nil {
		return "", err
	}
	if result == nil || result.GetUID() == "" {
		return "", fmt.Errorf("missing Velero UID")
	}
	return string(result.GetUID()), nil
}

func objectStatus(ctx context.Context, id uint, gvr schema.GroupVersionResource, name, uid string) (*unstructured.Unstructured, error) {
	dyn, err := dynamicClientFor(id)
	if err != nil {
		return nil, err
	}
	return readSubmitted(ctx, dyn, gvr, name, uid)
}

func readSubmitted(ctx context.Context, dyn dynamic.Interface, gvr schema.GroupVersionResource, name, uid string) (*unstructured.Unstructured, error) {
	item, err := dyn.Resource(gvr).Namespace(veleroNamespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, err
	}
	if item == nil || uid == "" || string(item.GetUID()) != uid {
		return nil, fmt.Errorf("Velero UID mismatch")
	}
	return item, nil
}
