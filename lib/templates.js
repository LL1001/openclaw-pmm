// pmm/lib/templates.js — project archive templates
import { nowIso, today } from "./core.js";

function fill(tpl, v) {
  return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => (v[k] === undefined ? "" : String(v[k])));
}

export function projectMd(v) {
  return fill(
    `---
id: project-{{slug}}
type: doc
project: {{slug}}
title: {{name}}
updated: {{now}}
---

# {{name}}

{{oneLiner}}

## 身份

- 仓库：\`{{repo}}\`
- 主分支：\`{{branch}}\`
- 负责人：
- 关键链接：
- 本地路径：\`{{root}}\`

## 边界（做什么 / 不做什么）

- 做：
- 不做：

## 组件

| 组件 | 路径 | 作用 |
| --- | --- | --- |
|  |  |  |

## 导航

- 怎么跑：\`deploy.md\`
- 环境依赖：\`environment.md\`
- 当前状态：\`status.md\`
- 架构与目录：\`architecture.md\`
- 决策：\`decisions/\`
- 故障：\`incidents/\`
- 开发记录：\`devlog/\`
`,
    v,
  );
}

export function architectureMd(v) {
  return fill(
    `---
id: architecture-{{slug}}
type: doc
project: {{slug}}
title: 架构
updated: {{now}}
---

# 架构（{{name}}）

## 一句话

## 技术栈

| 层 | 选型 | 版本 | 备注 |
| --- | --- | --- | --- |
| 运行时 |  |  |  |
| 框架 |  |  |  |
| 存储 |  |  |  |

## 模块划分

| 模块 | 路径 | 职责 | 对外接口 |
| --- | --- | --- | --- |
|  |  |  |  |

## 目录地图

\`\`\`
（只列关键路径，不逐个文件罗列）
\`\`\`

## 数据流

## 外部依赖

## 已知边界与约束
`,
    v,
  );
}

export function environmentMd(v) {
  return fill(
    `---
id: environment-{{slug}}
type: doc
project: {{slug}}
title: 环境
updated: {{now}}
---

# 环境（{{name}}）

> 只记录"密钥在哪里获取"，**绝不记录密钥本身**。

## 主机

| 主机 | 地址 | 用途 | 备注 |
| --- | --- | --- | --- |
|  |  |  |  |

## 运行时与依赖

| 依赖 | 版本 | 安装位置 | 校验命令 |
| --- | --- | --- | --- |
|  |  |  |  |

## 端口与服务（按需实测核对，不写死）

| 服务 | 端口 | 容器/进程 | 健康检查 |
| --- | --- | --- | --- |
|  |  |  | \`curl -fsS localhost:PORT/health\` |

## 配置

| 配置项 | 位置 | 说明 |
| --- | --- | --- |
|  |  |  |

## 凭证

| 凭证 | 获取位置 | 使用方式 |
| --- | --- | --- |
|  |  |  |

## 有效期与易变项

- 端口、临时容器、IP：以 \`pmm verify\` 实测为准。
`,
    v,
  );
}

export function deployMd(v) {
  return fill(
    `---
id: deploy-{{slug}}
type: doc
project: {{slug}}
title: 部署与运行
updated: {{now}}
---

# 部署与运行（{{name}}）

## 前置条件

- 

## 快速启动

\`\`\`bash
# 从零到可访问的最短路径（3–8 条命令）
\`\`\`

## 启动 / 停止 / 重启

\`\`\`bash
\`\`\`

## 验证

\`\`\`bash
\`\`\`

预期结果：

## 升级

## 回滚

\`\`\`bash
# 优先 git revert；必要时 git checkout <sha> -- <path>
\`\`\`

## 常见故障

| 现象 | 原因 | 处理 |
| --- | --- | --- |
|  |  |  |
`,
    v,
  );
}

export function statusMd(v) {
  return fill(
    `---
id: status-{{slug}}
type: status
project: {{slug}}
title: 当前状态
updated: {{now}}
---

# 当前状态

## done

- （已完成，带提交号或日期）

## doing

- 

## todo

- [ ] 

## issues

- （已知问题、限制、待验证项）

## next

- （下一步建议，≤3 条）
`,
    v,
  );
}

