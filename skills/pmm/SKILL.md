---
name: pmm
description: "Project Memory Manager: Git-native project archive. Read .pmm/ brief before continuing any project work; record intent/decisions/verification with code in the same commit."
metadata:
  { "openclaw": { "emoji": "🗂️", "requires": { "bins": ["git", "node"] } } }
---

# PMM — Project Memory Manager

`.pmm/` 是项目的长期记忆，与代码**同仓同提交**。通过 PATH 中的 `pmm` 运行。

## 何时必须用

1. 用户说“继续 / 接着做 / 部署 / 这个项目 / 上次那个”，或 cwd 命中已注册项目。
2. 需要改架构、环境、部署方式，或做技术取舍。
3. 会话即将结束且本次有代码变更。

## 会话开始（只做这一件事）

```bash
pmm status      # 3 行健康摘要
pmm context     # ≤8k 恢复简报：是什么/怎么跑/现状/最近记录/决策/下一步
```

**先读后问**。不要向用户索取 `pmm context` 里已有的信息（仓库、端口、启动命令）。
只有简报里明确写“未知/待补充/低置信”的项，才向用户确认。

## 开发中（同步写，不攒到最后）

| 发生的事 | 动作 |
|---|---|
| 改了架构/模块/目录 | 更新 `.pmm/architecture.md` |
| 改了依赖/端口/主机/凭证位置 | 更新 `.pmm/environment.md`（只写位置，不写值） |
| 改了部署/启动/验证 | 更新 `.pmm/deploy.md`，并跑一次验证命令 |
| 做了取舍（A vs B） | `pmm log --draft` 后改成 ADR，或直接写 `.pmm/decisions/ADR-XXXX-*.md` |
| 踩坑/故障 | 写 `.pmm/incidents/INC-YYYYMMDD-*.md` |
| 阶段完成/方向变化 | 重写 `.pmm/status.md` 对应小节（不要追加历史） |

## 任务结束（有代码变更时）

```bash
pmm commit -a -m "feat(scope): 一句话" \
  --intent "为什么做" \
  --verify "关键命令 => 结果"
```

`pmm commit` 会：暂存 → 密钥扫描 → 缺档案时生成 devlog 草稿 → 写 trailer → 提交。
**不要**用裸 `git commit` 提交代码变更；hook 会警告，严格模式下会阻断。

## 硬规则

1. 不写密钥、token、密码、私钥；只写获取位置。误报在该行加 `pmm:allow-secret`。
2. 不复制 diff / 文件内容 / 提交列表——Git 已有。只写意图、取舍、验证、现状。
3. 不写无证据的部署步骤；没验证就标 `confidence: low` 并写进 `issues`。
4. `status.md` 重写，不追加；单条 devlog ≤150 行。
5. 提交前确认 `git status`，不要误提交无关文件。
6. 不擅自 `git push`。

## 项目隔离与主动交接

PMM 不采集会话或自动提交。对每个项目分别进入仓库，确认 `pmm status` 的根目录和 Git 暂存内容。仅在所有改动都属于本次任务时才使用 `-a`，否则只暂存本次改动。不要混入用户原有的暂存内容。

有价值的部署、排障和技术决策即使没有改动源码，也要在对应项目更新档案并按任务授权主动提交。只读检查和普通聊天不提交。交接前执行 `pmm verify`。若提交失败或未获授权，告知哪些改动尚未提交。

`pmm backfill` 只生成草稿。备份时将压缩包与同名 `.manifest.json` 一起保留，恢复时使用空目录。

## 恢复历史版本（交给 Git，不要自创）

```bash
pmm show <sha>            # 看该版本的代码摘要 + 当时档案
pmm checkout <sha|tag>    # 代码与档案一起切过去（要求工作区干净）
pmm restore <sha> <path>  # 只恢复一个文件
pmm revert <sha>          # 反向提交，保留历史
pmm archive <sha>         # 导出含 .pmm/ 的交付包
```

## 简要命令表

| 命令 | 用途 |
|---|---|
| `pmm context [--at sha] [--deep]` | 恢复简报（唯一入口） |
| `pmm change [--since sha]` | 本次会话改了什么 |
| `pmm commit -a -m ...` | 代码+档案同提交 |
| `pmm show / trace` | 版本 ↔ 记录 |
| `pmm verify` | 漂移、密钥、完整性 |
| `pmm doctor` | 仓库/hook/索引体检 |
| `pmm search <kw>` | 检索档案 |

## 失败处理

- `pmm` 不存在：按 README 安装并把 `pmm` 加入 `PATH`。
- 不是 Git 仓库：`pmm init --no-git` 降级可用（无恢复/追溯），并在 `project.md` 标注。
- hook 阻断提交：按提示删除密钥或改用 `pmm commit`；不要 `--no-verify` 绕过。
