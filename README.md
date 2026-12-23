<div align="center">

# 🚀 KubePilot

**企业级 Kubernetes 智能运维管理平台**

[![Go](https://img.shields.io/badge/Go-1.26+-00ADD8?style=flat&logo=go)](https://go.dev/)
[![React](https://img.shields.io/badge/React-18-61DAFB?style=flat&logo=react)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat&logo=typescript)](https://www.typescriptlang.org/)
[![Kubernetes](https://img.shields.io/badge/Kubernetes-1.24+-326CE5?style=flat&logo=kubernetes)](https://kubernetes.io/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-4169E1?style=flat&logo=postgresql)](https://www.postgresql.org/)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?style=flat&logo=redis)](https://redis.io/)
[![License](https://img.shields.io/badge/License-Apache%202.0-blue?style=flat)](LICENSE)

</div>

---

## 📖 简介

KubePilot 是一个企业级 Kubernetes 智能运维管理平台：多集群统一管理、工作负载全生命周期、进程内可启停功能模块、AI Agent（原生 Tool Calling、结构化上下文记忆与写操作确认）、备份/SSO/巡检/Event 转发等能力，帮助团队在同一套界面完成日常运维。

全新数据库需通过初始化命令显式设置管理员密码。演示账号默认不创建；如需测试，可显式开启，且不会自动获得任何集群授权。已有部署的用户、角色和集群授权不会被初始化命令重置。

## 第一次使用应用中心

拥有应用查看权限的账号可在顶部切换简洁模式和专业模式。简洁模式从「我的应用」进入，适合发布网站、接口和单实例服务。专业模式保留仪表盘、原生资源、YAML 与运维功能。两种模式使用同一份集群数据和权限。

1. 管理员接入集群并确认连接状态。在「系统 → 角色管理 → 创建角色」选择「使用应用发布者模板」，检查权限后保存，再为用户或用户组授予指定项目空间的写入权限。模板不自动分配给任何账号，不包含删除数据卷或进入终端的权限。
2. 在「部署应用」选择集群和项目空间，输入应用名、镜像及程序监听端口。私有镜像可以先在「镜像仓库」保存拉取凭据。也可从「应用商店」选择预设模板。内置目录由 `modules.appstore.enabled` 控制，使用 Kubernetes API 发布，无需 Helm。
3. 仅在集群中调用的服务选择内部地址。局域网测试可选择节点地址，平台会自动分配端口。节点防火墙决定实际访问范围。负载均衡器依赖集群提供商，可能产生费用。域名入口需要已安装的 IngressClass 和可用控制器。上传 HTTPS 证书后，还需在域名服务商配置 DNS。
4. 需要保留文件时选择保存目录和容量。独占卷只使用一个实例，更新时会先停后启。挂载不会迁移原目录的文件。节点本地存储仍受节点可用性限制。自动扩容要求有 CPU 预留量和可用的资源指标。
5. 点击「检查配置并预览」，核对资源、环境和可达范围，再确认发布。预检会调用服务端 DryRun，镜像能否拉取、实例能否启动仍取决于实际发布。若部分步骤失败，已创建的资源会保留。当前进程可在 15 分钟内继续原申请，只重试尚未完成的步骤。切换副本、进程重启或凭据失效后，先核对资源再单独补齐入口或选用已有数据卷。
6. 在应用详情查看就绪实例和入口后端，点击「验证访问」并打开网站核实。自管节点入口可从平台核对已就绪实例所在节点的 HTTP 响应，浏览器跨域检查有时只能判断是否收到响应。两者均不能保证业务内容正确。内部数据库等服务需从集群内的对应客户端验证。诊断页可直接解释常见错误。AI 提问、日志分析均需用户主动提交，并受模块开关、权限和模型配置约束。

启用 AI 且具备执行权限时，可在镜像部署页用自然语言生成草稿。只接受名称、镜像、端口、资源规格、内部或节点访问方式以及新建卷建议。它不会设置集群、空间、凭据或已有数据卷。不要在需求描述中输入敏感信息。

[应用中心验收与故障复查](docs/application-acceptance.md)

应用中心按 Deployment 展示应用，按控制器归属识别实例，按端口和选择条件关联服务。已有应用的网络关系仅供核对，不会因选择条件相同就获得卸载授权。商店提供 Nginx、WordPress、PostgreSQL、MySQL、MongoDB、Redis、Gitea、Jenkins、MinIO、Grafana、Prometheus 的单实例起始配置。生产使用前请核对镜像来源、版本、初始化步骤、数据兼容性及容量。数据库初始化变量只对空目录生效。

- 发布历史展示集群保留的版本与主要差异。回退只更新实例模板，不会撤销数据库迁移、入口变更或外部凭据内容。更新敏感环境变量会创建新凭据，保留旧版本引用。
- 卸载默认保留所有数据卷和凭据。明确列出的自管入口和扩容策略才会同时移除。删除数据卷是单独的操作，需要输入完整名称、核对实际回收策略并确认备份。采用 Delete 策略时底层数据也可能被删除。
- 生产环境开启双人审批时，直接发布、编辑、卸载和其他直接集群写入受原审批策略限制。应用中心不会替用户批准变更。

## 📸 功能截图

### 概览与集群

| 仪表盘 | 集群管理 | 资源监控 |
|:------:|:--------:|:--------:|
| ![仪表盘](images/00仪表盘.png) | ![集群管理](images/01集群管理.png) | ![资源监控](images/06资源监控.png) |

### 工作负载与网络

| Deployment | 创建 Deployment | Pod |
|:----------:|:--------------:|:---:|
| ![Deployment](images/02deploy.png) | ![创建 Deployment](images/03create%20deply.png) | ![Pod](images/04pod.png) |

| Service | HPA | CRD |
|:-------:|:---:|:---:|
| ![Service](images/18SERVICE.png) | ![HPA](images/17HPA.png) | ![CRD](images/05crd.png) |

### 存储与成本

| PersistentVolume | 资源成本分析 |
|:----------------:|:------------:|
| ![PV](images/19PV.png) | ![成本分析](images/07资源成本分析.png) |

### AI 智能

| AI Agent | AI 智能诊断 | 智能诊断 |
|:--------:|:-----------:|:--------:|
| ![AI Agent](images/08AIAGENT.png) | ![AI 智能诊断](images/16AI%20智能诊断.png) | ![智能诊断](images/09智能诊断.png) |

| 日志问诊 | 资源指南 | 资源状态诊断 |
|:--------:|:--------:|:------------:|
| ![日志问诊](images/10日志问诊.png) | ![资源指南](images/11资源指南.png) | ![资源状态诊断](images/13pod诊断.png) |

### 运维与系统

| 资源依赖图 | 闲置资源检测 | 用户权限 |
|:----------:|:------------:|:--------:|
| ![资源依赖](images/14资源依赖.png) | ![闲置资源](images/15闲置资源检测.png) | ![用户权限](images/12用户权限管理.png) |

| 备份管理 | Webhook 通知 |
|:--------:|:------------:|
| ![备份管理](images/20备份管理.png) | ![Webhook](images/21%20Webhook%20通知.png) |

## ✨ 核心功能

### 🖥️ 集群管理
- 多集群统一管理，支持编辑和健康检查
- 节点管理（查看详情、cordon/uncordon、taint）
- 命名空间管理（创建、编辑标签、删除）
- YAML 在线编辑器（基于 client-go，无需 kubectl）

### 📦 工作负载
| 资源 | 创建 | 查看 | 编辑 | 删除 |
|------|:----:|:----:|:----:|:----:|
| Deployment | ✅ | ✅ | ✅ | ✅ |
| StatefulSet | ✅ | ✅ | ✅ | ✅ |
| DaemonSet | ✅ | ✅ | ✅ | ✅ |
| ReplicaSet | - | ✅ | ✅ | ✅ |
| Pod | ✅ | ✅ | - | ✅ |
| Job | - | ✅ | - | ✅ |
| CronJob | ✅ | ✅ | ✅ | ✅ |
| HPA | ✅ | ✅ | ✅ | ✅ |
| Service | ✅ | ✅ | ✅ | ✅ |
| Ingress | ✅ | ✅ | ✅ | ✅ |
| CRD / 自定义资源 | - | ✅ | - | - |

**页面内能力**：工作负载列表支持批量删除/重启；Deployment/Pod 详情支持 YAML 编辑与对比；诊断能力集成在 AI「智能诊断」与资源详情中（不再提供独立运维子菜单）。

**CronJob 特色功能**：
- 可视化调度配置（每N分钟/每N小时/每天/每周/每月）
- 图形化编辑（支持修改 Command/Args）
- YAML 编辑模式
- 暂停/恢复调度
- 批量操作（批量暂停/恢复/删除）

**Job 说明**：Job 页面为只读视图，创建任务请使用「任务调度」功能。

### 📋 任务调度引擎
- **队列管理** - 创建多个任务队列，设置资源配额和调度策略
- **任务提交** - 支持基础表单模式和 YAML 模式
- **优先级调度** - 0-1000 级优先级控制
- **资源预留** - 支持时间窗口和周期性预留
- **任务监控** - 实时状态、日志查看、K8S Job 关联
- **批量操作** - 支持批量删除任务
- **YAML 模板** - 预置 Job 和 GPU 训练模板

### 💾 存储管理
- **PersistentVolume** - 创建、编辑、删除
- **PersistentVolumeClaim** - 创建、编辑、删除
- **StorageClass** - 完整 CRUD

### ⚙️ 配置管理
- **ConfigMap** - 完整 CRUD
- **Secret** - 完整 CRUD（数据加密显示）
- **ResourceQuota** - 创建、更新、删除
- **NetworkPolicy** - 创建、查看、删除

### 🤖 AI 智能运维
- **AI Agent**（原生 Tool Calling）
  - 读操作：list/get/describe/events/logs、Service/工作负载诊断
  - 写操作：`stage_mutation` 暂存 → 预览/校验 → UI 确认后执行（支持 NodePort、hostPath 挂载等）；YAML 校验失败会返回具体错误，修正后须重新预览
  - 会话按所有者和集群隔离；`admin` / `aiviewer` 可只读浏览其他用户（包括 admin）的对话，但不能用别人的 `conversation_id` 继续执行 Agent 或修改对话
  - 短暂故障的只读工具最多补试 2 次（指数退避）；确认后的写操作重试前核验集群实际状态，无法确认未变更时停止，避免重复写入
  - 模型/流式中断保留已完成的工具结果；失败轨迹支持「重试此查询」（仅只读工具），整轮失败支持「重试本轮」
  - 生产集群双人审批可由 AI 设置开启，默认关闭。开启后直接写入 API、交互终端、租户命名空间及调度任务被阻止，防止绕过审批；仅安全回滚的 Agent 暂存 Deployment 变更可走双人审批链，其他资源须走独立变更预案。关闭时手工操作仍受原有 RBAC/集群授权约束，Agent 写入仍需发起人确认、预览和安全校验。已进入待审批状态的变更仍须审批或取消。变更中心提供证据、差异、观察、回滚及审计导出。生产自动通道拒绝删除、任意 YAML、hostPath 和环境变量值变更
- **上下文与长期记忆** - `conversation_states` 保存目标、待办与经白名单提取的短期资源状态（带来源/置信度/有效期），结合最近消息构造上下文；清空或删除会话时一并清除状态与工具轨迹，并取消待确认写操作。`agent_memories` 仅检索用户偏好和人工填写核验来源的运维知识，按用户/集群与 TTL 过滤；旧版自动生成的“已验证知识”保留供查看/遗忘，但不再注入提示词。历史记忆不是实时集群状态，使用前仍需调用工具核实
- **记忆中心**（`/aiops/memories`）- 查看来源、置信度、有效期和最近 100 条操作审计，手动新增、固定/取消固定、单条或批量遗忘本人未固定的记忆。已验证运维知识要求核验来源，默认 30 天有效；页面显示 Prompt Token、同轮重复工具调用、记忆召回、用户纠正估算、端到端延迟和人工审核的错误陈述率
- **AI 设置** - 管理 LLM 配置及默认模型；删除当前默认配置时会切换到其他配置，唯一的默认配置不可删除。输入/输出单价按美元／百万 Token 展示，并在每次用量写入时快照价格与费用；无快照的历史 Token 单独标为未计价，估算值不是实际账单
- **智能诊断** - 问题诊断（自动获取 describe）、日志分析、资源状态建议
- **AI 工具箱**：
  - 划词解释 - 解释 K8S 概念、命令、配置、错误信息
  - 资源指南 - 分析资源状态，给出健康评分和优化建议
  - YAML 翻译 - YAML 配置中英文翻译
  - 日志问诊 - 粘贴或拉取日志后给出排查建议
- **受限 MCP 服务** - `/api/v1/aiops/mcp` 提供无状态 Streamable HTTP，只开放 `list_workloads`（Pod/Deployment/Service 状态）和 `list_events`；每次请求使用现有用户 Bearer JWT，并同时校验 AI 查看权限、对应资源查看权限及指定集群/命名空间授权。必须指定具体命名空间；不开放写操作、Secret、Pod 完整 YAML 或日志。工具调用只记录元数据审计，不记录查询结果/令牌。
- **Gateway API 专用视图与安装入口** - 网络菜单下查看 GatewayClass、Gateway、HTTPRoute，以及集群提供时的 GRPCRoute、ReferenceGrant；展示关联关系、控制器 Conditions、核心 CRD 与 Envoy Gateway Deployment 状态。读取使用 `custom_resources:view` 并按集群/命名空间授权过滤。集群管理员可在空白集群预览并确认安装固定的 Gateway API v1.6.1 + Envoy Gateway v1.9.1 清单（内置官方发布清单并校验 SHA-256）。安装请求创建数据库持久化任务；后台执行与 HTTP 连接分离，多个副本通过租约认领，副本重启后可恢复固定清单的服务端应用。`kubectl apply` 逐行输出和就绪进度入库，前端轮询展示，关闭/刷新页面后仍可查看。不会覆盖已有/托管 CRD 或其他安装命名空间；失败后的部分资源需人工核查。Envoy Gateway 支持 Kubernetes v1.33–v1.36，运行时 `kubectl` 与集群相差不超过 1 个次版本，安装无需应用容器访问 GitHub。生产双人审批开启时，此直接安装入口会被阻止，需独立变更预案。

> 指标口径：记忆召回率只表示检索命中，不保证答案正确；用户纠正率按消息关键词粗略估算；错误陈述率需 AI 设置编辑权限的人工审核样本，未审核前显示“未评估”。OpenAI/Anthropic 流式最终总结在提供方返回 Token 用量时计入统计与费用；不支持流式用量的兼容接口不估造数值，因此仍可能低估。敏感内容识别为防护规则，仍需人工核查。

### 🔒 安全特性
- JWT 认证 + 平台 RBAC 与集群/命名空间授权 fail-closed（角色决定「能做什么」，集群授权决定「在哪做」）
- 用户组与有效权限预览
- 两步验证 (2FA/TOTP)，支持备份码
- SSO/OAuth2（GitHub、GitLab、Google 等）
- 审计日志只记录元数据，不保留请求体；每个请求返回 `X-Request-ID`，变更可按动作 ID 关联，支持游标式 NDJSON 导出与 JSON 标准输出外部归档
- WebSocket 连接认证；Webhook/告警出站 SSRF 校验

### 🔧 运维与系统模块
进程内模块可启停，统一暴露健康状态与菜单（系统 → 模块）：
- **集群巡检** - 自定义规则，定时巡检，生成报告
- **Event 转发** - 转发 K8S 事件到 Webhook，支持过滤与健康迟滞
- **备份管理（Velero）** - 真实 `velero.io/v1` Backup/Restore；未安装 Velero 时拒绝假成功
- **Webhook 通知** - 平台事件通知渠道
- **任务调度 / AIOps / AppStore** - 对应功能模块
- **环境克隆 / GPU 调度 / 资源依赖图 / 闲置资源清理**

**历史记录清理**：登入日志、备份记录、恢复记录、巡检报告、Webhook 调用日志、Event 转发日志和告警历史支持单条或勾选批量删除；每次仅处理明确选中的 ID（最多 100 条），并受相应 RBAC/集群权限约束。备份/恢复删除只清理平台记录，不删除 Velero 备份或撤销已恢复资源；进行中的备份/恢复/巡检、被恢复记录引用的备份，以及近 24 小时的 Webhook 日志有删除保护。

### 📊 监控告警
- 集群资源概览仪表盘
- 节点压力可视化（CPU/内存/Pod）
- 资源成本分析（支持自定义单价）
- 事件时间线（按时间聚合）
- 告警规则管理（含评估失败可见）
- 告警历史查看及单条/批量删除
- 通知渠道配置

### 🖥️ 终端功能
- Pod 终端 (WebSocket)
- Node Shell (nsenter，支持 Pod 复用)
- 文件管理（浏览、编辑、上传、下载）
- 日志查看（搜索、高亮、下载）

## 🛠️ 技术栈

| 层级 | 技术 |
|------|------|
| **后端** | Go 1.26+, Gin, GORM, client-go |
| **前端** | React 18, TypeScript, Ant Design 5, Zustand |
| **数据库** | PostgreSQL 15, Redis 7 |
| **AI** | OpenAI API, Anthropic API (可扩展) |
| **部署** | Docker, Kubernetes, Helm |

## 🚀 快速开始

### 前置条件

- Go 1.26+
- Node.js 20.19.x 或 22.12+（前端 Vite 8 要求）
- PostgreSQL 15+
- Redis 7+ (可选，支持内存缓存)

### 方式一：Docker Compose（推荐）

```bash
# 克隆项目
git clone https://github.com/Xnidada/KubePilot.git
cd KubePilot

# 修改配置
cp configs/config.example.yaml configs/config.yaml
# 编辑 configs/config.yaml，修改数据库密码和 JWT 密钥

# 启动服务
docker-compose up -d

# 访问
open http://localhost:8080
```

**管理员账号**：`admin`。首次初始化时必须通过 `KUBEPILOT_BOOTSTRAP_ADMIN_PASSWORD` 提供至少 12 字符的独立密码；已有账号的密码不会改变。

### 方式二：Kubernetes

以下清单用于开发/演示，包含单副本和本地依赖，不适合作为生产安装包。生产模板与数据库恢复验收见 [`deploy/k8s/PRODUCTION.md`](deploy/k8s/PRODUCTION.md)。

```bash
# 克隆项目
git clone https://github.com/Xnidada/KubePilot.git
cd KubePilot

# 修改配置
vim deploy/k8s/kubepilot.yaml  # 修改 JWT 密钥等配置

# 部署
kubectl apply -f deploy/k8s/namespace.yaml
kubectl apply -f deploy/k8s/postgres.yaml
kubectl apply -f deploy/k8s/redis.yaml
kubectl apply -f deploy/k8s/kubepilot.yaml

# 访问（NodePort 方式，端口 30080）
open http://<NODE_IP>:30080
```

### 方式三：编译安装

```bash
# 克隆项目
git clone https://github.com/Xnidada/KubePilot.git
cd KubePilot

# 配置
cp configs/config.example.yaml configs/config.yaml
vim configs/config.yaml

# 编译后端
go build -o kubepilot ./cmd/server/

# 编译前端
cd frontend
npm ci
npm run build
cd ..

# 初始化管理员（首次运行前设置强密码）
KUBEPILOT_BOOTSTRAP_ADMIN_PASSWORD='<强随机密码，至少 12 字符>' go run scripts/init-admin.go

# 仅测试环境：可选创建演示用户；不会授予集群访问权限
KUBEPILOT_SEED_DEMO_USERS=true KUBEPILOT_DEMO_PASSWORD='<另一个强随机密码>' go run scripts/init-admin.go

# 运行
./kubepilot
```

## 💾 备份（Velero）

KubePilot「系统 → 备份管理」依赖目标集群中的 **Velero**。未安装 CRD 时，创建备份/恢复会被拒绝（避免虚假成功）。

升级后，旧版未经过 Velero 核验的备份记录不可直接恢复。原有活动计划保留配置并标记为「待确认」。管理员应核对命名空间、资源范围、触发时间和目标存储，再确认启用。手动备份、定时备份和恢复都按 Velero 对象 UID 跟踪真实状态。部分失败不会标记为完成。应用详情的备份入口默认选择整个项目空间，可能包含其他应用和凭据。请核对快照或文件备份结果，并另做数据库一致性备份及恢复验证。

仓库提供开发/单机安装模板（MinIO + Velero Helm）：

```bash
chmod +x deploy/velero/install.sh
./deploy/velero/install.sh install   # 安装
./deploy/velero/install.sh verify    # 校验 CRD / BSL
./deploy/velero/install.sh uninstall # 卸载
```

详细说明见 [`deploy/velero/README.md`](deploy/velero/README.md)。生产环境请将 MinIO 替换为真实对象存储，并修改 `deploy/velero/values-minio.yaml`。

## 📁 项目结构

```
KubePilot/
├── cmd/server/              # 程序入口
├── internal/
│   ├── authz/               # 显式 PolicyRegistry / Authorizer
│   ├── config/              # 配置管理
│   ├── handler/             # HTTP 处理器（aiops/alert/auth/cluster/ops/...）
│   ├── k8s/                 # K8S 客户端
│   ├── llm/                 # LLM 集成（Tool Calling）
│   ├── middleware/          # 认证 / RBAC / 审计 / CORS
│   ├── model/               # 数据模型与种子角色（含 aiviewer）
│   ├── module/              # 进程内模块框架
│   ├── modules/             # aiops / backup / inspection / eventforward / ...
│   ├── pkg/                 # 公共包（缓存/加密/日志）
│   ├── repository/          # 数据仓库
│   ├── router/              # 路由与策略注册
│   └── service/             # 业务服务
├── frontend/                # 前端项目
│   └── src/
│       ├── api/             # API 调用
│       ├── components/      # 组件（终端/YAML/只读横幅等）
│       ├── hooks/           # Hooks（会话管理）
│       ├── pages/           # 页面
│       └── stores/          # 状态管理
├── configs/                 # 配置文件
├── deploy/                  # 部署配置
│   ├── k8s/                 # K8S YAML
│   ├── helm/                # Helm Chart
│   └── velero/              # Velero + MinIO 安装模板（备份依赖）
├── images/                  # README 功能截图（00–21）
├── scripts/                 # 脚本工具
├── docker-compose.yml       # Docker Compose
└── Dockerfile               # Docker 镜像
```

## ⚙️ 配置说明

### 配置文件

```yaml
server:
  host: "0.0.0.0"
  port: 8080
  mode: "release"  # debug, release, test

database:
  driver: "postgres"  # 当前仅支持 PostgreSQL
  host: "localhost"
  port: 5432
  username: "kubepilot"
  password: "YOUR_PASSWORD"
  dbname: "kubepilot"
  sslmode: "disable"

cache:
  type: "redis"  # memory, redis
  addr: "localhost:6379"
  password: ""
  db: 0

jwt:
  secret: "YOUR_JWT_SECRET"  # 必须修改！
  expire_time: 24h
  issuer: "kubepilot"

log:
  level: "info"   # debug, info, warn, error
  format: "json"  # json, console
  output: "stdout"

k8s:
  default_namespace: "default"
  qps: 50.0
  burst: 100
```

### 环境变量

所有配置都支持环境变量覆盖，前缀为 `KUBEPILOT_`：

```bash
KUBEPILOT_DATABASE_HOST=localhost
KUBEPILOT_DATABASE_PORT=5432
KUBEPILOT_DATABASE_PASSWORD=your_password
KUBEPILOT_JWT_SECRET=your_jwt_secret
```

## 📡 API 概览

### 认证
```
POST   /api/v1/auth/login          # 登录
POST   /api/v1/auth/register       # 注册
POST   /api/v1/auth/2fa/verify     # 2FA 验证
```

### 集群管理
```
GET    /api/v1/clusters            # 集群列表
POST   /api/v1/clusters            # 添加集群
PUT    /api/v1/clusters/:id        # 更新集群
DELETE /api/v1/clusters/:id        # 删除集群
POST   /api/v1/clusters/:id/health # 健康检查
GET    /api/v1/clusters/:id/workloads/gateway-api?ns=default # Gateway API 只读视图（ns 可省略）
GET    /api/v1/clusters/:id/workloads/gateway-api/install-plan # 集群管理员查看安装预检与固定清单
POST   /api/v1/clusters/:id/workloads/gateway-api/install      # 集群管理员确认安装（JSON: confirm_cluster）
GET    /api/v1/clusters/:id/workloads/gateway-api/install-job  # 安装任务与持久化日志
```

### 任务调度
```
GET    /api/v1/scheduler/queues    # 队列列表
POST   /api/v1/scheduler/queues    # 创建队列
GET    /api/v1/scheduler/tasks     # 任务列表
POST   /api/v1/scheduler/tasks     # 提交任务
DELETE /api/v1/scheduler/tasks/:id # 删除任务
POST   /api/v1/scheduler/tasks/:id/cancel  # 取消任务
POST   /api/v1/scheduler/tasks/:id/retry   # 重试任务
```

### AI 运维
```
POST   /api/v1/aiops/agent                 # AI Agent（流式见 /agent/stream）
POST   /api/v1/aiops/agent/confirm/:actionId # 确认暂存写操作
POST   /api/v1/aiops/agent/retry-read-tool # 重试失败的只读查询
GET    /api/v1/aiops/conversations         # 对话列表（aiviewer 可见全部）
GET    /api/v1/aiops/memories              # 长期记忆列表
GET    /api/v1/aiops/memories/audit        # 最近 100 条记忆操作审计
POST   /api/v1/aiops/memories              # 新增记忆
POST   /api/v1/aiops/memories/:id/pin      # 固定/取消固定
DELETE /api/v1/aiops/memories/:id          # 遗忘单条记忆
POST   /api/v1/aiops/memories/batch-forget # 批量遗忘，body: {"ids":[1,2]}
GET    /api/v1/aiops/memory-metrics        # 上下文质量指标
GET    /api/v1/system/audit-logs/export?after_id=0&limit=500 # 游标式审计元数据 NDJSON
GET    /api/v1/aiops/memory-metrics/review-samples # 待审核回答（AI 设置编辑权限）
PUT    /api/v1/aiops/memory-metrics/:id/review # 标注错误陈述（AI 设置编辑权限）
DELETE /api/v1/aiops/configs/:id          # 删除 LLM 配置
POST   /api/v1/aiops/diagnose              # 智能诊断
POST   /api/v1/aiops/explain               # 划词解释
POST   /api/v1/aiops/resource-guide        # 资源指南
POST   /api/v1/aiops/translate-yaml        # YAML 翻译
POST   /api/v1/aiops/analyze-logs          # 日志问诊
POST   /api/v1/aiops/mcp                   # 受限只读 MCP（Streamable HTTP）
```

### 运维工具
```
GET    /api/v1/ops/:id/nodes/pressure           # 节点压力
GET    /api/v1/ops/:id/events/timeline          # 事件时间线
GET    /api/v1/ops/:id/resource-graph           # 资源依赖图
GET    /api/v1/ops/:id/rbac                     # RBAC 可视化
GET    /api/v1/ops/:id/idle-resources           # 闲置资源
GET    /api/v1/modules                          # 功能模块健康与详情
```

### 巡检与事件
```
GET    /api/v1/inspection/rules     # 巡检规则
POST   /api/v1/inspection/rules/:id/run  # 执行巡检
GET    /api/v1/event-forward/rules  # 转发规则
POST   /api/v1/event-forward/rules/:id/test # 测试转发
```

巡检目前只支持 Node、Pod、Deployment、Service 的基础状态检查，其中 Service 仅确认 ClusterIP 配置，未验证后端可用性，因此只给告警、不判定为通过。自定义脚本、资源用量、条件/阈值检查尚未实现；新建/更新这类规则会返回具体错误，历史规则运行时会生成 `failed` 报告。检查失败或结果为空也不会再被标为通过。

### 历史记录删除

以下资源均提供 `DELETE .../:id` 单条删除和 `POST .../batch-delete` 批量删除（请求体 `{"ids":[1,2]}`）：

```text
/api/v1/system/login-logs
/api/v1/backups
/api/v1/backups/restores
/api/v1/inspection/reports
/api/v1/webhooks/logs
/api/v1/event-forward/logs
/api/v1/alerts/history
```

## 🔐 权限说明

### 预定义角色

| 角色 | 说明 | 权限 |
|------|------|------|
| admin | 系统管理员 | 全部权限 |
| operator | 运维人员 | 管理工作负载、告警、任务调度 |
| user | 开发人员 | 查看、创建工作负载 |
| viewer | 只读用户 | 仅查看（不含 AI 智能） |
| aiviewer | AI 只读用户 | viewer + 可浏览 AI 智能全部页面与他人 Agent 对话（不可 execute） |

> 非 admin 账号还需在「用户 → 集群权限」中授权集群，否则集群列表为空。演示账号也需要管理员显式授权。

### 资源类型（节选）

clusters, deployments, pods, services, configmaps, secrets, pvcs, pvs, namespaces, nodes, events, alerts, users, roles, audit_logs, scheduler, aiops, aiops_config, backups, inspection, event_forward, operations, metrics, cost

## 🏗️ 架构设计

```
┌─────────────────────────────────────────────────────────────────┐
│                        KubePilot 架构                           │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                    前端 (React + TypeScript)             │   │
│  │  集群管理 | 工作负载 | 任务调度 | AI Agent | 监控告警   │   │
│  └─────────────────────────────────────────────────────────┘   │
│                              │                                   │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                    后端 (Go + Gin)                       │   │
│  │  JWT → Authz(RBAC+集群授权) → 模块/业务 → K8S API      │   │
│  └─────────────────────────────────────────────────────────┘   │
│                              │                                   │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                    数据与运行时                          │   │
│  │  PostgreSQL | Redis | 进程内 Modules | K8S API         │   │
│  └─────────────────────────────────────────────────────────┘   │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

## 🔧 运维建议

1. **修改默认密码** - 首次登录后立即修改 admin 密码
2. **保护 JWT 与加密密钥** - 使用独立强随机字符串；示例占位值会在启动时被拒绝，历史加密数据需要保留原加密密钥
3. **启用 HTTPS** - 配置 Ingress TLS 或反向代理
4. **定期备份** - 备份 PostgreSQL 数据；集群资源备份请安装 Velero（见 `deploy/velero/`）
5. **配置监控** - 接入 Prometheus + Grafana
6. **限制访问** - 配置网络策略限制 API 访问

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！

1. Fork 本仓库
2. 创建功能分支 (`git checkout -b feature/AmazingFeature`)
3. 提交更改 (`git commit -m 'Add some AmazingFeature'`)
4. 推送到分支 (`git push origin feature/AmazingFeature`)
5. 创建 Pull Request

## 📄 许可证

本项目采用 [Apache License 2.0](LICENSE) 许可证。

## 🙏 致谢

- [Kubernetes](https://kubernetes.io/)
- [Gin](https://github.com/gin-gonic/gin)
- [Ant Design](https://ant.design/)
- [React](https://react.dev/)
- [GORM](https://gorm.io/)

---

<div align="center">

**如果觉得不错，请给个 ⭐ Star 支持一下！**

</div>
