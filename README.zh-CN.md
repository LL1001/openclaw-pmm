# OpenClaw PMM

**给 AI 代理用的 Git 原生项目记忆。** PMM 把项目真正需要的背景、架构、环境、部署、决策、事故和开发记录，与代码一起放进 `.pmm/`，随 Git 版本化。

[English](README.md) · MIT License · v1.0.0 · Node.js ≥ 18 · Git ≥ 2.30

---

## 为什么

AI 会写代码，但记不住“为什么是这样”。聊天会丢，Wiki 会过期，换一个 AI 接手通常要把同样的事再讲一遍。

PMM 把项目记忆变成**文件 + Git** 的问题，而不是提示词的问题：

- `.pmm/` 在仓库里，和代码同一个提交。
- Git 负责历史、diff、回滚；PMM 只补意图、上下文和现状。
- 一份有上限的简报，足以让新会话直接开工。

## 功能

- **有上限的恢复简报**：`pmm context` 输出 ≤8k 字符——是什么、怎么跑、现状、模块、最近变更、决策、下一步、未验证项。
- **代码与档案同提交**：`pmm commit` 用一个提交保存代码和 `.pmm/`，并写入结构化 trailer。
- **自动记录**：OpenClaw hook 从真实会话捕获代码改动、运维操作和排障过程，不需要手动执行 `pmm`。
- **历史补记**：PMM 之前的提交可以事后关联，**不改写 Git 历史**。
- **双向追溯**：记录指向提交，提交指向记录。
- **实际校验**：把文档里的端口、容器、HTTP 健康检查与本机现状对比；远程项保持 `UNKNOWN`，不假装已验证。
- **备份恢复**：代码 + `.git` + `.pmm/` 打成一个包，带 sha256 清单，恢复后自动校验。
- **基础设施记忆**：全局服务器登记 + 项目连接表，支持跳板机与 SSH Config 复用；不保存口令/私钥。
- **审计**：密钥、重复 id、档案增长、仅工作区记录、缺少档案的提交。

## 架构

```text
┌──────────────────────────── 项目仓库 ─────────────────────────────────────┐
│  src/ ...                    .pmm/                                        │
│                              ├── project.md        身份与边界              │
│                              ├── architecture.md   模块与数据流            │
│                              ├── environment.md    主机、端口、服务        │
│                              ├── deploy.md         构建/启动/回滚          │
│                              ├── status.md         完成/待办/问题          │
│                              ├── decisions/        ADR                    │
│                              ├── incidents/        故障记录               │
│                              ├── devlog/           一次变更一条            │
│                              └── history/          归档与来源文档          │
└────────────────────────────────────────────────────────────────────────────┘
             ▲                                        ▲
             │ git commit                             │ pmm context
      ┌──────┴───────┐                       ┌────────┴────────┐
      │  pmm commit   │                       │  新的 AI 会话    │
      └──────┬───────┘                       └─────────────────┘
             │
   代码 + 档案 + trailer（PMM-Record / Intent / Verify / Describes）
```

自动记录（可选 OpenClaw 集成）：

```text
message:sent / 会话边界
  → hook 启动分离进程 `pmm capture --session <key>`（不调用 LLM）
  → 读取会话轨迹，提取命令、文件、结果
  → 写入对应项目的 devlog / incident
  → 只提交档案，用 PMM-Describes 关联代码版本
```

## 环境要求

- Node.js 18+
- Git 2.30+（`git switch`、trailer、archive）
- 可选：OpenClaw Gateway（自动记录与 Skill）

**无运行时 npm 依赖。**

## 安装

```bash
git clone https://github.com/<you>/openclaw-pmm.git
cd openclaw-pmm

# 方式 A：链接 CLI
npm link                 # 或 ./install.sh
# 方式 B：不安装直接运行
./bin/pmm --version
```

OpenClaw 集成（可选）：

```bash
cp -r skills/pmm <workspace>/skills/
cp -r hooks/pmm-capture <workspace>/hooks/
openclaw hooks enable pmm-capture
export PMM_BIN="$PWD/bin/pmm"
```

建议再加两个纯命令型自动化（不调用模型）：

| 名称 | 频率 | 命令 |
| --- | --- | --- |
| `pmm-capture-recent` | 每 10 分钟 | `pmm capture --recent --minutes 120 --quiet` |
| `pmm-maintain-daily` | 每日 04:30 | `pmm maintain --since "2 days ago" --quiet` |

## 快速开始

```bash
cd /srv/my-project
pmm init
pmm context

# 改代码后
pmm commit -a -m "feat(api): add health endpoint" \
  --intent "部署需要一个公开探针" \
  --verify "curl localhost:8080/healthz => 200"

pmm verify
pmm verify --live
pmm backup --out /backups/my-project.tgz
```

## 命令

