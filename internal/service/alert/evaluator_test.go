package alert

import "testing"

func TestParseDuration(t *testing.T) {
	cases := []struct {
		in      string
		wantSec int64
		wantErr bool
	}{
		{"", 0, false},
		{"0", 0, false},
		{"5m", 300, false},
		{"1h", 3600, false},
		{"30s", 30, false},
		{"bad", 0, true},
	}
	for _, tc := range cases {
		d, err := parseDuration(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Fatalf("%q: expected error", tc.in)
			}
			continue
		}
		if err != nil {
			t.Fatalf("%q: unexpected error: %v", tc.in, err)
		}
		if int64(d.Seconds()) != tc.wantSec {
			t.Fatalf("%q: got %v want %ds", tc.in, d, tc.wantSec)
		}
	}
}

func TestBuiltinMetricName(t *testing.T) {
	for _, tc := range []struct {
		in, want string
	}{
		{"cpu", "cpu"},
		{"node.cpu.usage", "cpu"},
		{"pod.memory.usage", "memory"},
		{"pod.restarts", "pod.restarts"},
	} {
		if got := builtinMetricName(tc.in); got != tc.want {
			t.Fatalf("builtinMetricName(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestNormalizedNoDataState(t *testing.T) {
	for _, tc := range []struct {
		in, want string
	}{
		{"alert", "alert"},
		{"OK", "ok"},
		{"keep", "keep"},
		{"", "keep"},
		{"invalid", "keep"},
	} {
		if got := normalizedNoDataState(tc.in); got != tc.want {
			t.Fatalf("normalizedNoDataState(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestCorrelationKeyUsesStableDimensions(t *testing.T) {
	first := CorrelationKey(1, "default", `{"app":"api","pod":"api-123"}`, "cpu")
	second := CorrelationKey(1, "default", `{"app":"api","pod":"api-456"}`, "cpu")
	if first != second {
		t.Fatalf("resource-specific labels should not split correlation key: %q != %q", first, second)
	}
	if CorrelationKey(2, "default", `{"app":"api"}`, "cpu") == first {
		t.Fatal("cluster must remain part of correlation key")
	}
}
