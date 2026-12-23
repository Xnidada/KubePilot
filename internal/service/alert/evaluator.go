package alert

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/kubepilot/kubepilot/internal/k8s"
	"github.com/kubepilot/kubepilot/internal/model"
	"github.com/kubepilot/kubepilot/internal/pkg/logger"
	"github.com/kubepilot/kubepilot/internal/pkg/netutil"
	"go.uber.org/zap"
	"gorm.io/gorm"
	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	metricsv1beta1 "k8s.io/metrics/pkg/apis/metrics/v1beta1"
)

const (
	DefaultInterval = 60 * time.Second
	CooldownPeriod  = 5 * time.Minute
)

type breachKey struct {
	RuleID    uint
	Namespace string
	Resource  string
}

type Evaluator struct {
	db             *gorm.DB
	notifier       *Notifier
	interval       time.Duration
	prometheusURL  string
	httpClient     *http.Client
	stormEnabled   bool
	stormWindow    time.Duration
	stormThreshold int
	stormSuppress  bool

	mu      sync.Mutex
	cancel  context.CancelFunc
	wg      sync.WaitGroup
	pending map[breachKey]time.Time
}

func NewEvaluator(db *gorm.DB, interval time.Duration, prometheusURL ...string) *Evaluator {
	if interval <= 0 {
		interval = DefaultInterval
	}
	endpoint := ""
	if len(prometheusURL) > 0 {
		endpoint = strings.TrimRight(strings.TrimSpace(prometheusURL[0]), "/")
	}
	return &Evaluator{
		db:             db,
		notifier:       NewNotifier(db),
		interval:       interval,
		prometheusURL:  endpoint,
		httpClient:     &http.Client{Timeout: 20 * time.Second},
		pending:        make(map[breachKey]time.Time),
		stormEnabled:   true,
		stormWindow:    5 * time.Minute,
		stormThreshold: 10,
		stormSuppress:  true,
	}
}

// SetStormPolicy configures duplicate-alert suppression without changing the
// constructor used by existing callers and tests.
func (e *Evaluator) SetStormPolicy(enabled bool, window time.Duration, threshold int, suppress bool) {
	if window <= 0 {
		window = 5 * time.Minute
	}
	if threshold < 1 {
		threshold = 10
	}
	e.mu.Lock()
	e.stormEnabled = enabled
	e.stormWindow = window
	e.stormThreshold = threshold
	e.stormSuppress = suppress
	e.mu.Unlock()
}

func (e *Evaluator) Start() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.cancel != nil {
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	e.cancel = cancel
	e.wg.Add(1)
	go func() {
		defer e.wg.Done()
		e.loop(ctx)
	}()
	logger.Info("alert evaluator started", zap.Duration("interval", e.interval))
}

func (e *Evaluator) Stop() {
	e.mu.Lock()
	cancel := e.cancel
	e.cancel = nil
	e.mu.Unlock()
	if cancel != nil {
		cancel()
		e.wg.Wait()
		logger.Info("alert evaluator stopped")
	}
}

func (e *Evaluator) loop(ctx context.Context) {
	// 启动后先跑一轮
	e.EvaluateAll(ctx)

	ticker := time.NewTicker(e.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			e.EvaluateAll(ctx)
		}
	}
}

func (e *Evaluator) EvaluateAll(ctx context.Context) {
	var rules []model.AlertRule
	if err := e.db.Where("enabled = ?", true).Find(&rules).Error; err != nil {
		logger.Error("failed to load alert rules", zap.Error(err))
		return
	}
	for i := range rules {
		if ctx.Err() != nil {
			return
		}
		e.evaluateRule(ctx, &rules[i])
	}
	e.processEscalations(ctx)
}

func (e *Evaluator) processEscalations(ctx context.Context) {
	var policies []model.AlertEscalationPolicy
	if err := e.db.Where("enabled = ?", true).Order("id ASC").Find(&policies).Error; err != nil {
		return
	}
	now := time.Now()
	for _, policy := range policies {
		if policy.DelaySeconds <= 0 {
			continue
		}
		maxLevel := policy.MaxLevel
		if maxLevel <= 0 {
			maxLevel = 3
		}
		query := e.db.Where("status IN ? AND escalation_level < ?", []string{"open", "firing", "acknowledged"}, maxLevel)
		if strings.TrimSpace(policy.Severity) != "" {
			query = query.Where("severity = ?", normalizedSeverity(policy.Severity))
		}
		var incidents []model.Incident
		if err := query.Find(&incidents).Error; err != nil {
			continue
		}
		for i := range incidents {
			incident := &incidents[i]
			if now.Sub(incident.FirstSeenAt) < time.Duration(policy.DelaySeconds)*time.Second {
				continue
			}
			if incident.LastEscalatedAt != nil && now.Sub(*incident.LastEscalatedAt) < time.Duration(policy.DelaySeconds)*time.Second {
				continue
			}
			level := incident.EscalationLevel + 1
			updates := map[string]any{"escalation_level": level, "last_escalated_at": now}
			if err := e.db.Model(incident).Updates(updates).Error; err != nil {
				continue
			}
			details, _ := json.Marshal(map[string]any{"policy_id": policy.ID, "level": level, "reason": "incident exceeded escalation delay"})
			_ = e.db.Create(&model.IncidentTimeline{IncidentID: incident.ID, EventType: "escalated", Details: string(details), CreatedAt: now}).Error
			channels := ParseChannelIDs(policy.Channels)
			if len(channels) > 0 {
				message := fmt.Sprintf("Incident #%d 已升级至 L%d：%s", incident.ID, level, incident.Title)
				_ = e.notifier.Notify(ctx, channels, "[KubePilot] 告警升级", message, "escalated", nil)
			}
		}
	}
}

