# OpenClaw PMM

**给 AI 代理用的 Git 原生项目记忆。** PMM 把项目真正需要的背景、架构、环境、部署、决策、事故和开发记录，与代码一起放进 `.pmm/`，随 Git 版本化。

[English](README.md) · MIT License · Node.js ≥ 18 · Git ≥ 2.30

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
- **主动记录**。AI 或开发者在任务结束时审阅改动并执行 `pmm commit`。PMM 不读取会话轨迹，也不在后台提交。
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

## 环境要求

- Node.js 18+
- Git 2.30+（`git switch`、trailer、archive）
- 备份与恢复使用 GNU tar 和 gzip，备份目标文件系统需支持硬链接。
- OpenClaw 可选。CLI 本身不需要运行时 npm 依赖。

## 安装

```bash
git clone https://github.com/LL1001/openclaw-pmm.git
cd openclaw-pmm

# 方式 A：链接 CLI
npm link                 # 或 ./install.sh
# 方式 B：不安装直接运行
./bin/pmm --version
```

如使用 OpenClaw，将本仓库的 `skills/pmm/` 复制到工作区的 `skills/` 下，并确保代理能在 PATH 中找到新版 `pmm`。

### 从 v1.0.0 升级

更新 CLI 和 Skill，停用旧的 `pmm-capture` Hook、`pmm-capture-recent` 和 `pmm-maintain-daily` 任务。检查这些任务实际引用的路径，直接指向旧版脚本的任务仍会执行旧逻辑。保留项目自己的 Git hooks。

## 快速开始

```bash
cd /srv/my-project
pmm init
# 确认初始档案内容后提交
git add .pmm
pmm commit -m "docs: initialize project memory"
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
| `pmm backfill [--since <ref>]` | 在当前项目生成待审阅的补记草稿，不暂存、不提交 |
| `pmm maintain` | 只审计当前项目 |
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

`pmm init` 只准备档案和 Git hooks。开发者或代理负责检查 `git status`、更新项目档案并执行 `pmm commit`。仅在确认全部文件都属于本次任务时使用 `-a`。无代码改动的排障也可单独提交 incident。

在多个项目中工作时，进入各自仓库分别执行命令。遇到嵌套 Git 仓库时，PMM 会停止向上查找。已设置的 `PMM_ROOT` 必须与当前项目一致。旧版 `capture` 和 `curate` 命令仅作兼容，直接返回。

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

把压缩包与旁边的 `.manifest.json` 清单一起保存。输出路径须在项目外，且不能覆盖已有备份。建议在写入任务结束后再备份。项目目录外的数据卷和数据库要另行备份。

仅恢复可信来源的备份。恢复时先检查大小和 SHA-256，再在临时目录核对项目名、Git HEAD、对象和 PMM 档案。全部通过后移入空目标目录。缺清单的旧包无法直接恢复。只恢复一个文件时使用 `pmm restore <sha> <path>`。

备份含工作区文件、Git 历史和项目档案。服务器表存在时还会生成连接快照。即使 Git 忽略了某个文件，它也可能进入压缩包。请妥善保管备份。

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
- 档案是纯文本，可以直接 `git diff` 审阅。

## 限制

- `verify --live` 只能证明本机；远程项按设计标 `UNKNOWN`。

## 目录结构

```text
bin/pmm                 CLI 入口
lib/                    核心、命令、hooks、模板、索引、maintenance、ops、infra
skills/pmm/SKILL.md     OpenClaw Skill（行为契约）
docs/ARCHITECTURE.md    设计说明
examples/demo/.pmm/     脱敏示例档案
test/                   run / workflow / ops / restore 测试
```

## 许可证

MIT。无第三方运行时依赖，全部使用 Node.js 内置模块。
