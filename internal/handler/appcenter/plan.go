package appcenter

import (
	"fmt"
	"github.com/google/uuid"
	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	core "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/utils/ptr"
	"path"
	"regexp"
	"strings"
)

type envInput struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Secret bool   `json:"secret"`
	Remove bool   `json:"remove"`
}

type capacity struct {
	CPU    int64 `json:"cpu"`    // millicores
	Memory int64 `json:"memory"` // MiB
}
type storage struct {
	Mount    string `json:"mount"`
	Size     int64  `json:"size"`
	Class    string `json:"class"`
	Existing string `json:"existing"`
	UID      string `json:"uid,omitempty"`
}
type scalePolicy struct {
	Min int32 `json:"min"`
	Max int32 `json:"max"`
	CPU int32 `json:"cpu"`
}
type install struct {
	Name         string       `json:"name"`
	Template     string       `json:"template"`
	Image        string       `json:"image"`
	PullSecret   string       `json:"pullSecret"`
	Port         int32        `json:"port"`
	Access       string       `json:"access"`
	Domain       string       `json:"domain"`
	IngressClass string       `json:"ingressClass"`
	TLS          string       `json:"tls"`
	HealthPath   string       `json:"healthPath"`
	Replicas     int32        `json:"replicas"`
	Resources    capacity     `json:"resources"`
	Env          []envInput   `json:"env"`
	Storage      *storage     `json:"storage"`
	Scale        *scalePolicy `json:"scale"`
}
type bundle struct {
	deployment *apps.Deployment
	claim      *core.PersistentVolumeClaim
	secret     *core.Secret
	service    *core.Service
	hpa        *autoscaling.HorizontalPodAutoscaler
}

func (c capacity) resources() (core.ResourceRequirements, error) {
	if c.CPU < 10 || c.CPU > 256000 || c.Memory < 32 || c.Memory > 1048576 {
		return core.ResourceRequirements{}, fmt.Errorf("请设置每个实例的 CPU（10–256000 毫核）和内存（32–1048576 MiB）")
	}
	makeList := func(cpu, memory int64) core.ResourceList {
		return core.ResourceList{
			core.ResourceCPU: *resource.NewMilliQuantity(cpu, resource.DecimalSI), core.ResourceMemory: *resource.NewQuantity(memory*1024*1024, resource.BinarySI),
		}
	}
	return core.ResourceRequirements{Requests: makeList(max(10, c.CPU/4), max(32, c.Memory/2)), Limits: makeList(c.CPU, c.Memory)}, nil
}

func (s storage) validate() error {
	if !path.IsAbs(s.Mount) || s.Mount == "/" || path.Clean(s.Mount) != s.Mount || strings.ContainsAny(s.Mount, "\n\r:") {
		return fmt.Errorf("请填写容器内绝对目录，例如 /data，不可覆盖根目录")
	}
	if s.Existing != "" {
		if len(validation.IsDNS1123Subdomain(s.Existing)) > 0 {
			return fmt.Errorf("请选择有效的数据卷")
		}
	} else if s.Size < 1 || s.Size > 16384 {
		return fmt.Errorf("新建数据卷容量应为 1–16384 GiB")
	}
	return nil
}

func (s scalePolicy) build(ns, name string) (*autoscaling.HorizontalPodAutoscaler, error) {
	if s.Min < 1 || s.Max <= s.Min || s.Max > 100 || s.CPU < 10 || s.CPU > 100 {
		return nil, fmt.Errorf("自动扩容需要 1–100 个实例，上限大于下限，目标 CPU 为 10%%–100%%")
	}
	return &autoscaling.HorizontalPodAutoscaler{ObjectMeta: metadata(ns, name), Spec: autoscaling.HorizontalPodAutoscalerSpec{
		ScaleTargetRef: autoscaling.CrossVersionObjectReference{APIVersion: "apps/v1", Kind: "Deployment", Name: name},
		MinReplicas:    &s.Min, MaxReplicas: s.Max, Metrics: []autoscaling.MetricSpec{{Type: autoscaling.ResourceMetricSourceType, Resource: &autoscaling.ResourceMetricSource{Name: core.ResourceCPU, Target: autoscaling.MetricTarget{Type: autoscaling.UtilizationMetricType, AverageUtilization: &s.CPU}}}},
	}}, nil
}

func metadata(ns, name string) meta.ObjectMeta {
	return meta.ObjectMeta{Name: name, Namespace: ns, Labels: map[string]string{managedBy: "kubepilot", application: name}}
}

func checkEnv(inputs []envInput) error {
	seen := map[string]bool{}
	if len(inputs) > 100 {
		return fmt.Errorf("每次最多修改 100 个环境变量")
	}
	for _, e := range inputs {
		if len(validation.IsEnvVarName(e.Name)) > 0 || seen[e.Name] {
			return fmt.Errorf("环境变量名不合法或重复")
		}
		if len(e.Value) > 32768 || strings.ContainsRune(e.Value, 0) {
			return fmt.Errorf("环境变量内容过长或包含无效字符")
		}
		if e.Secret && !e.Remove && e.Value == "" {
			return fmt.Errorf("请填写敏感变量的值")
		}
		seen[e.Name] = true
	}
	return nil
}