type metricSample struct {
	Namespace string
	Resource  string
	Value     float64
}

func (e *Evaluator) markEval(rule *model.AlertRule, evalErr error) {
	now := time.Now()
	updates := map[string]interface{}{
		"last_eval_at": now,
	}
	if evalErr != nil {
		msg := evalErr.Error()
		if len(msg) > 500 {
			msg = msg[:500]
		}
		updates["last_eval_error"] = msg
	} else {
		updates["last_eval_error"] = ""
	}
	_ = e.db.Model(rule).Updates(updates).Error
	rule.LastEvalAt = &now
	if evalErr != nil {
		rule.LastEvalError = updates["last_eval_error"].(string)
	} else {
		rule.LastEvalError = ""
	}
}

func parseDuration(raw string) (time.Duration, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "0" || raw == "0s" || raw == "0m" {
		return 0, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil {
		return 0, fmt.Errorf("invalid duration %q: %w", raw, err)
	}
	if d < 0 {
		return 0, fmt.Errorf("duration must be non-negative")
	}
	return d, nil
}

func (e *Evaluator) evaluateRule(ctx context.Context, rule *model.AlertRule) {
	duration, err := parseDuration(rule.Duration)
	if err != nil {
		e.markEval(rule, err)
		logger.Warn("invalid alert rule duration",
			zap.Uint("rule_id", rule.ID),
			zap.String("duration", rule.Duration),
			zap.Error(err),
		)
		return
	}

	var client *k8s.ClusterClient
	prometheusRule := strings.EqualFold(strings.TrimSpace(rule.MetricSource), "prometheus") || strings.TrimSpace(rule.Query) != ""
	if !prometheusRule {
		if k8s.Manager == nil {
			e.markEval(rule, fmt.Errorf("k8s manager not initialized"))
			logger.Warn("k8s manager not initialized, skip alert evaluation")
			return
		}
		client, err = k8s.Manager.GetClient(rule.ClusterID)
		if err != nil {
			e.markEval(rule, fmt.Errorf("cluster client: %w", err))
			logger.Warn("failed to get cluster client for alert rule",
				zap.Uint("rule_id", rule.ID),
				zap.Uint("cluster_id", rule.ClusterID),
				zap.Error(err),
			)
			return
		}
		if client.MetricsClient == nil {
			e.markEval(rule, fmt.Errorf("metrics-server unavailable for cluster %d", rule.ClusterID))
			logger.Warn("metrics client unavailable, skip rule",
				zap.Uint("rule_id", rule.ID),
				zap.Uint("cluster_id", rule.ClusterID),
			)
			return
		}
	}

	samples, err := e.collectSamples(ctx, client, rule)
	if err != nil {
		e.markEval(rule, err)
		logger.Error("failed to collect metrics for alert rule",
			zap.Uint("rule_id", rule.ID),
			zap.Error(err),
		)
		return
	}

	e.markEval(rule, nil)
	if len(samples) == 0 {
		e.processNoData(ctx, rule, duration)
		return
	}

	active := make(map[breachKey]struct{}, len(samples))
	for _, sample := range samples {
		key := breachKey{RuleID: rule.ID, Namespace: sample.Namespace, Resource: sample.Resource}
		active[key] = struct{}{}
		e.processSample(ctx, rule, sample, duration)
	}
	if normalizedNoDataState(rule.NoDataState) == "ok" {
		var firingStates []model.AlertState
		if err := e.db.Where("rule_id = ? AND state = ?", rule.ID, "firing").Find(&firingStates).Error; err == nil {
			for i := range firingStates {
				key := breachKey{RuleID: rule.ID, Namespace: firingStates[i].Namespace, Resource: firingStates[i].Resource}
				if _, ok := active[key]; ok {
					continue
				}
				sample := metricSample{Namespace: firingStates[i].Namespace, Resource: firingStates[i].Resource, Value: firingStates[i].Value}
				e.resolve(ctx, rule, sample, &firingStates[i], firingStates[i].Fingerprint)
			}
		}
	}

	// Drop pending entries for this rule that no longer breach.
	e.mu.Lock()
	for key := range e.pending {
		if key.RuleID != rule.ID {
			continue
		}
		if _, ok := active[key]; !ok {
			delete(e.pending, key)
		}
	}
	e.mu.Unlock()
}

func (e *Evaluator) processSample(ctx context.Context, rule *model.AlertRule, sample metricSample, duration time.Duration) {
	now := time.Now()
	fingerprint := alertFingerprint(rule.ID, sample.Namespace, sample.Resource, rule.Metric)
	var state model.AlertState
	result := e.db.Where("rule_id = ? AND fingerprint = ?", rule.ID, fingerprint).First(&state)
	if result.Error != nil && result.Error != gorm.ErrRecordNotFound {
		logger.Error("failed to load alert state", zap.Uint("rule_id", rule.ID), zap.Error(result.Error))
		return
	}
	breach := matchCondition(sample.Value, rule.Condition, rule.Threshold)
	if !breach {
		if result.Error == nil && state.State == "firing" {
			e.resolve(ctx, rule, sample, &state, fingerprint)
		}
		if result.Error == nil {
			nowCopy := now
			_ = e.db.Model(&state).Updates(map[string]any{"state": "ok", "value": sample.Value, "last_seen_at": now, "first_breach_at": nil, "last_resolved_at": &nowCopy}).Error
		}
		return
	}
	if result.Error == gorm.ErrRecordNotFound {
		state = model.AlertState{RuleID: rule.ID, ClusterID: rule.ClusterID, Fingerprint: fingerprint, Namespace: sample.Namespace, Resource: sample.Resource, State: "pending", Value: sample.Value}
		state.FirstBreachAt = &now
		if duration <= 0 {
			e.fire(ctx, rule, sample, &state, fingerprint)
			return
		}
		_ = e.db.Create(&state).Error
		return
	}
	updates := map[string]any{"value": sample.Value, "last_seen_at": now}
	if state.State == "firing" {
		_ = e.db.Model(&state).Updates(updates).Error
		return
	}
	if state.FirstBreachAt == nil {
		state.FirstBreachAt = &now
		updates["first_breach_at"] = now
	}
	if duration <= 0 || now.Sub(*state.FirstBreachAt) >= duration {
		e.fire(ctx, rule, sample, &state, fingerprint)
		return
	}
	_ = e.db.Model(&state).Updates(updates).Error
}

func (e *Evaluator) processNoData(ctx context.Context, rule *model.AlertRule, duration time.Duration) {
	stateName := normalizedNoDataState(rule.NoDataState)
	if stateName == "keep" {
		return
	}
	sample := metricSample{Resource: "__no_data__"}
	fingerprint := alertFingerprint(rule.ID, "", sample.Resource, rule.Metric)
	var state model.AlertState
	result := e.db.Where("rule_id = ? AND fingerprint = ?", rule.ID, fingerprint).First(&state)
	if result.Error != nil && result.Error != gorm.ErrRecordNotFound {
		return
	}
	if stateName == "ok" {
		var firingStates []model.AlertState
		if err := e.db.Where("rule_id = ? AND state = ?", rule.ID, "firing").Find(&firingStates).Error; err == nil {
			for i := range firingStates {
				resolvedSample := metricSample{Namespace: firingStates[i].Namespace, Resource: firingStates[i].Resource, Value: firingStates[i].Value}
				e.resolve(ctx, rule, resolvedSample, &firingStates[i], firingStates[i].Fingerprint)
			}
		}
		if result.Error == nil && state.State == "firing" && len(firingStates) == 0 {
			e.resolve(ctx, rule, sample, &state, fingerprint)
		}
		return
	}
	now := time.Now()
	if result.Error == gorm.ErrRecordNotFound {
		state = model.AlertState{RuleID: rule.ID, ClusterID: rule.ClusterID, Fingerprint: fingerprint, Resource: sample.Resource, State: "pending", Value: 0, FirstBreachAt: &now}
		if duration <= 0 {
			e.fire(ctx, rule, sample, &state, fingerprint)
			return
		}
		_ = e.db.Create(&state).Error
		return
	}
	if state.State == "firing" {
		return
	}
	if state.FirstBreachAt == nil {
		state.FirstBreachAt = &now
	}
	if duration <= 0 || now.Sub(*state.FirstBreachAt) >= duration {
		e.fire(ctx, rule, sample, &state, fingerprint)
		return
	}
	_ = e.db.Model(&state).Updates(map[string]any{"last_seen_at": now, "first_breach_at": state.FirstBreachAt}).Error
}

func alertFingerprint(ruleID uint, namespace, resource, metric string) string {
	sum := sha256.Sum256([]byte(fmt.Sprintf("%d|%s|%s|%s", ruleID, namespace, resource, metric)))
	return hex.EncodeToString(sum[:])
}

func (e *Evaluator) getPending(key breachKey) (time.Time, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	t, ok := e.pending[key]
	return t, ok
}

func (e *Evaluator) setPending(key breachKey, t time.Time) {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.pending[key] = t
}

func (e *Evaluator) clearPending(key breachKey) {
	e.mu.Lock()
	defer e.mu.Unlock()
	delete(e.pending, key)
}

func (e *Evaluator) collectSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule) ([]metricSample, error) {
	if strings.EqualFold(strings.TrimSpace(rule.MetricSource), "prometheus") || strings.TrimSpace(rule.Query) != "" {
		return e.collectPrometheusSamples(ctx, rule)
	}
	resourceType := strings.ToLower(strings.TrimSpace(rule.Resource))
	// Resource 字段存的是类型（node/pod/deployment）或具体名称；优先按类型语义处理
	rawMetric := strings.ToLower(strings.TrimSpace(rule.Metric))
	switch rawMetric {
	case "node.condition":
		return e.collectNodeConditionSamples(ctx, client, rule)
	case "pod.restarts", "pod.ready":
		if strings.TrimSpace(rule.Namespace) == "" {
			return nil, fmt.Errorf("pod metric %s requires namespace", rule.Metric)
		}
		return e.collectPodStateSamples(ctx, client, rule, rawMetric)
	case "deployment.availability", "deployment.rollout":
		if strings.TrimSpace(rule.Namespace) == "" {
			return nil, fmt.Errorf("deployment metric %s requires namespace", rule.Metric)
		}
		return e.collectDeploymentStateSamples(ctx, client, rule, rawMetric)
	case "service.backends":
		if strings.TrimSpace(rule.Namespace) == "" {
			return nil, fmt.Errorf("service metric %s requires namespace", rule.Metric)
		}
		return e.collectServiceBackendSamples(ctx, client, rule)
	}
	metric := builtinMetricName(rule.Metric)
	if metric != "cpu" && metric != "memory" {
		return nil, fmt.Errorf("unsupported metric %q", rule.Metric)
	}

	switch resourceType {
	case "", "node", "nodes":
		return e.collectNodeSamples(ctx, client, rule, metric)
	case "pod", "pods":
		if strings.TrimSpace(rule.Namespace) == "" {
			logger.Warn("pod alert rule missing namespace, skip", zap.Uint("rule_id", rule.ID))
			return nil, nil
		}
		return e.collectPodSamples(ctx, client, rule, metric, "")
	case "deployment", "deployments", "deploy":
		if strings.TrimSpace(rule.Namespace) == "" {
			logger.Warn("deployment alert rule missing namespace, skip", zap.Uint("rule_id", rule.ID))
			return nil, nil
		}
		return e.collectDeploymentSamples(ctx, client, rule, metric)
	default:
		// 兼容：resource 填的是具体资源名，需要结合命名空间判断
		if strings.TrimSpace(rule.Namespace) == "" {
			// 当作节点名
			return e.collectNodeSamples(ctx, client, rule, metric)
		}
		return e.collectPodSamples(ctx, client, rule, metric, resourceType)
	}
}

