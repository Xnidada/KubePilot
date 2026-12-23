package appcenter

import (
	core "k8s.io/api/core/v1"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"testing"
)

func TestImageFailureUsesEventWithoutExposingContent(t *testing.T) {
	e := &core.Event{ObjectMeta: meta.ObjectMeta{Namespace: "test", Name: "image"}, InvolvedObject: core.ObjectReference{UID: "mine"}, Type: "Warning", Reason: "Failed", Message: "Failed to pull image from private-registry: proxyconnect tcp: connection refused"}
	r, k := testRequest(e)
	p := &core.Pod{ObjectMeta: meta.ObjectMeta{UID: "mine"}}
	if got := r.pullReason(p); got != "RegistryProxy" {
		t.Fatalf("unexpected reason %s", got)
	}
	k.ClearActions()
	r.allowed = func(res, _, _ string) bool { return res != "events" }
	if r.pullReason(p) != "" || len(k.Actions()) != 0 {
		t.Fatal("read event without authorization")
	}
	for msg, want := range map[string]string{"manifest unknown": "RegistryImage", "unauthorized": "RegistryAuth", "dial tcp: no such host": "RegistryNetwork", "x509: unknown authority": "RegistryTLS", "too many requests": "RegistryRateLimit", "other": ""} {
		if registryReason(msg) != want {
			t.Fatal(want)
		}
	}
}