export function readmeMd(v) {
  return fill(
    `# .pmm — {{name}} 的项目记忆

这是给 AI（和人）读的项目档案，与代码**同仓同提交**。

## 读取顺序（新会话，≤8k 字符）

1. \`pmm context\` —— 恢复简报（本项目唯一入口）
2. 需要改架构：\`pmm context --deep\`
3. 需要查历史：\`pmm show <sha>\` / \`pmm trace <sha>\`

## 写入规则

- 代码变更与档案变更**同一个提交**：\`pmm commit\`
- 记录意图与取舍，不复制 diff（Git 已有）
- \`status.md\` 重写，不追加
- 密钥只写位置，不写值
- 单条 devlog ≤150 行

## 目录

| 路径 | 内容 | 入库 |
| --- | --- | --- |
| \`project.md\` | 身份、边界、导航 | 是 |
| \`architecture.md\` | 架构、模块、目录地图 | 是 |
| \`environment.md\` | 主机、依赖、端口、凭证位置 | 是 |
| \`deploy.md\` | 部署、启停、验证、回滚 | 是 |
| \`status.md\` | 当前状态（重写式） | 是 |
| \`decisions/\` | ADR | 是 |
| \`incidents/\` | 故障记录 | 是 |
| \`devlog/\` | 每次开发一条 | 是 |
| \`history/\` | 滚动归档 | 是 |
| \`evidence/\` | 原始证据（可重建） | 否 |
| \`cache/\` | 检索索引（可重建） | 否 |
| \`state/\` | 会话标记 | 否 |

## 没有 pmm 命令时

所有文件都是纯 Markdown/YAML，直接读即可；\`git log\` 是变更时间线。
`,
    v,
  );
}

export function devlog(v) {
  return fill(
    `---
id: devlog-{{stamp}}-{{slug}}
type: devlog
project: {{project}}
date: {{now}}
commits: []
commit_before: {{before}}
commit_after: null
branch: {{branch}}
files: [{{files}}]
confidence: {{confidence}}
source: {{source}}
session: {{session}}
supersedes: null
tags: [{{tags}}]
---

# {{title}}

## 需求 / 目标

{{goal}}

## 变更

{{changes}}

## 验证

{{verify}}

## 发现的问题 / 技术决策

{{decisions}}

## 未完成 / 下一步

{{next}}
`,
    v,
  );
}

export function adr(v) {
  return fill(
    `---
id: adr-{{num}}-{{slug}}
type: adr
project: {{project}}
date: {{now}}
status: proposed
commits: []
supersedes: null
tags: [{{tags}}]
---

# ADR-{{num}}: {{title}}

## 背景

## 选项

| 选项 | 优点 | 缺点 |
| --- | --- | --- |
| A |  |  |
| B |  |  |

## 决定

## 后果

- 正面：
- 负面：
- 需要后续处理：
`,
    v,
  );
}

export function incident(v) {
  return fill(
    `---
id: incident-{{stamp}}-{{slug}}
type: incident
project: {{project}}
date: {{now}}
severity: {{severity}}
commits: []
tags: [{{tags}}]
---

# INC-{{stamp}}: {{title}}

## 现象

## 影响

## 时间线

| 时间 | 动作 | 结果 |
| --- | --- | --- |
|  |  |  |

## 根因

## 处理

## 验证

## 预防
`,
    v,
  );
}

export function gitignore() {
  return `# 派生数据，不入库
evidence/
handoff/
cache/
state/
*.local.md
.env
.env.*
!.env.example
__pycache__/
*.pyc
`;
}

export function config(v) {
  return {
    version: 1,
    slug: v.slug,
    name: v.name,
    codePaths: v.codePaths,
    budget: 8000,
    strict: false,
    createdAt: nowIso(),
  };
}

export function todayStr() {
  return today();
}