func selectorForRule(rule *model.AlertRule) string {
	raw := strings.TrimSpace(rule.Selector)
	if raw == "" {
		return ""
	}
	var values map[string]string
	if json.Unmarshal([]byte(raw), &values) == nil && len(values) > 0 {
		return labels.SelectorFromSet(labels.Set(values)).String()
	}
	return raw
}

func (e *Evaluator) collectNodeConditionSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule) ([]metricSample, error) {
	nodes, err := client.Clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{LabelSelector: selectorForRule(rule)})
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(rule.Resource)
	result := make([]metricSample, 0, len(nodes.Items))
	for _, node := range nodes.Items {
		if name != "" && name != "node" && name != "nodes" && node.Name != name {
			continue
		}
		value := 0.0
		for _, condition := range node.Status.Conditions {
			if condition.Type == "Ready" && condition.Status == "True" {
				value = 1
				break
			}
		}
		result = append(result, metricSample{Resource: node.Name, Value: value})
	}
	return result, nil
}

func (e *Evaluator) collectPodStateSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule, metric string) ([]metricSample, error) {
	pods, err := client.Clientset.CoreV1().Pods(rule.Namespace).List(ctx, metav1.ListOptions{LabelSelector: selectorForRule(rule)})
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(rule.Resource)
	result := make([]metricSample, 0, len(pods.Items))
	for _, pod := range pods.Items {
		if name != "" && name != "pod" && name != "pods" && pod.Name != name {
			continue
		}
		value := 0.0
		if metric == "pod.restarts" {
			for _, status := range pod.Status.ContainerStatuses {
				value += float64(status.RestartCount)
			}
		} else {
			for _, condition := range pod.Status.Conditions {
				if condition.Type == "Ready" && condition.Status == "True" {
					value = 1
					break
				}
			}
		}
		result = append(result, metricSample{Namespace: pod.Namespace, Resource: pod.Name, Value: value})
	}
	return result, nil
}

