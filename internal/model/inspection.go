package model

import (
	"time"
)

// InspectionRule 集群巡检规则
type InspectionRule struct {
	ID          uint      `json:"id" gorm:"primaryKey"`
	ClusterID   uint      `json:"cluster_id" gorm:"index;not null"`
	Cluster     Cluster   `json:"cluster" gorm:"foreignKey:ClusterID"`
	Name        string    `json:"name" gorm:"size:128;not null"`
	Description string    `json:"description" gorm:"size:512"`
	Resource    string    `json:"resource" gorm:"size:64;not null"` // node, pod, deployment, service, custom
	Resources   string    `json:"resources" gorm:"type:text"`       // JSON array of resources; Resource remains the legacy primary resource
	CheckType   string    `json:"check_type" gorm:"size:64"`        // status, resource, custom
	Condition   string    `json:"condition" gorm:"size:32"`         // ==, !=, >, <, >=, <=
	Threshold   string    `json:"threshold" gorm:"size:128"`        // 阈值
	Script      string    `json:"script" gorm:"type:text"`          // Lua 脚本或自定义脚本
	CheckID     string    `json:"check_id" gorm:"size:128;index"`
	Category    string    `json:"category" gorm:"size:64;index"`
	Severity    string    `json:"severity" gorm:"size:20;default:'medium'"`
	Namespaces  string    `json:"namespaces" gorm:"type:text"`
	Labels      string    `json:"labels" gorm:"type:text"`
	Version     int       `json:"version" gorm:"default:1"`
	Remediation string    `json:"remediation" gorm:"type:text"`
	Owner       string    `json:"owner" gorm:"size:128"`
	Schedule    string    `json:"schedule" gorm:"size:64"` // cron 表达式, 空表示手动执行
	Enabled     bool      `json:"enabled" gorm:"default:true"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

func (InspectionRule) TableName() string {
	return "inspection_rules"
}

// InspectionReport 巡检报告
type InspectionReport struct {
	ID          uint           `json:"id" gorm:"primaryKey"`
	RuleID      uint           `json:"rule_id" gorm:"index;not null"`
	Rule        InspectionRule `json:"rule" gorm:"foreignKey:RuleID"`
	ClusterID   uint           `json:"cluster_id" gorm:"index;not null"`
	Cluster     Cluster        `json:"cluster" gorm:"foreignKey:ClusterID"`
	Status      string         `json:"status" gorm:"size:20;not null"` // running, completed, failed
	TotalChecks int            `json:"total_checks"`
	Passed      int            `json:"passed"`
	Failed      int            `json:"failed"`
	Warnings    int            `json:"warnings"`
	Error       string         `json:"error" gorm:"type:text"`
	Trigger     string         `json:"trigger" gorm:"size:32;default:'manual'"`
	Scope       string         `json:"scope" gorm:"type:text"`
	Phase       string         `json:"phase" gorm:"size:32"`
	Progress    int            `json:"progress" gorm:"default:0"`
	RiskScore   float64        `json:"risk_score"`
	AIStatus    string         `json:"ai_status" gorm:"size:32"`
	// Pin the canonical column name for existing databases. Older GORM
	// versions could map the AI acronym to `a_iprovider`.
	AIProvider    string     `json:"ai_provider" gorm:"column:ai_provider;size:32"`
	AIModel       string     `json:"ai_model" gorm:"size:128"`
	AIReport      string     `json:"ai_report" gorm:"type:text"`
	AIError       string     `json:"ai_error" gorm:"type:text"`
	AITokens      int        `json:"ai_tokens"`
	StartedBy     uint       `json:"started_by" gorm:"index"`
	BaselineID    *uint      `json:"baseline_id" gorm:"index"`
	ReportVersion int        `json:"report_version" gorm:"default:1"`
	StartedAt     time.Time  `json:"started_at"`
	CompletedAt   *time.Time `json:"completed_at"`
	CreatedAt     time.Time  `json:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at"`
}

func (InspectionReport) TableName() string {
	return "inspection_reports"
}

// InspectionResult 巡检结果
type InspectionResult struct {
	ID           uint             `json:"id" gorm:"primaryKey"`
	ReportID     uint             `json:"report_id" gorm:"index;not null"`
	Report       InspectionReport `json:"report" gorm:"foreignKey:ReportID"`
	ResourceType string           `json:"resource_type" gorm:"size:64;not null"`
	ResourceName string           `json:"resource_name" gorm:"size:128;not null"`
	Namespace    string           `json:"namespace" gorm:"size:64"`
	Status       string           `json:"status" gorm:"size:20;not null"` // pass, fail, warn
	Message      string           `json:"message" gorm:"type:text"`
	Details      string           `json:"details" gorm:"type:text"` // JSON 格式的详细信息
	CheckID      string           `json:"check_id" gorm:"size:128;index"`
	Category     string           `json:"category" gorm:"size:64;index"`
	Severity     string           `json:"severity" gorm:"size:20;index"`
	Fingerprint  string           `json:"fingerprint" gorm:"size:128;index"`
	Evidence     string           `json:"evidence" gorm:"type:text"`
	Remediation  string           `json:"remediation" gorm:"type:text"`
	FirstSeenAt  *time.Time       `json:"first_seen_at"`
	LastSeenAt   *time.Time       `json:"last_seen_at"`
	Occurrence   int              `json:"occurrence"`
	Owner        string           `json:"owner" gorm:"size:128"`
	Acknowledged bool             `json:"acknowledged" gorm:"default:false"`
	ResolvedAt   *time.Time       `json:"resolved_at"`
	CreatedAt    time.Time        `json:"created_at"`
}

func (InspectionResult) TableName() string {
	return "inspection_results"
}
