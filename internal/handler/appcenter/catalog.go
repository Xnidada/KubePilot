package appcenter

// The store shares the same preflight, resource permissions and deployment
// path as a user-supplied image. No downloaded chart or shell script is run.
type Template struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Category    string  `json:"category"`
	Image       string  `json:"image"`
	Port        int32   `json:"port"`
	Description string  `json:"description"`
	Mount       string  `json:"mount,omitempty"`
	Memory      int64   `json:"memory"`
	Inputs      []Input `json:"inputs,omitempty"`
	Internal    bool    `json:"internal,omitempty"`
}
type Input struct {
	Name   string `json:"name"`
	Label  string `json:"label"`
	Secret bool   `json:"secret"`
	Value  string `json:"value,omitempty"`
}

var Catalog = []Template{
	{ID: "nginx", Name: "Nginx", Category: "网站", Image: "nginx:stable-alpine", Port: 80, Memory: 512, Description: "静态网站与反向代理。默认提供欢迎页，挂载空目录到网站根目录会覆盖示例页面。"},
	{ID: "wordpress", Name: "WordPress", Category: "网站", Image: "wordpress:6-apache", Port: 80, Memory: 1024, Mount: "/var/www/html", Description: "博客与内容管理，需要已创建的 MySQL 数据库。请先在内网完成站点初始化。", Inputs: []Input{{"WORDPRESS_DB_HOST", "MySQL 地址", false, "mysql:3306"}, {"WORDPRESS_DB_NAME", "数据库名称", false, "wordpress"}, {"WORDPRESS_DB_USER", "数据库用户", false, "wordpress"}, {"WORDPRESS_DB_PASSWORD", "数据库密码", true, ""}}},
	{ID: "postgres", Name: "PostgreSQL", Category: "数据库", Image: "postgres:16-alpine", Port: 5432, Memory: 1024, Mount: "/var/lib/postgresql/data", Internal: true, Description: "关系数据库。密码仅用于初始化空数据目录。", Inputs: []Input{{"POSTGRES_DB", "数据库名称", false, "app"}, {"POSTGRES_USER", "管理员", false, "postgres"}, {"POSTGRES_PASSWORD", "初始密码", true, ""}}},
	{ID: "mysql", Name: "MySQL", Category: "数据库", Image: "mysql:8.4", Port: 3306, Memory: 1536, Mount: "/var/lib/mysql", Internal: true, Description: "关系数据库。为应用创建独立账号。密码仅在首次初始化时生效。", Inputs: []Input{{"MYSQL_DATABASE", "数据库名称", false, "wordpress"}, {"MYSQL_USER", "应用用户", false, "wordpress"}, {"MYSQL_PASSWORD", "应用密码", true, ""}, {"MYSQL_ROOT_PASSWORD", "管理员密码", true, ""}}},
	{ID: "mongo", Name: "MongoDB", Category: "数据库", Image: "mongo:8.0", Port: 27017, Memory: 1536, Mount: "/data/db", Internal: true, Description: "文档数据库。初始账号在 admin 数据库中创建。", Inputs: []Input{{"MONGO_INITDB_ROOT_USERNAME", "管理员", false, "admin"}, {"MONGO_INITDB_ROOT_PASSWORD", "初始密码", true, ""}}},
	{ID: "redis", Name: "Redis", Category: "缓存", Image: "redis:7-alpine", Port: 6379, Memory: 512, Mount: "/data", Internal: true, Description: "独立缓存实例，启用密码与 AOF 持久化。", Inputs: []Input{{"REDIS_PASSWORD", "访问密码", true, ""}}},
	{ID: "gitea", Name: "Gitea", Category: "开发工具", Image: "docker.gitea.com/gitea:1", Port: 3000, Memory: 1024, Mount: "/data", Description: "轻量代码仓库，默认使用 HTTP Git，请先在内网完成安装向导。"},
	{ID: "jenkins", Name: "Jenkins", Category: "开发工具", Image: "jenkins/jenkins:lts-jdk21", Port: 8080, Memory: 2048, Mount: "/var/jenkins_home", Description: "持续集成服务。请在内网完成首次解锁和管理员设置。"},
	{ID: "minio", Name: "MinIO", Category: "对象存储", Image: "quay.io/minio/minio:RELEASE.2025-09-07T16-13-09Z", Port: 9000, Memory: 1024, Mount: "/data", Internal: true, Description: "单机 S3 接口。上线前请按维护策略更换为组织已验证的镜像。", Inputs: []Input{{"MINIO_ROOT_USER", "管理员", false, "minio-admin"}, {"MINIO_ROOT_PASSWORD", "管理员密码", true, ""}}},
	{ID: "grafana", Name: "Grafana", Category: "监控", Image: "grafana/grafana:12.3", Port: 3000, Memory: 1024, Mount: "/var/lib/grafana", Description: "可视化仪表盘，安装后添加数据源。", Inputs: []Input{{"GF_SECURITY_ADMIN_PASSWORD", "初始管理员密码", true, ""}}},
	{ID: "prometheus", Name: "Prometheus", Category: "监控", Image: "prom/prometheus:v3.5.0", Port: 9090, Memory: 2048, Mount: "/prometheus", Internal: true, Description: "指标存储，使用镜像内置抓取配置，不自动授予读取其他应用的权限。"},
}

func catalogEntry(id string) *Template {
	for i := range Catalog {
		if Catalog[i].ID == id {
			return &Catalog[i]
		}
	}
	return nil
}
