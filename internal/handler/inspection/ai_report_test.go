package inspection

import (
	"strings"
	"testing"
)

func TestNormalizeAIReportMarkdownConvertsLegacyJSON(t *testing.T) {
	content := `{"title":"集群报告","executive_summary":"存在一个高风险项","risk_level":"high","top_risks":[{"finding_id":12,"title":"Pod 未就绪","impact":"业务不可用","action":"检查探针","priority":"P0"}],"root_causes":[{"finding_ids":[12],"cause":"探针配置错误","confidence":"high"}],"plan":[{"phase":"立即","actions":["修复探针"],"finding_ids":[12]}],"unknowns":[{"reason":"未检查存储","next_step":"补充存储巡检"}],"evidence_notes":"来自规则引擎"}`
	got := normalizeAIReportMarkdown(content)
	for _, want := range []string{"# 集群报告", "## 主要风险", "finding_id: 12", "## 整改计划", "补充存储巡检"} {
		if !strings.Contains(got, want) {
			t.Fatalf("normalized report missing %q: %s", want, got)
		}
	}
	if strings.HasPrefix(strings.TrimSpace(got), "{") {
		t.Fatalf("legacy JSON was not converted: %s", got)
	}
}

func TestNormalizeAIReportMarkdownPreservesMarkdown(t *testing.T) {
	content := "# 已是 Markdown\n\n## 摘要\n\n报告内容"
	if got := normalizeAIReportMarkdown(content); got != content {
		t.Fatalf("markdown content changed unexpectedly: %q", got)
	}
}
