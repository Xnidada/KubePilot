package appcenter

import (
	"strings"
	"time"

	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
)

// Only return a fixed classification. Registry errors can contain internal
// addresses and credentials, so raw messages never leave this handler.
func registryReason(msg string) string {
	text := strings.ToLower(msg)
	contains := func(patterns ...string) bool {
		for _, pattern := range patterns {
			if strings.Contains(text, pattern) {
				return true
			}
		}
		return false
	}
	switch {
	case contains("proxyconnect", "proxy connection", "proxy authentication", "failed to connect to proxy"):
		return "RegistryProxy"
	case contains("manifest unknown", "not found", "no matching manifest", "no match for platform"):
		return "RegistryImage"
	case contains("unauthorized", "pull access denied", "authentication required", "insufficient_scope", "forbidden", "401 unauthorized"):
		return "RegistryAuth"
	case contains("too many requests", "toomanyrequests", "rate limit"):
		return "RegistryRateLimit"
	case contains("x509:", "certificate signed", "tls handshake"):
		return "RegistryTLS"
	case contains("no such host", "dial tcp", "connection refused", "network is unreachable", "timed out", "timeout", "deadline exceeded"):
		return "RegistryNetwork"
	}
	return ""
}

func (r *request) pullReason(p *core.Pod) string {
	for _, group := range [][]core.ContainerStatus{p.Status.InitContainerStatuses, p.Status.ContainerStatuses} {
		for _, ct := range group {
			if ct.State.Waiting == nil {
				continue
			}
			if reason := registryReason(ct.State.Waiting.Message); reason != "" {
				return reason
			}
		}
	}
	if p.UID == "" || !r.can("events", "view") {
		return ""
	}
	selector := fields.AndSelectors(fields.OneTermEqualSelector("involvedObject.uid", string(p.UID)), fields.OneTermEqualSelector("type", "Warning"))
	events, err := r.client.CoreV1().Events(r.ns).List(r.ctx, meta.ListOptions{FieldSelector: selector.String(), Limit: 40})
	if err != nil {
		return ""
	}
	var latest time.Time
	best := ""
	for _, e := range events.Items {
		if e.InvolvedObject.UID != p.UID || e.Reason != "Failed" || !strings.Contains(strings.ToLower(e.Message), "image") {
			continue
		}
		reason := registryReason(e.Message)
		at := e.LastTimestamp.Time
		if at.IsZero() {
			at = e.CreationTimestamp.Time
		}
		if reason != "" && !at.Before(latest) {
			latest = at
			best = reason
		}
	}
	return best
}
