package workload

import (
	"context"

	"github.com/kubepilot/kubepilot/internal/k8s"
	"k8s.io/client-go/kubernetes"
)

func claimInUse(ctx context.Context, k kubernetes.Interface, ns, name string) (bool, error) {
	return k8s.ClaimInUse(ctx, k, ns, name)
}
