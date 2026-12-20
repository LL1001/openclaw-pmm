// Project-local, explicitly requested backfill. Never stage or commit.
import path from "node:path";
import {
  log, ok, info, die, gitOut, exists, writeText, pmmDir, findRoot,
  requireConfig, slugify, stringifyFrontMatter, cap,
} from "./core.js";
import { buildIndex } from "./index.js";
import { audit } from "./ops.js";

function buildBody(v) {
  return [
    `# ${v.title}`,
    "",
    "## 需求 / 目标",
    "",
    v.goal || "（自动记录：未捕获到明确目标）",
    "",
    "## 变更",
    "",
    v.changes,
    "",
    "## 验证",
    "",
    v.verify,
    "",
    "## 发现的问题 / 技术决策",
    "",
    v.issues || "（自动记录：无）",
    "",
    "## 未完成 / 下一步",
    "",
    v.next || "（自动记录，待人工补充）",
    "",
  ].join("\n");
}

export function cmdBackfill(opts) {
  const root = findRoot(opts.path);
  const cfg = requireConfig(root);
  if (gitOut(["rev-parse", "--show-toplevel"], { cwd: root }) !== root) die("补记需要独立的 Git 项目");
  const since = opts.since || "30 days ago";
  const limit = Number(opts.limit || 20);
  if (!Number.isSafeInteger(limit) || limit < 1) die("limit 必须为正整数");
  const range = opts.all ? ["HEAD"]
    : /^\d+ (minutes?|hours?|days?|weeks?) ago$/i.test(since) || /^\d{4}-\d{2}-\d{2}/.test(since)
      ? ["--since=" + since, "HEAD"]
      : [gitOut(["rev-parse", "--verify", "--end-of-options", since + "^{commit}"], { cwd: root }) + "..HEAD"];
  const out = gitOut(["log", "--reverse", "--format=%H", ...range, "--"], { cwd: root });
  const shas = out.split("\n").filter(Boolean);
  const linked = buildIndex(root).byCommit;
  const missing = [];
  for (const sha of shas) {
    if (linked[sha]) continue;
    const msg = gitOut(["show", "-s", "--format=%B", sha], { cwd: root, allowFail: true });
    if (/^PMM-Record:/m.test(msg) || /^PMM-Skip:/m.test(msg)) continue;
    const files = gitOut(["show", "--format=", "--name-only", sha], { cwd: root });
    if (files && !files.split("\n").some(f => f.startsWith(".pmm/"))) missing.push(sha);
  }
  const take = missing.slice(-limit);
  if (!take.length) {
    info("没有需要补记的提交");
    return 0;
  }
  if (opts.dryRun) {
    for (const sha of take) log(`${sha.slice(0, 7)} ${gitOut(["show", "-s", "--format=%s", sha], { cwd: root })}`);
    return 0;
  }

  const created = [];
  for (const sha of take) {
    const meta = gitOut(["show", "-s", "--format=%ad%n%s%n%b", "--date=iso", sha], { cwd: root });
    const [date, subject] = meta.split("\n");
    const stat = gitOut(["show", "--stat", "--format=", sha], { cwd: root });
    const files = gitOut(["show", "--name-only", "--format=", sha], { cwd: root }).split("\n").filter(Boolean);
    const stamp = date.slice(0, 16).replace(/[-: ]/g, "").replace(/^(\d{8})(\d{4})$/, "$1-$2");
    const slug = slugify(subject) || sha.slice(0, 7);
    const fm = {
      id: `devlog-${stamp}-backfill-${sha.slice(0, 7)}`,
      type: "devlog",
      project: cfg.slug,
      date: date.replace(" ", "T"),
      commits: [sha],
      commit_before: null,
      commit_after: sha,
      branch: gitOut(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root }) || "HEAD",
      files: files.slice(0, 20),
      confidence: "medium",
      source: "backfill",
      session: null,
      supersedes: null,
      tags: ["backfill"],
    };
    const body = buildBody({
      title: `补记：${subject}`,
      goal: "（该提交缺少直接意图记录；以下为提交信息与文件变化，不含推测）",
      changes: `- 提交：\`${sha}\`\n- 主题：${subject}\n\n\`\`\`\n${cap(stat, 2000)}\n\`\`\``,
      verify: "（历史提交未重新验证）",
      issues: "",
      next: "",
    });
    const file = path.join(pmmDir(root), "devlog", `${stamp}-backfill-${sha.slice(0, 7)}-${slug}.md`.slice(0, 120));
    if (exists(file)) continue;
    writeText(file, stringifyFrontMatter(fm, body), { overwrite: false });
    created.push(file);
  }

  buildIndex(root);
  ok(`已生成 ${created.length} 份补记草稿，未暂存或提交。请审阅后使用 pmm commit。`);
  return 0;
}

// Old installations may still run the reply hook and scheduled jobs.
export function retiredCapture(opts) {
  if (!opts.quiet) info("已停用会话采集。请在项目中主动执行 pmm commit。");
  return 0;
}

export function cmdMaintain(opts) {
  const root = findRoot(opts.path);
  requireConfig(root);
  return audit(root, opts);
}