func (e *Evaluator) collectDeploymentStateSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule, metric string) ([]metricSample, error) {
	deployments, err := client.Clientset.AppsV1().Deployments(rule.Namespace).List(ctx, metav1.ListOptions{LabelSelector: selectorForRule(rule)})
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(rule.Resource)
	result := make([]metricSample, 0, len(deployments.Items))
	for _, deployment := range deployments.Items {
		if name != "" && name != "deployment" && name != "deployments" && name != "deploy" && deployment.Name != name {
			continue
		}
		value := 0.0
		desired := int32(1)
		if deployment.Spec.Replicas != nil {
			desired = *deployment.Spec.Replicas
		}
		if metric == "deployment.availability" {
			if desired <= 0 {
				value = 100
			} else {
				value = round2(float64(deployment.Status.AvailableReplicas) / float64(desired) * 100)
			}
		} else if deployment.Status.ObservedGeneration >= deployment.Generation && deployment.Status.UpdatedReplicas >= desired && deployment.Status.AvailableReplicas >= desired {
			value = 1
		}
		result = append(result, metricSample{Namespace: deployment.Namespace, Resource: deployment.Name, Value: value})
	}
	return result, nil
}

func (e *Evaluator) collectServiceBackendSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule) ([]metricSample, error) {
	endpoints, err := client.Clientset.CoreV1().Endpoints(rule.Namespace).List(ctx, metav1.ListOptions{LabelSelector: selectorForRule(rule)})
	if err != nil {
		return nil, err
	}
	name := strings.TrimSpace(rule.Resource)
	result := make([]metricSample, 0, len(endpoints.Items))
	for _, endpoint := range endpoints.Items {
		if name != "" && name != "service" && name != "services" && endpoint.Name != name {
			continue
		}
		count := 0
		for _, subset := range endpoint.Subsets {
			count += len(subset.Addresses)
		}
		result = append(result, metricSample{Namespace: endpoint.Namespace, Resource: endpoint.Name, Value: float64(count)})
	}
	return result, nil
}

// builtinMetricName accepts both the compact names used by legacy rules and
// the catalog keys exposed by the enterprise alert UI.
func builtinMetricName(raw string) string {
	metric := strings.ToLower(strings.TrimSpace(raw))
	switch metric {
	case "cpu", "node.cpu.usage", "pod.cpu.usage", "deployment.cpu.usage":
		return "cpu"
	case "memory", "node.memory.usage", "pod.memory.usage", "deployment.memory.usage":
		return "memory"
	default:
		return metric
	}
}

