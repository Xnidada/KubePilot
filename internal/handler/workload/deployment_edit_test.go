package workload

import (
	"encoding/json"
	"reflect"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"
)

func TestEditedRollingUpdatePreservesUnitsAndOmittedValues(t *testing.T) {
	original := appsv1.DeploymentStrategy{
		Type: appsv1.RollingUpdateDeploymentStrategyType,
		RollingUpdate: &appsv1.RollingUpdateDeployment{
			MaxSurge:       ptr.To(intstr.FromString("25%")),
			MaxUnavailable: ptr.To(intstr.FromString("10%")),
		},
	}
	for _, tc := range []struct {
		body               string
		surge, unavailable intstr.IntOrString
	}{
		{`{}`, intstr.FromString("25%"), intstr.FromString("10%")},
		{`{"max_surge":2}`, intstr.FromInt(2), intstr.FromString("10%")},
		{`{"max_unavailable":0}`, intstr.FromString("25%"), intstr.FromInt(0)},
		{`{"max_surge":"40%","max_unavailable":"15%"}`, intstr.FromString("40%"), intstr.FromString("15%")},
	} {
		t.Run(tc.body, func(t *testing.T) {
			var req UpdateDeploymentRequest
			if err := json.Unmarshal([]byte(tc.body), &req); err != nil {
				t.Fatal(err)
			}
			got := original.DeepCopy()
			applyRollingUpdate(got, req.MaxSurge, req.MaxUnavail)
			want := original.DeepCopy()
			want.RollingUpdate.MaxSurge = &tc.surge
			want.RollingUpdate.MaxUnavailable = &tc.unavailable
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("rolling update mismatch: got %+v, want %+v", got.RollingUpdate, want.RollingUpdate)
			}
		})
	}
	recreate := appsv1.DeploymentStrategy{Type: appsv1.RecreateDeploymentStrategyType}
	applyRollingUpdate(&recreate, nil, nil)
	if recreate.Type != appsv1.RecreateDeploymentStrategyType || recreate.RollingUpdate != nil {
		t.Fatal("editing unrelated fields converted Recreate into RollingUpdate")
	}
}

func TestEditedProbeRoundTrip(t *testing.T) {
	for name, handler := range map[string]corev1.ProbeHandler{
		"https": {HTTPGet: &corev1.HTTPGetAction{
			Path: "/ready", Port: intstr.FromString("admin"), Scheme: corev1.URISchemeHTTPS,
			Host: "health.example", HTTPHeaders: []corev1.HTTPHeader{{Name: "X-Probe", Value: "ready"}},
		}},
		"tcp":  {TCPSocket: &corev1.TCPSocketAction{Port: intstr.FromString("tcp"), Host: "localhost"}},
		"exec": {Exec: &corev1.ExecAction{Command: []string{"/bin/check", "two words"}}},
		"grpc": {GRPC: &corev1.GRPCAction{Port: 9000, Service: ptr.To("health")}},
	} {
		t.Run(name, func(t *testing.T) {
			old := &corev1.Probe{
				ProbeHandler: handler, InitialDelaySeconds: 17, PeriodSeconds: 45, TimeoutSeconds: 7,
				SuccessThreshold: 1, FailureThreshold: 6, TerminationGracePeriodSeconds: ptr.To[int64](25),
			}
			want := old.DeepCopy()
			got := mergeEditedProbe(old, parseProbe(old))
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("an unrelated container edit changed the %s probe: got %+v, want %+v", name, got, want)
			}
			if mergeEditedProbe(old, nil) != nil {
				t.Fatal("explicitly disabling a probe should remove it")
			}
		})
	}
}

func TestEditedProbePathOnlyAndNewProbe(t *testing.T) {
	old := &corev1.Probe{
		ProbeHandler: corev1.ProbeHandler{HTTPGet: &corev1.HTTPGetAction{
			Path: "/old", Port: intstr.FromInt(8443), Scheme: corev1.URISchemeHTTPS, Host: "app.example",
			HTTPHeaders: []corev1.HTTPHeader{{Name: "X-Check", Value: "probe"}},
		}},
		InitialDelaySeconds: 19, PeriodSeconds: 7, TimeoutSeconds: 2, SuccessThreshold: 2, FailureThreshold: 4,
	}
	want := old.DeepCopy()
	want.HTTPGet.Path = "/new"
	cfg := parseProbe(old)
	cfg.HTTPGet.Path = "/new"
	if got := mergeEditedProbe(old, cfg); !reflect.DeepEqual(got, want) {
		t.Fatalf("editing the path must preserve all other settings: got %+v, want %+v", got, want)
	}
	fresh := &ProbeConfig{ProbeType: "tcp", TCPSocket: &TCPSocket{Port: 8081}}
	got := mergeEditedProbe(nil, fresh)
	if got == nil || got.TCPSocket == nil || got.TCPSocket.Port != intstr.FromInt(8081) {
		t.Fatalf("new TCP probe not applied: %+v", got)
	}
}
