package model

import (
	"time"

	"gorm.io/gorm"
)

type AlertRule struct {
	ID                uint           `json:"id" gorm:"primaryKey"`
	Name              string         `json:"name" gorm:"size:128;not null"`
	ClusterID         uint           `json:"cluster_id" gorm:"index;not null"`
	Cluster           Cluster        `json:"cluster" gorm:"foreignKey:ClusterID"`
	Namespace         string         `json:"namespace" gorm:"size:64"`
	Resource          string         `json:"resource" gorm:"size:64"`                        // node, pod, deployment
	Metric            string         `json:"metric" gorm:"size:64;not null"`                 // cpu, memory, disk, restarts
	MetricSource      string         `json:"metric_source" gorm:"size:32;default:'builtin'"` // builtin, prometheus, alertmanager
	Query             string         `json:"query" gorm:"type:text"`                         // PromQL for prometheus rules
	Selector          string         `json:"selector" gorm:"type:text"`                      // JSON label/resource selector
	GroupBy           string         `json:"group_by" gorm:"type:text"`                      // JSON dimensions used for grouping
	Condition         string         `json:"condition" gorm:"size:20;not null"`              // >, <, >=, <=, ==, !=
	Threshold         float64        `json:"threshold" gorm:"not null"`
	RecoveryCondition string         `json:"recovery_condition" gorm:"size:20"`
	RecoveryThreshold *float64       `json:"recovery_threshold"`
	Duration          string         `json:"duration" gorm:"size:20"`   // 5m, 10m, 1h
	Channels          string         `json:"channels" gorm:"type:text"` // JSON array of channel IDs
	Severity          string         `json:"severity" gorm:"size:20;default:'warning'"`
	NoDataState       string         `json:"no_data_state" gorm:"size:20;default:'keep'"` // keep, alert, ok
	Labels            string         `json:"labels" gorm:"type:text"`
	Annotations       string         `json:"annotations" gorm:"type:text"`
	Version           int            `json:"version" gorm:"default:1"`
	Enabled           bool           `json:"enabled" gorm:"default:true"`
	LastAlert         *time.Time     `json:"last_alert"`
	LastEvalAt        *time.Time     `json:"last_eval_at"`
	LastEvalError     string         `json:"last_eval_error" gorm:"size:512"`
	CreatedAt         time.Time      `json:"created_at"`
	UpdatedAt         time.Time      `json:"updated_at"`
	DeletedAt         gorm.DeletedAt `json:"-" gorm:"index"`
}

func (AlertRule) TableName() string {
	return "alert_rules"
}

type AlertHistory struct {
	ID             uint       `json:"id" gorm:"primaryKey"`
	RuleID         uint       `json:"rule_id" gorm:"index"` // 0 表示外部告警（如 Alertmanager）
	ClusterID      uint       `json:"cluster_id" gorm:"index"`
	Namespace      string     `json:"namespace" gorm:"size:64"`
	Resource       string     `json:"resource" gorm:"size:128"`
	Message        string     `json:"message" gorm:"type:text"`
	Value          float64    `json:"value"`
	Fingerprint    string     `json:"fingerprint" gorm:"size:128;index"`
	Severity       string     `json:"severity" gorm:"size:20;index"`
	Labels         string     `json:"labels" gorm:"type:text"`
	CorrelationKey string     `json:"correlation_key" gorm:"size:256;index"`
	Status         string     `json:"status" gorm:"size:20;default:'firing'"` // firing, resolved
	State          string     `json:"state" gorm:"size:20;default:'open'"`    // open, acknowledged, suppressed, closed
	IncidentID     *uint      `json:"incident_id" gorm:"index"`
	AckedBy        *uint      `json:"acked_by"`
	AckedAt        *time.Time `json:"acked_at"`
	TriggeredAt    time.Time  `json:"triggered_at" gorm:"index"`
	ResolvedAt     *time.Time `json:"resolved_at"`
	Notified       bool       `json:"notified"`
	NotifyAt       *time.Time `json:"notify_at"`
}

func (AlertHistory) TableName() string {
	return "alert_history"
}

type NotificationChannel struct {
	ID        uint           `json:"id" gorm:"primaryKey"`
	Name      string         `json:"name" gorm:"size:64;not null"`
	Type      string         `json:"type" gorm:"size:20;not null"` // email, webhook, dingtalk, wechat
	Config    string         `json:"config" gorm:"type:text"`      // JSON config
	Enabled   bool           `json:"enabled" gorm:"default:true"`
	CreatedAt time.Time      `json:"created_at"`
	UpdatedAt time.Time      `json:"updated_at"`
	DeletedAt gorm.DeletedAt `json:"-" gorm:"index"`
}

