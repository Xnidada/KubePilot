package alert

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	metricsv1beta1 "k8s.io/metrics/pkg/apis/metrics/v1beta1"
)

// Reference loop from collectDeploymentSamples before indexing. The API
// calls are deliberately outside both implementations and the benchmark.
func deploymentSamplesReference(deploys []appsv1.Deployment, podMetrics []metricsv1beta1.PodMetrics, ns, deployName, metric string) []metricSample {
	type agg struct {
		cpuMilli int64
		memMi    int64
	}
	byDeploy := map[string]*agg{}

	for _, d := range deploys {
		if deployName != "" && d.Name != deployName {
			continue
		}
		byDeploy[d.Name] = &agg{}
		selector, err := metav1.LabelSelectorAsSelector(d.Spec.Selector)
		if err != nil {
			continue
		}
		for _, pm := range podMetrics {
			if !selector.Matches(labels.Set(pm.Labels)) {
				continue
			}
			for _, c := range pm.Containers {
				byDeploy[d.Name].cpuMilli += c.Usage.Cpu().MilliValue()
				byDeploy[d.Name].memMi += c.Usage.Memory().Value() / (1024 * 1024)
			}
		}
	}

	samples := make([]metricSample, 0, len(byDeploy))
	for name, a := range byDeploy {
		var value float64
		switch metric {
		case "cpu":
			value = float64(a.cpuMilli)
		case "memory":
			value = float64(a.memMi)
		}
		samples = append(samples, metricSample{
			Namespace: ns,
			Resource:  name,
			Value:     value,
		})
	}
	return samples
}

func compareDeploymentSamples(t testing.TB, deploys []appsv1.Deployment, pods []metricsv1beta1.PodMetrics, name, metric string) {
	t.Helper()
	want := deploymentSamplesReference(deploys, pods, "team-a", name, metric)
	got := deploymentSamples(deploys, pods, "team-a", name, metric)
	// Both implementations emit one sample per name from a map.
	byName := func(a, b metricSample) int { return strings.Compare(a.Resource, b.Resource) }
	slices.SortFunc(want, byName)
	slices.SortFunc(got, byName)
	if !slices.Equal(got, want) {
		t.Fatalf("%s %q: got %+v, want %+v", metric, name, got, want)
	}
}

func TestDeploymentSamples(t *testing.T) {
	deploy := func(name string, selector *metav1.LabelSelector) appsv1.Deployment {
		return appsv1.Deployment{
			ObjectMeta: metav1.ObjectMeta{Namespace: "team-a", Name: name},
			Spec:       appsv1.DeploymentSpec{Selector: selector},
		}
	}
	deploys := []appsv1.Deployment{
		deploy("api", &metav1.LabelSelector{MatchLabels: map[string]string{"app": "api", "env": "prod"}}),
		deploy("prod", &metav1.LabelSelector{MatchLabels: map[string]string{"env": "prod"}}),
		deploy("mixed", &metav1.LabelSelector{
			MatchLabels: map[string]string{"app": "api"},
			MatchExpressions: []metav1.LabelSelectorRequirement{
				{Key: "env", Operator: metav1.LabelSelectorOpIn, Values: []string{"dev", "prod"}},
				{Key: "disabled", Operator: metav1.LabelSelectorOpDoesNotExist},
			},
		}),
		deploy("not-dev", &metav1.LabelSelector{MatchExpressions: []metav1.LabelSelectorRequirement{
			{Key: "env", Operator: metav1.LabelSelectorOpNotIn, Values: []string{"dev"}},
		}}),
		deploy("empty-label", &metav1.LabelSelector{MatchLabels: map[string]string{"canary": ""}}),
		deploy("missing", &metav1.LabelSelector{MatchLabels: map[string]string{"app": "missing"}}),
		deploy("bad", &metav1.LabelSelector{MatchLabels: map[string]string{"invalid label": "bad"}}),
		deploy("all", &metav1.LabelSelector{}),
		deploy("nil", nil),
	}
	pod := func(values map[string]string) metricsv1beta1.PodMetrics {
		return metricsv1beta1.PodMetrics{
			ObjectMeta: metav1.ObjectMeta{Namespace: "team-a", Labels: values},
			Containers: []metricsv1beta1.ContainerMetrics{
				{Usage: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("100m"), corev1.ResourceMemory: resource.MustParse("1536Ki")}},
				{Usage: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1n"), corev1.ResourceMemory: resource.MustParse("512Ki")}},
				{},
			},
		}
	}
	pods := []metricsv1beta1.PodMetrics{
		pod(map[string]string{"app": "api", "env": "prod", "canary": ""}),
		pod(map[string]string{"app": "api", "env": "dev", "disabled": "yes"}),
		pod(map[string]string{"app": "other", "env": "prod"}),
		pod(nil),
	}
	for _, metric := range []string{"cpu", "memory", "unknown"} {
		for _, name := range []string{"", "api", "all", "absent"} {
			compareDeploymentSamples(t, deploys, pods, name, metric)
		}
		compareDeploymentSamples(t, deploys, nil, "", metric)
		compareDeploymentSamples(t, nil, pods, "", metric)
	}
}

func BenchmarkDeploymentSamples(b *testing.B) {
	for _, n := range []int{100, 1000, 3000} {
		b.Run(fmt.Sprintf("deployments-%d", n), func(b *testing.B) {
			deploys := make([]appsv1.Deployment, n)
			pods := make([]metricsv1beta1.PodMetrics, 0, n*3)
			for i := range deploys {
				name := fmt.Sprintf("service-%d", i)
				d := &deploys[i]
				d.Namespace, d.Name = "team-a", name
				d.Spec.Selector = &metav1.LabelSelector{MatchLabels: map[string]string{"app": name, "env": "prod"}}
				for j := 0; j < 3; j++ {
					pods = append(pods, metricsv1beta1.PodMetrics{
						ObjectMeta: metav1.ObjectMeta{
							Namespace: "team-a", Name: fmt.Sprintf("%s-%d", name, j),
							Labels: map[string]string{"app": name, "env": "prod", "pod-template-hash": "v1"},
						},
						Containers: []metricsv1beta1.ContainerMetrics{{Usage: corev1.ResourceList{
							corev1.ResourceCPU: resource.MustParse("230m"), corev1.ResourceMemory: resource.MustParse("512Mi"),
						}}},
					})
				}
			}
			compareDeploymentSamples(b, deploys, pods, "", "cpu")
			for _, tc := range []struct {
				name string
				fn   func([]appsv1.Deployment, []metricsv1beta1.PodMetrics, string, string, string) []metricSample
			}{
				{"original", deploymentSamplesReference},
				{"indexed", deploymentSamples},
			} {
				b.Run(tc.name, func(b *testing.B) {
					b.ReportAllocs()
					for b.Loop() {
						if got := tc.fn(deploys, pods, "team-a", "", "cpu"); len(got) != n {
							b.Fatalf("got %d samples, want %d", len(got), n)
						}
					}
				})
			}
		})
	}
}