// Check only submitted changes during an update. Existing credentials remain
// references and never need to be read back into the form.
func checkTemplateInputs(t *Template, env []envInput, creating bool) error {
	for _, field := range t.Inputs {
		found := false
		for _, e := range env {
			if e.Name != field.Name {
				continue
			}
			found = true
			if e.Remove || strings.TrimSpace(e.Value) == "" {
				return fmt.Errorf("%s是该模板的必填项", field.Label)
			}
			if field.Secret && (!e.Secret || len(e.Value) < 8) {
				return fmt.Errorf("%s至少 8 位，请作为敏感变量保存", field.Label)
			}
			if t.ID == "mysql" && e.Name == "MYSQL_USER" && e.Value == "root" {
				return fmt.Errorf("MySQL 应用用户不能是 root，请为应用创建独立账号")
			}
			if t.ID == "minio" && e.Name == "MINIO_ROOT_USER" && len(e.Value) < 3 {
				return fmt.Errorf("MinIO 管理员名称至少 3 位")
			}
		}
		if creating && !found {
			return fmt.Errorf("请填写%s", field.Label)
		}
	}
	return nil
}

// Keep new database directories clear of filesystem metadata such as
// lost+found. On reinstall only opt in claims created with this layout.
const dataLayout = "kubepilot.io/data-subpath"

func databaseSubPath(template string) string {
	switch template {
	case "postgres", "mysql":
		return "kp-" + template
	}
	return ""
}

// Each change gets a new Secret. Old templates keep referencing the old
// immutable Secret, so version rollback does not silently use the new value.
func applyEnv(ns, name, id string, container *core.Container, inputs []envInput) *core.Secret {
	var secret *core.Secret
	for _, e := range inputs {
		found := -1
		for i, entry := range container.Env {
			if entry.Name == e.Name {
				found = i
				break
			}
		}
		if e.Remove {
			if found >= 0 {
				container.Env = append(container.Env[:found], container.Env[found+1:]...)
			}
			continue
		}
		v := core.EnvVar{Name: e.Name, Value: e.Value}
		if e.Secret {
			if secret == nil {
				m := metadata(ns, name)
				m.Name = "kp-env-" + id
				m.Labels[instanceKey] = id
				secret = &core.Secret{ObjectMeta: m, Immutable: ptr.To(true), Type: core.SecretTypeOpaque, Data: map[string][]byte{}}
			}
			secret.Data[e.Name] = []byte(e.Value)
			v.Value = ""
			v.ValueFrom = &core.EnvVarSource{SecretKeyRef: &core.SecretKeySelector{LocalObjectReference: core.LocalObjectReference{Name: secret.Name}, Key: e.Name}}
		}
		if found >= 0 {
			container.Env[found] = v
		} else {
			container.Env = append(container.Env, v)
		}
	}
	return secret
}