func (e *Evaluator) collectPrometheusSamples(ctx context.Context, rule *model.AlertRule) ([]metricSample, error) {
	if e.prometheusURL == "" {
		return nil, fmt.Errorf("Prometheus/VictoriaMetrics endpoint is not configured")
	}
	query := strings.TrimSpace(rule.Query)
	if query == "" {
		query = strings.TrimSpace(rule.Metric)
	}
	if query == "" || len(query) > 4096 {
		return nil, fmt.Errorf("prometheus query is required and must be <= 4096 characters")
	}
	if err := netutil.ValidateOutboundURL(e.prometheusURL); err != nil {
		return nil, err
	}
	endpoint := e.prometheusURL + "/api/v1/query?query=" + url.QueryEscape(query)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, err
	}
	resp, err := e.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("prometheus returned %s", resp.Status)
	}
	var payload struct {
		Status string `json:"status"`
		Data   struct {
			Result []struct {
				Metric map[string]string `json:"metric"`
				Value  []any             `json:"value"`
			} `json:"result"`
		} `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, err
	}
	if payload.Status != "success" {
		return nil, fmt.Errorf("prometheus query failed")
	}
	samples := make([]metricSample, 0, len(payload.Data.Result))
	for _, item := range payload.Data.Result {
		if len(item.Value) < 2 {
			continue
		}
		text, ok := item.Value[1].(string)
		if !ok {
			continue
		}
		value, err := strconv.ParseFloat(text, 64)
		if err != nil {
			continue
		}
		namespace := item.Metric["namespace"]
		resource := item.Metric["pod"]
		if resource == "" {
			resource = item.Metric["deployment"]
		}
		if resource == "" {
			resource = item.Metric["instance"]
		}
		if resource == "" {
			resource = item.Metric["node"]
		}
		if resource == "" {
			resource = item.Metric["job"]
		}
		if resource == "" {
			resource = "prometheus-result"
		}
		samples = append(samples, metricSample{Namespace: namespace, Resource: resource, Value: value})
	}
	return samples, nil
}

func (e *Evaluator) collectNodeSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule, metric string) ([]metricSample, error) {
	nodes, err := client.Clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{LabelSelector: selectorForRule(rule)})
	if err != nil {
		return nil, err
	}
	nodeMetrics, err := client.MetricsClient.MetricsV1beta1().NodeMetricses().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("metrics-server unavailable: %w", err)
	}
	usageByName := make(map[string]struct {
		cpuMilli int64
		memMi    int64
	}, len(nodeMetrics.Items))
	for _, nm := range nodeMetrics.Items {
		usageByName[nm.Name] = struct {
			cpuMilli int64
			memMi    int64
		}{
			cpuMilli: nm.Usage.Cpu().MilliValue(),
			memMi:    nm.Usage.Memory().Value() / (1024 * 1024),
		}
	}

	targetName := ""
	rt := strings.ToLower(strings.TrimSpace(rule.Resource))
	if rt != "" && rt != "node" && rt != "nodes" {
		targetName = rule.Resource
	}

	samples := make([]metricSample, 0)
	for _, node := range nodes.Items {
		if targetName != "" && node.Name != targetName {
			continue
		}
		usage, ok := usageByName[node.Name]
		if !ok {
			continue
		}
		var value float64
		switch metric {
		case "cpu":
			cap := node.Status.Capacity.Cpu().MilliValue()
			if cap <= 0 {
				continue
			}
			value = round2(float64(usage.cpuMilli) / float64(cap) * 100)
		case "memory":
			cap := node.Status.Capacity.Memory().Value() / (1024 * 1024)
			if cap <= 0 {
				continue
			}
			value = round2(float64(usage.memMi) / float64(cap) * 100)
		}
		samples = append(samples, metricSample{
			Resource: node.Name,
			Value:    value,
		})
	}
	return samples, nil
}

func (e *Evaluator) collectPodSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule, metric, podName string) ([]metricSample, error) {
	ns := rule.Namespace
	pods, err := client.Clientset.CoreV1().Pods(ns).List(ctx, metav1.ListOptions{LabelSelector: selectorForRule(rule)})
	if err != nil {
		return nil, err
	}
	allowed := make(map[string]struct{}, len(pods.Items))
	for _, pod := range pods.Items {
		allowed[pod.Name] = struct{}{}
	}
	podMetrics, err := client.MetricsClient.MetricsV1beta1().PodMetricses(ns).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("metrics-server unavailable: %w", err)
	}

	// 若未指定具体 pod 名，且 resource 不是类型关键字，则 resource 可能是 pod 名
	if podName == "" {
		rt := strings.ToLower(strings.TrimSpace(rule.Resource))
		if rt != "" && rt != "pod" && rt != "pods" {
			podName = rule.Resource
		}
	}

	samples := make([]metricSample, 0)
	for _, pm := range podMetrics.Items {
		if _, ok := allowed[pm.Name]; !ok {
			continue
		}
		if podName != "" && pm.Name != podName {
			continue
		}
		var cpuMilli, memMi int64
		for _, c := range pm.Containers {
			cpuMilli += c.Usage.Cpu().MilliValue()
			memMi += c.Usage.Memory().Value() / (1024 * 1024)
		}
		var value float64
		switch metric {
		case "cpu":
			value = float64(cpuMilli)
		case "memory":
			value = float64(memMi)
		}
		samples = append(samples, metricSample{
			Namespace: pm.Namespace,
			Resource:  pm.Name,
			Value:     value,
		})
	}
	return samples, nil
}

func (e *Evaluator) collectDeploymentSamples(ctx context.Context, client *k8s.ClusterClient, rule *model.AlertRule, metric string) ([]metricSample, error) {
	ns := rule.Namespace
	deployName := ""
	rt := strings.ToLower(strings.TrimSpace(rule.Resource))
	if rt != "" && rt != "deployment" && rt != "deployments" && rt != "deploy" {
		deployName = rule.Resource
	}

	deploys, err := client.Clientset.AppsV1().Deployments(ns).List(ctx, metav1.ListOptions{LabelSelector: selectorForRule(rule)})
	if err != nil {
		return nil, err
	}

	podMetrics, err := client.MetricsClient.MetricsV1beta1().PodMetricses(ns).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("metrics-server unavailable: %w", err)
	}

	return deploymentSamples(deploys.Items, podMetrics.Items, ns, deployName, metric), nil
}

// Index one required equality per
// selector, preferring the label shared by the fewest Deployments. Always
// verify the complete selector, including expressions, before counting a Pod.
func deploymentSamples(deploys []appsv1.Deployment, pods []metricsv1beta1.PodMetrics, ns, deployName, metric string) []metricSample {
	type pair struct{ key, value string }
	type aggregate struct {
		selector labels.Selector
		total    int64
	}
	frequency := make(map[pair]int)
	for i := range deploys {
		d := &deploys[i]
		if d.Spec.Selector == nil || (deployName != "" && d.Name != deployName) {
			continue
		}
		for k, v := range d.Spec.Selector.MatchLabels {
			frequency[pair{k, v}]++
		}
	}
	byDeploy := make(map[string]*aggregate, len(deploys))
	index := make(map[pair][]*aggregate, len(frequency))
	var fallback []*aggregate
	for i := range deploys {
		d := &deploys[i]
		if deployName != "" && d.Name != deployName {
			continue
		}
		a := &aggregate{}
		byDeploy[d.Name] = a
		if d.Spec.Selector == nil {
			continue
		}
		// The API server already validated these labels. Wrap the immutable
		// match set instead of allocating requirements for each equality.
		a.selector = labels.ValidatedSetSelector(d.Spec.Selector.MatchLabels)
		if len(d.Spec.Selector.MatchExpressions) != 0 {
			selector, err := metav1.LabelSelectorAsSelector(d.Spec.Selector)
			if err != nil {
				continue
			}
			a.selector = selector
		}
		if len(d.Spec.Selector.MatchLabels) == 0 {
			// Empty and expression-only selectors have no required equality.
			fallback = append(fallback, a)
			continue
		}
		var anchor pair
		best := len(deploys) + 1
		for k, v := range d.Spec.Selector.MatchLabels {
			if n := frequency[pair{k, v}]; n < best {
				anchor, best = pair{k, v}, n
			}
		}
		index[anchor] = append(index[anchor], a)
	}

	for i := range pods {
		pm := &pods[i]
		var usage int64
		computed := false
		add := func(candidates []*aggregate) {
			for _, a := range candidates {
				if !a.selector.Matches(labels.Set(pm.Labels)) {
					continue
				}
				if !computed {
					for j := range pm.Containers {
						resources := pm.Containers[j].Usage
						switch metric {
						case "cpu":
							usage += resources.Cpu().MilliValue()
						case "memory":
							usage += resources.Memory().Value() / (1024 * 1024)
						}
					}
					computed = true
				}
				a.total += usage
			}
		}
		add(fallback)
		if len(index) > 0 {
			for k, v := range pm.Labels {
				add(index[pair{k, v}])
			}
		}
	}

	samples := make([]metricSample, 0, len(byDeploy))
	for name, a := range byDeploy {
		samples = append(samples, metricSample{Namespace: ns, Resource: name, Value: float64(a.total)})
	}
	return samples
}

func (e *Evaluator) fire(ctx context.Context, rule *model.AlertRule, sample metricSample, state *model.AlertState, fingerprint string) {
	now := time.Now()
	if e.isSuppressed(rule, sample, now) {
		if state != nil {
			state.State = "ok"
			state.Value = sample.Value
			_ = e.db.Save(state).Error
		}
		return
	}

	unit := metricUnit(rule)
	message := fmt.Sprintf("规则 %s 触发: %s %s %s %.2f%s (当前值 %.2f%s)",
		rule.Name, sample.Resource, rule.Metric, rule.Condition, rule.Threshold, unit, sample.Value, unit)
	if sample.Resource == "__no_data__" {
		message = fmt.Sprintf("规则 %s 触发: 指标无数据（no_data_state=alert）", rule.Name)
	}
	if d := strings.TrimSpace(rule.Duration); d != "" && d != "0" && d != "0s" && d != "0m" {
		message += fmt.Sprintf(" [持续 %s]", d)
	}

	history := &model.AlertHistory{
		RuleID:         rule.ID,
		ClusterID:      rule.ClusterID,
		Namespace:      sample.Namespace,
		Resource:       sample.Resource,
		Message:        message,
		Value:          sample.Value,
		Fingerprint:    fingerprint,
		CorrelationKey: CorrelationKey(rule.ClusterID, rule.Namespace, rule.Labels, rule.Metric),
		Severity:       normalizedSeverity(rule.Severity),
		Status:         "firing",
		State:          "open",
		TriggeredAt:    now,
	}
	if err := e.db.Create(history).Error; err != nil {
		logger.Error("failed to write alert history", zap.Error(err), zap.Uint("rule_id", rule.ID))
		return
	}
	if state != nil {
		state.State = "firing"
		state.LastFiringAt = &now
		state.LastHistoryID = &history.ID
		state.Value = sample.Value
		_ = e.db.Save(state).Error
	}
	_ = e.upsertIncident(history)
	if e.shouldSuppressStorm(history) {
		return
	}

	_ = e.db.Model(rule).Update("last_alert", now).Error
	rule.LastAlert = &now

	channelIDs := ParseChannelIDs(rule.Channels)
	if len(channelIDs) == 0 {
		logger.Warn("alert rule has no channels, skip notify", zap.Uint("rule_id", rule.ID))
		return
	}
	title := fmt.Sprintf("[KubePilot] %s", rule.Name)
	if err := e.notifier.Notify(ctx, channelIDs, title, message, "firing", history); err != nil {
		logger.Warn("alert notification partially failed", zap.Uint("rule_id", rule.ID), zap.Error(err))
	}
}

func (e *Evaluator) isSuppressed(rule *model.AlertRule, sample metricSample, now time.Time) bool {
	var silences []model.AlertSilence
	if err := e.db.Where("starts_at <= ? AND ends_at > ?", now, now).Find(&silences).Error; err == nil {
		for _, silence := range silences {
			if alertMatchersMatch(silence.Matchers, rule, sample) {
				return true
			}
		}
	}
	var windows []model.AlertMaintenanceWindow
	if err := e.db.Where("starts_at <= ? AND ends_at > ?", now, now).Find(&windows).Error; err == nil {
		for _, window := range windows {
			if alertMatchersMatch(window.Matchers, rule, sample) {
				return true
			}
		}
	}
	return false
}

func alertMatchersMatch(raw string, rule *model.AlertRule, sample metricSample) bool {
	var matchers map[string]string
	if json.Unmarshal([]byte(raw), &matchers) != nil || len(matchers) == 0 {
		return true
	}
	values := map[string]string{"namespace": sample.Namespace, "resource": sample.Resource, "metric": rule.Metric, "severity": normalizedSeverity(rule.Severity), "cluster_id": fmt.Sprint(rule.ClusterID), "rule_id": fmt.Sprint(rule.ID)}
	for key, expected := range matchers {
		if expected != "" && values[key] != expected {
			return false
		}
	}
	return true
}

func (e *Evaluator) resolve(ctx context.Context, rule *model.AlertRule, sample metricSample, state *model.AlertState, fingerprint string) {
	now := time.Now()
	history := &model.AlertHistory{RuleID: rule.ID, ClusterID: rule.ClusterID, Namespace: sample.Namespace, Resource: sample.Resource, Message: fmt.Sprintf("规则 %s 已恢复: %s 当前值 %.2f", rule.Name, sample.Resource, sample.Value), Value: sample.Value, Fingerprint: fingerprint, CorrelationKey: CorrelationKey(rule.ClusterID, rule.Namespace, rule.Labels, rule.Metric), Labels: rule.Labels, Severity: normalizedSeverity(rule.Severity), Status: "resolved", State: "closed", TriggeredAt: now, ResolvedAt: &now}
	if err := e.db.Create(history).Error; err != nil {
		logger.Warn("failed to persist alert recovery", zap.Error(err))
		return
	}
	state.State = "ok"
	state.LastResolvedAt = &now
	state.LastHistoryID = &history.ID
	state.Value = sample.Value
	_ = e.db.Save(state).Error
	_ = e.upsertIncident(history)
	channelIDs := ParseChannelIDs(rule.Channels)
	if len(channelIDs) > 0 {
		_ = e.notifier.Notify(ctx, channelIDs, "[KubePilot] "+rule.Name, history.Message, "resolved", history)
	}
}

func (e *Evaluator) upsertIncident(history *model.AlertHistory) error {
	var incident model.Incident
	active := e.db.Where("status IN ?", []string{"open", "firing", "acknowledged"})
	if strings.TrimSpace(history.CorrelationKey) != "" {
		active = active.Where("correlation_key = ? OR fingerprint = ?", history.CorrelationKey, history.Fingerprint)
	} else {
		active = active.Where("fingerprint = ?", history.Fingerprint)
	}
	result := active.First(&incident)
	if history.Status == "resolved" {
		if result.Error == nil {
			now := time.Now()
			var activeAlerts int64
			_ = e.db.Model(&model.AlertHistory{}).Where("incident_id = ? AND status = ? AND state IN ?", incident.ID, "firing", []string{"open", "acknowledged"}).Count(&activeAlerts).Error
			history.IncidentID = &incident.ID
			_ = e.db.Model(history).Update("incident_id", incident.ID).Error
			_ = e.db.Where("incident_id = ? AND history_id = ?", incident.ID, history.ID).FirstOrCreate(&model.IncidentAlert{IncidentID: incident.ID, HistoryID: history.ID}).Error
			if activeAlerts > 0 {
				return e.db.Model(&incident).Updates(map[string]any{"last_seen_at": now}).Error
			}
			mttr := int64(now.Sub(incident.FirstSeenAt).Seconds())
			return e.db.Model(&incident).Updates(map[string]any{"status": "resolved", "resolved_at": now, "last_seen_at": now, "mttr_seconds": mttr}).Error
		}
		return nil
	}
	now := time.Now()
	if result.Error == gorm.ErrRecordNotFound {
		incident = model.Incident{ClusterID: history.ClusterID, Title: history.Message, Severity: normalizedSeverity(history.Severity), Status: "open", Fingerprint: history.Fingerprint, CorrelationKey: history.CorrelationKey, Summary: history.Message, FirstSeenAt: now, LastSeenAt: now, AlertCount: 1}
		if err := e.db.Create(&incident).Error; err != nil {
			return err
		}
	} else if result.Error == nil {
		_ = e.db.Model(&incident).Updates(map[string]any{"last_seen_at": now, "severity": normalizedSeverity(history.Severity), "alert_count": gorm.Expr("alert_count + ?", 1)}).Error
	} else {
		return result.Error
	}
	history.IncidentID = &incident.ID
	_ = e.db.Model(history).Update("incident_id", incident.ID).Error
	return e.db.Where("incident_id = ? AND history_id = ?", incident.ID, history.ID).FirstOrCreate(&model.IncidentAlert{IncidentID: incident.ID, HistoryID: history.ID}).Error
}

func (e *Evaluator) shouldSuppressStorm(history *model.AlertHistory) bool {
	e.mu.Lock()
	enabled, window, threshold, suppress := e.stormEnabled, e.stormWindow, e.stormThreshold, e.stormSuppress
	e.mu.Unlock()
	if !enabled || !suppress || threshold <= 0 {
		return false
	}
	return SuppressStormHistory(e.db, history, window, threshold)
}

// SuppressStormHistory applies the default storm policy to externally ingested
// Alertmanager events as well as evaluator-generated alerts.
func SuppressStormHistory(db *gorm.DB, history *model.AlertHistory, window time.Duration, threshold int) bool {
	if db == nil || history == nil || threshold <= 0 {
		return false
	}
	if window <= 0 {
		window = 5 * time.Minute
	}
	var count int64
	db.Model(&model.AlertHistory{}).Where("fingerprint = ? AND status = ? AND triggered_at >= ?", history.Fingerprint, "firing", time.Now().Add(-window)).Count(&count)
	if count <= int64(threshold) {
		return false
	}
	_ = db.Model(history).Updates(map[string]any{"state": "suppressed"}).Error
	if history.IncidentID != nil {
		_ = db.Model(&model.Incident{}).Where("id = ?", *history.IncidentID).Updates(map[string]any{"suppressed_count": gorm.Expr("suppressed_count + ?", 1)}).Error
		_ = db.Create(&model.IncidentTimeline{IncidentID: *history.IncidentID, EventType: "storm_suppressed", Details: fmt.Sprintf("fingerprint=%s count=%d window=%s", history.Fingerprint, count, window), CreatedAt: time.Now()}).Error
	}
	return true
}

func CorrelationKey(clusterID uint, namespace, labels, metric string) string {
	values := map[string]string{"cluster_id": fmt.Sprint(clusterID), "namespace": namespace, "metric": metric}
	var parsed map[string]string
	if json.Unmarshal([]byte(labels), &parsed) == nil {
		for _, key := range []string{"service", "workload", "app", "component", "team"} {
			if value := strings.TrimSpace(parsed[key]); value != "" {
				values[key] = value
			}
		}
	}
	dimensionKeys := []string{"service", "workload", "app", "component", "team"}
	hasDimension := false
	for _, key := range dimensionKeys {
		if values[key] != "" {
			hasDimension = true
			break
		}
	}
	keys := []string{"cluster_id", "namespace"}
	if !hasDimension {
		keys = append(keys, "metric")
	}
	keys = append(keys, dimensionKeys...)
	var builder strings.Builder
	for _, key := range keys {
		if value := values[key]; value != "" {
			builder.WriteString(key)
			builder.WriteByte('=')
			builder.WriteString(value)
			builder.WriteByte(';')
		}
	}
	return builder.String()
}

func normalizedSeverity(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "critical", "high", "warning", "medium", "low", "info":
		return strings.ToLower(strings.TrimSpace(value))
	default:
		return "warning"
	}
}

func normalizedNoDataState(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "alert", "ok", "keep":
		return strings.ToLower(strings.TrimSpace(value))
	default:
		return "keep"
	}
}

func metricUnit(rule *model.AlertRule) string {
	rt := strings.ToLower(strings.TrimSpace(rule.Resource))
	isNode := rt == "" || rt == "node" || rt == "nodes" ||
		(strings.TrimSpace(rule.Namespace) == "" &&
			rt != "pod" && rt != "pods" &&
			rt != "deployment" && rt != "deployments" && rt != "deploy")
	switch builtinMetricName(rule.Metric) {
	case "cpu":
		if isNode {
			return "%"
		}
		return "m"
	case "memory":
		if isNode {
			return "%"
		}
		return "Mi"
	case "node.condition", "pod.ready", "deployment.rollout":
		return "state"
	case "pod.restarts", "service.backends":
		return "count"
	case "deployment.availability", "pvc.usage", "ingress.http5xx":
		return "%"
	case "node.network.receive", "node.network.transmit", "pod.network.receive", "pod.network.transmit":
		return "bytes/s"
	default:
		return ""
	}
}

func matchCondition(value float64, condition string, threshold float64) bool {
	switch strings.TrimSpace(condition) {
	case ">":
		return value > threshold
	case "<":
		return value < threshold
	case ">=":
		return value >= threshold
	case "<=":
		return value <= threshold
	case "==", "=":
		return math.Abs(value-threshold) < 1e-9
	case "!=":
		return math.Abs(value-threshold) >= 1e-9
	default:
		return false
	}
}

func round2(f float64) float64 {
	return math.Round(f*100) / 100
}