| 命令 | 作用 |
| --- | --- |
| `pmm init [path]` | 建 `.pmm/`、装 Git hooks、登记项目 |
| `pmm context [--at <sha>] [--deep]` | 恢复简报 |
| `pmm commit -a -m "..."` | 代码 + 档案同提交 |
| `pmm status` | 分支、暂存/修改/未跟踪、漂移、体积 |
| `pmm change [--since <sha>]` | 自某提交以来的变化 |
| `pmm show <sha\|path>` | 提交摘要 + 当时档案 |
| `pmm trace <sha\|path>` | 提交 ↔ 记录追溯 |
| `pmm checkout <sha\|tag>` | 代码与档案一起切换 |
| `pmm restore <sha> <path>` | 恢复单个文件 |
| `pmm revert <sha>` | 反向提交，保留历史 |
| `pmm archive [ref]` | 导出含档案的交付包 |
| `pmm milestone <name>` | 打里程碑 tag |
| `pmm capture --session <key>` | 从会话轨迹生成记录 |
| `pmm backfill [--since <ref>]` | 为旧提交补记 |
| `pmm maintain` | 日常维护 + 审计 |
| `pmm verify [--live]` | 静态/实际校验 |
| `pmm audit` | 密钥、重复、增长、缺失档案 |
| `pmm backup` / `restore` | 整目录备份与恢复 |
| `pmm infra list\|show\|add\|verify` | 服务器与 SSH 连接记忆 |
| `pmm index` / `search` | 重建/查询本地索引 |
| `pmm doctor` | 仓库、hooks、身份、索引体检 |

## Git 集成

提交可以带结构化 trailer：

```text
feat(api): add health endpoint

PMM-Record: .pmm/devlog/2026-01-15-1200-add-health-endpoint.md
PMM-Intent: 部署需要一个公开探针
PMM-Verify: curl localhost:8080/healthz => 200
PMM-Status: done
PMM-Actor: ai
```

`pmm commit` 会自动写入。`PMM-Describes` 把“只含档案的提交”关联到代码提交（或工作区的 `worktree:<hash>`），恢复时知道档案描述的是哪个代码版本。

**原则**：PMM 不存 diff、不存文件快照——那是 Git 的事。

## 自动记录

- 由 `message:sent` 和会话边界触发。
- hook 启动分离进程后立即返回，不阻塞回复。
- **不调用 LLM**：解析本地轨迹，提取命令、退出码、改动文件、助手结论，写成 Markdown。
- 内容指纹去重；同一会话 30 分钟内合并追加。
- 没有档案的提交由 `backfill` 事后关联，不改写历史。
- 跨项目会话按每轮证据归属（`cd` 路径、写入文件）；纯聊天不写记录。

## 跨会话恢复

新会话只需要：

```bash
pmm context
```

简报按段截断，不会把整个档案塞进上下文。若 `.pmm/environment.md` 有服务器表，会自动带出连接命令、部署目录、认证方式和验证状态。

## 备份与恢复

```bash
pmm backup /srv/my-project --out /backups/my-project.tgz
pmm restore /backups/my-project.tgz --to /srv/restore
```

包里含代码、`.git`、`.pmm/`，以及生成的 `.pmm/handoff/connections.md`（主机/用户/端口/跳板/目录，不含口令/私钥）。

## 基础设施与连接

```bash
pmm infra add prod --host 192.0.2.10 --user deploy --port 2222 \
  --alias prod --jump bastion --deploy /srv/app --purpose "production"
pmm infra verify prod
```

项目在 `.pmm/environment.md` 里声明：

```md
## 服务器（连接）

| 名称 | SSH 别名/地址 | 用户 | 端口 | 跳板 | 部署目录 | 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| prod | prod | deploy | 2222 | bastion | /srv/app | verified 2026-01-15 |
```

`pmm context` 会生成 `ssh -J bastion ...` 命令、部署目录、认证方式与验证状态。已有 `~/.ssh/config` 优先复用；缺失时才写入托管块。凭证只记路径，不记值。

## 安全与隐私

- `.pmm/` 不写密钥，只写“在哪里”。
- `pmm commit` 扫描暂存 diff，命中疑似密钥即阻止。
- `pmm audit` 扫描已跟踪与未跟踪文件，支持 `.pmm/auditignore` 豁免测试夹具。
- hook 与自动化只执行本地命令；capture 不发起网络请求。
- 档案是纯文本，可以直接 `git diff` 审阅。

## 限制

- 轨迹导出会脱敏部分命令输出，自动记录以命令、退出码与结论为主。
- 一个会话同时改多个项目时按每轮证据归属；无关项目请分开会话。
- `verify --live` 只能证明本机；远程项按设计标 `UNKNOWN`。
- 自动记录需要 OpenClaw；其余功能独立可用。

## 目录结构

```text
bin/pmm                 CLI 入口
lib/                    核心、命令、hooks、模板、索引、capture、ops、infra
skills/pmm/SKILL.md     OpenClaw Skill（行为契约）
hooks/pmm-capture/      OpenClaw 内部 hook
docs/ARCHITECTURE.md    设计说明
examples/demo/.pmm/     脱敏示例档案
test/                   run / capture / ops / stability 测试
```

## 许可证

MIT。无第三方运行时依赖，全部使用 Node.js 内置模块。