var validImage = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,510}$`)

func validateImage(image string) bool {
	return validImage.MatchString(image) && !strings.Contains(image, "//") && !strings.HasSuffix(image, ":") && !strings.HasSuffix(image, "/")
}

func (in install) build(ns string) (*bundle, error) {
	return in.buildFor(ns, uuid.NewString())
}

func (in install) buildFor(ns, id string) (*bundle, error) {
	if len(validation.IsDNS1035Label(in.Name)) != 0 || len(in.Name) > 50 {
		return nil, fmt.Errorf("应用名称用小写字母开头，限 50 个小写字母、数字和短横线，不能以短横线结尾")
	}
	if !validateImage(in.Image) {
		return nil, fmt.Errorf("请填写镜像地址及版本，不含 http 协议前缀")
	}
	if in.Port < 1 || in.Port > 65535 || in.Replicas < 1 || in.Replicas > 100 {
		return nil, fmt.Errorf("端口需为 1–65535，实例数需为 1–100")
	}
	if in.HealthPath != "" && (!strings.HasPrefix(in.HealthPath, "/") || strings.ContainsAny(in.HealthPath, " \r\n")) {
		return nil, fmt.Errorf("健康检查路径需以 / 开头")
	}
	if err := checkEnv(in.Env); err != nil {
		return nil, err
	}
	res, err := in.Resources.resources()
	if err != nil {
		return nil, err
	}
	d := &apps.Deployment{ObjectMeta: metadata(ns, in.Name)}
	selector := map[string]string{instanceKey: id}
	d.Spec.Replicas = &in.Replicas
	d.Spec.Selector = &meta.LabelSelector{MatchLabels: selector}
	d.Spec.Template.Labels = map[string]string{instanceKey: id, application: in.Name, managedBy: "kubepilot"}
	d.Annotations = map[string]string{"kubepilot.io/access": in.Access}
	pod := &d.Spec.Template.Spec
	pod.AutomountServiceAccountToken = ptr.To(false)
	container := core.Container{Name: in.Name, Image: in.Image, Resources: res, ImagePullPolicy: core.PullIfNotPresent, Ports: []core.ContainerPort{{ContainerPort: in.Port, Name: "main"}}}
	container.ReadinessProbe = &core.Probe{PeriodSeconds: 5, TimeoutSeconds: 3, ProbeHandler: core.ProbeHandler{TCPSocket: &core.TCPSocketAction{Port: intstr.FromInt32(in.Port)}}}
	if in.HealthPath != "" {
		container.ReadinessProbe.ProbeHandler = core.ProbeHandler{HTTPGet: &core.HTTPGetAction{Port: intstr.FromInt32(in.Port), Path: in.HealthPath}}
	}
	if in.PullSecret != "" {
		pod.ImagePullSecrets = []core.LocalObjectReference{{Name: in.PullSecret}}
	}
	if in.Template != "" {
		t := catalogEntry(in.Template)
		if t == nil {
			return nil, fmt.Errorf("应用模板不可用")
		}
		if t.Port != in.Port {
			return nil, fmt.Errorf("模板需要监听端口 %d", t.Port)
		}
		if t.Internal && in.Access != "internal" {
			return nil, fmt.Errorf("此模板仅允许集群内部访问")
		}
		if t.Mount != "" && (in.Storage == nil || in.Storage.Mount != t.Mount) {
			return nil, fmt.Errorf("此模板需要持久化目录 %s", t.Mount)
		}
		if err := checkTemplateInputs(t, in.Env, true); err != nil {
			return nil, err
		}
		d.Labels[templateKey] = in.Template
		switch in.Template {
		case "redis":
			container.Args = []string{"redis-server", "--appendonly", "yes", "--requirepass", "$(REDIS_PASSWORD)"}
		case "minio":
			container.Args = []string{"server", "/data", "--console-address", ":9001"}
		case "jenkins", "gitea", "grafana", "prometheus":
			group := map[string]int64{"jenkins": 1000, "gitea": 1000, "grafana": 472, "prometheus": 65534}[in.Template]
			pod.SecurityContext = &core.PodSecurityContext{FSGroup: &group}
		}
	}
	b := &bundle{deployment: d}
	b.secret = applyEnv(ns, in.Name, id, &container, in.Env)
	if in.Storage != nil {
		s := in.Storage
		if err := s.validate(); err != nil {
			return nil, err
		}
		if in.Replicas != 1 || in.Scale != nil {
			return nil, fmt.Errorf("独占持久卷仅支持单实例，避免并发写入。多副本存储请使用高级配置")
		}
		claim := s.Existing
		if claim == "" {
			claim = in.Name + "-data"
			m := metadata(ns, in.Name)
			m.Name = claim
			m.Labels[instanceKey] = id
			b.claim = &core.PersistentVolumeClaim{ObjectMeta: m, Spec: core.PersistentVolumeClaimSpec{
				AccessModes: []core.PersistentVolumeAccessMode{core.ReadWriteOnce},
				Resources:   core.VolumeResourceRequirements{Requests: core.ResourceList{core.ResourceStorage: *resource.NewQuantity(s.Size<<30, resource.BinarySI)}},
			}}
			if s.Class != "" {
				b.claim.Spec.StorageClassName = &s.Class
			}
		}
		mountData(d, &container, claim, s.Mount)
		if b.claim != nil {
			if in.Template != "" {
				b.claim.Labels[templateKey] = in.Template
			}
			if sub := databaseSubPath(in.Template); sub != "" {
				b.claim.Annotations = map[string]string{dataLayout: sub}
				container.VolumeMounts[0].SubPath = sub
			}
		}
	}
	if in.Scale != nil {
		b.hpa, err = in.Scale.build(ns, in.Name)
		if err != nil {
			return nil, err
		}
		if in.Replicas < in.Scale.Min || in.Replicas > in.Scale.Max {
			return nil, fmt.Errorf("初始实例数应在扩缩容范围内")
		}
	}
	pod.Containers = []core.Container{container}
	b.service, err = buildService(d, in.Access, in.Port)
	if err != nil {
		return nil, err
	}
	return b, nil
}

func mountData(d *apps.Deployment, c *core.Container, claim, mount string) {
	d.Spec.Strategy = apps.DeploymentStrategy{Type: apps.RecreateDeploymentStrategyType}
	p := &d.Spec.Template.Spec
	p.Volumes = append(p.Volumes, core.Volume{Name: "kp-data", VolumeSource: core.VolumeSource{PersistentVolumeClaim: &core.PersistentVolumeClaimVolumeSource{ClaimName: claim}}})
	c.VolumeMounts = append(c.VolumeMounts, core.VolumeMount{Name: "kp-data", MountPath: mount})
}