func (NotificationChannel) TableName() string {
	return "notification_channels"
}

// AlertState persists the state machine for one rule and one resource
// fingerprint. It allows duration, deduplication and recovery to survive
// restarts and work correctly with multiple application replicas.
type AlertState struct {
	ID             uint       `json:"id" gorm:"primaryKey"`
	RuleID         uint       `json:"rule_id" gorm:"uniqueIndex:ux_alert_state_rule_fingerprint"`
	ClusterID      uint       `json:"cluster_id" gorm:"index"`
	Fingerprint    string     `json:"fingerprint" gorm:"size:128;uniqueIndex:ux_alert_state_rule_fingerprint"`
	Namespace      string     `json:"namespace" gorm:"size:128"`
	Resource       string     `json:"resource" gorm:"size:256"`
	State          string     `json:"state" gorm:"size:20;index"` // ok, pending, firing, no_data
	Value          float64    `json:"value"`
	FirstBreachAt  *time.Time `json:"first_breach_at"`
	LastSeenAt     *time.Time `json:"last_seen_at"`
	LastFiringAt   *time.Time `json:"last_firing_at"`
	LastResolvedAt *time.Time `json:"last_resolved_at"`
	LastHistoryID  *uint      `json:"last_history_id"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
}

func (AlertState) TableName() string { return "alert_states" }

// NotificationDelivery records each channel attempt independently.
type NotificationDelivery struct {
	ID          uint       `json:"id" gorm:"primaryKey"`
	HistoryID   uint       `json:"history_id" gorm:"index"`
	ChannelID   uint       `json:"channel_id" gorm:"index"`
	Status      string     `json:"status" gorm:"size:20;index"` // pending, sent, failed
	Attempts    int        `json:"attempts"`
	Error       string     `json:"error" gorm:"type:text"`
	SentAt      *time.Time `json:"sent_at"`
	NextRetryAt *time.Time `json:"next_retry_at"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

func (NotificationDelivery) TableName() string { return "notification_deliveries" }

// MetricDefinition is the versioned, UI-visible metric catalog.
type MetricDefinition struct {
	ID            uint      `json:"id" gorm:"primaryKey"`
	Key           string    `json:"key" gorm:"uniqueIndex;size:128"`
	Name          string    `json:"name" gorm:"size:128"`
	Description   string    `json:"description" gorm:"type:text"`
	Source        string    `json:"source" gorm:"size:32"` // builtin, prometheus
	Query         string    `json:"query" gorm:"type:text"`
	ResourceTypes string    `json:"resource_types" gorm:"type:text"`
	Unit          string    `json:"unit" gorm:"size:32"`
	Aggregation   string    `json:"aggregation" gorm:"size:32"`
	Recommended   string    `json:"recommended" gorm:"type:text"`
	Enabled       bool      `json:"enabled" gorm:"default:true"`
	Version       int       `json:"version" gorm:"default:1"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
}

func (MetricDefinition) TableName() string { return "metric_definitions" }

// Incident groups related alert histories into one operational event.
type Incident struct {
	ID              uint       `json:"id" gorm:"primaryKey"`
	ClusterID       uint       `json:"cluster_id" gorm:"index"`
	Title           string     `json:"title" gorm:"size:256"`
	Severity        string     `json:"severity" gorm:"size:20;index"`
	Status          string     `json:"status" gorm:"size:20;index"` // open, acknowledged, resolved, suppressed
	Fingerprint     string     `json:"fingerprint" gorm:"size:128;index"`
	Summary         string     `json:"summary" gorm:"type:text"`
	OwnerID         *uint      `json:"owner_id" gorm:"index"`
	AssignedAt      *time.Time `json:"assigned_at"`
	AckedAt         *time.Time `json:"acked_at"`
	ResolvedAt      *time.Time `json:"resolved_at"`
	FirstSeenAt     time.Time  `json:"first_seen_at"`
	LastSeenAt      time.Time  `json:"last_seen_at"`
	AIStatus        string     `json:"ai_status" gorm:"size:20"`
	AIReport        string     `json:"ai_report" gorm:"type:text"`
	AIError         string     `json:"ai_error" gorm:"type:text"`
	AITokens        int        `json:"ai_tokens"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
	AlertCount      int        `json:"alert_count" gorm:"default:0"`
	SuppressedCount int        `json:"suppressed_count" gorm:"default:0"`
	EscalationLevel int        `json:"escalation_level" gorm:"default:0"`
	LastEscalatedAt *time.Time `json:"last_escalated_at"`
	MTTASeconds     int64      `json:"mtta_seconds" gorm:"default:0"`
	MTTRSeconds     int64      `json:"mttr_seconds" gorm:"default:0"`
	CorrelationKey  string     `json:"correlation_key" gorm:"size:256;index"`
	RootCause       string     `json:"root_cause" gorm:"type:text"`
}

func (Incident) TableName() string { return "incidents" }

type IncidentAlert struct {
	ID         uint      `json:"id" gorm:"primaryKey"`
	IncidentID uint      `json:"incident_id" gorm:"uniqueIndex:ux_incident_alert"`
	HistoryID  uint      `json:"history_id" gorm:"uniqueIndex:ux_incident_alert"`
	CreatedAt  time.Time `json:"created_at"`
}

func (IncidentAlert) TableName() string { return "incident_alerts" }

// IncidentTimeline is the auditable operational history for assignment,
// acknowledgement, escalation, suppression and automated actions.
type IncidentTimeline struct {
	ID         uint      `json:"id" gorm:"primaryKey"`
	IncidentID uint      `json:"incident_id" gorm:"index"`
	EventType  string    `json:"event_type" gorm:"size:32;index"`
	ActorID    uint      `json:"actor_id" gorm:"index"`
	Details    string    `json:"details" gorm:"type:text"`
	CreatedAt  time.Time `json:"created_at" gorm:"index"`
}

func (IncidentTimeline) TableName() string { return "incident_timelines" }

// AlertEscalationPolicy controls automatic or manual escalation of incidents.
type AlertEscalationPolicy struct {
	ID           uint      `json:"id" gorm:"primaryKey"`
	Name         string    `json:"name" gorm:"size:128;not null"`
	Severity     string    `json:"severity" gorm:"size:20;index"`
	DelaySeconds int       `json:"delay_seconds"`
	Channels     string    `json:"channels" gorm:"type:text"`
	MaxLevel     int       `json:"max_level"`
	Enabled      bool      `json:"enabled" gorm:"default:true"`
	CreatedBy    uint      `json:"created_by" gorm:"index"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

func (AlertEscalationPolicy) TableName() string { return "alert_escalation_policies" }

// AlertSilence and AlertMaintenanceWindow share matcher semantics but have
// separate lifecycles so planned maintenance is auditable.
type AlertSilence struct {
	ID        uint      `json:"id" gorm:"primaryKey"`
	Name      string    `json:"name" gorm:"size:128"`
	Matchers  string    `json:"matchers" gorm:"type:text"`
	Reason    string    `json:"reason" gorm:"type:text"`
	CreatedBy uint      `json:"created_by" gorm:"index"`
	StartsAt  time.Time `json:"starts_at"`
	EndsAt    time.Time `json:"ends_at"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (AlertSilence) TableName() string { return "alert_silences" }

type AlertMaintenanceWindow struct {
	ID        uint      `json:"id" gorm:"primaryKey"`
	Name      string    `json:"name" gorm:"size:128"`
	Matchers  string    `json:"matchers" gorm:"type:text"`
	Reason    string    `json:"reason" gorm:"type:text"`
	CreatedBy uint      `json:"created_by" gorm:"index"`
	StartsAt  time.Time `json:"starts_at"`
	EndsAt    time.Time `json:"ends_at"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (AlertMaintenanceWindow) TableName() string { return "alert_maintenance_windows" }

type AlertActionRequest struct {
	ID          uint       `json:"id" gorm:"primaryKey"`
	IncidentID  uint       `json:"incident_id" gorm:"index"`
	ClusterID   uint       `json:"cluster_id" gorm:"index"`
	ActionType  string     `json:"action_type" gorm:"size:64"`
	Payload     string     `json:"payload" gorm:"type:text"`
	Status      string     `json:"status" gorm:"size:20;index"` // pending, approved, rejected, executed, failed
	RequestedBy uint       `json:"requested_by" gorm:"index"`
	ApprovedBy  *uint      `json:"approved_by" gorm:"index"`
	ApprovedAt  *time.Time `json:"approved_at"`
	ExecutedAt  *time.Time `json:"executed_at"`
	Result      string     `json:"result" gorm:"type:text"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

func (AlertActionRequest) TableName() string { return "alert_action_requests" }
