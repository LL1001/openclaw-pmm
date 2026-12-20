// pmm/lib/commands.js — command implementations
import fs from "node:fs";
import path from "node:path";
import {
  c, log, ok, warn, bad, info, die, git, gitOut, run, exists, isDir,
  ensureDir, readText, writeText, readJSON, writeJSON, rel, walk, cap, h1, section,
  parseFrontMatter, stringifyFrontMatter, nowIso, stampForFile, today, slugify,
  loadConfig, requireConfig, checkMemoryPaths, findRoot, pmmDir, homeDir, registryPath, readRegistry,
  saveRegistry, bytes, VERSION,
} from "./core.js";
import * as T from "./templates.js";
import { installHooks, uninstallHooks, printHookStatus, hookStatus, hooksDir } from "./hooks.js";
import { buildIndex, loadIndex, ensureIndex, searchIndex, archiveSize } from "./index.js";
import { renderServersForContext } from "./infra.js";

const SKELETON = [
  ["README.md", T.readmeMd],
  ["project.md", T.projectMd],
  ["architecture.md", T.architectureMd],
  ["environment.md", T.environmentMd],
  ["deploy.md", T.deployMd],
  ["status.md", T.statusMd],
  [".gitignore", () => T.gitignore()],
];

const DEFAULT_EXCLUDE = [".pmm/**", "*.md", "docs/**", ".gitignore", "LICENSE", "*.txt"];

/* ================= helpers ================= */

export function repoInfo(root) {
  const inside = run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: root });
  if (inside.status !== 0) return { git: false };
  const branch = gitOut(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: root, allowFail: true }) || "HEAD";
  const head = gitOut(["rev-parse", "--short", "HEAD"], { cwd: root, allowFail: true }) || null;
  const remote = gitOut(["remote", "get-url", "origin"], { cwd: root, allowFail: true }) || null;
  const lines = gitOut(["status", "--porcelain"], { cwd: root, allowFail: true })
    .split("\n")
    .filter(Boolean);
  let staged = 0;
  let modified = 0;
  let untracked = 0;
  for (const line of lines) {
    const x = line[0];
    const y = line[1];
    if (x === "?" && y === "?") {
      untracked++;
      continue;
    }
    if (x !== " " && x !== "?") staged++;
    if (y !== " " && y !== "?") modified++;
  }
  return { git: true, branch, head, remote, dirty: lines.length, staged, modified, untracked };
}

function staged(root) {
  const out = gitOut(["diff", "--cached", "--name-only", "--diff-filter=ACMRDT"], { cwd: root, allowFail: true });
  return out ? out.split("\n") : [];
}

function globToRe(pat) {
  let s = pat.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  s = s.replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*");
  return new RegExp(`^${s}$`);
}

function isCodeFile(cfg, f) {
  if (f.startsWith(".pmm/")) return false;
  const excl = cfg.codeExclude || DEFAULT_EXCLUDE;
  if (excl.some((p) => globToRe(p).test(f))) return false;
  const paths = cfg.codePaths?.length ? cfg.codePaths : ["."];
  if (paths.includes(".")) return true;
  return paths.some((p) => {
    const base = String(p).replace(/\/+$/, "");
    return f === base || f.startsWith(base + "/");
  });
}

function configTemplate(root, name, slug) {
  const codePaths = ["."];
  const v = {
    slug,
    name,
    codePaths,
    codeExclude: DEFAULT_EXCLUDE,
    budget: 8000,
    strict: false,
    createdAt: nowIso(),
  };
  return v;
}

function projectVars(root, cfg, extra = {}) {
  const r = repoInfo(root);
  return {
    slug: cfg.slug,
    name: cfg.name,
    repo: r.remote || root,
    branch: r.branch || "main",
    root,
    now: nowIso(),
    stamp: stampForFile(),
    project: cfg.slug,
    oneLiner: "<!-- 一句话：这个项目是什么、给谁用、解决什么问题 -->",
    title: "未命名变更",
    goal: "（待补充：本次需求/目标）",
    changes: "（待补充：文件级变更与原因）",
    verify: "（待补充：验证命令与结果）",
    decisions: "（无 / 待补充）",
    next: "（无 / 待补充）",
    files: "",
    before: r.head || "none",
    confidence: "low",
    source: "manual",
    session: "",
    tags: "",
    num: "0001",
    severity: "medium",
    ...extra,
  };
}

function parseTrailers(message) {
  const out = {};
  const lines = String(message).split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(/^(PMM-[A-Za-z]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1];
    if (out[key] === undefined) out[key] = m[2].trim();
    else if (Array.isArray(out[key])) out[key].push(m[2].trim());
    else out[key] = [out[key], m[2].trim()];
  }
  return out;
}

function commitMessage(root, sha) {
  return gitOut(["show", "-s", "--format=%B", sha], { cwd: root });
}

function shortSha(root, sha) {
  return gitOut(["rev-parse", "--short", sha], { cwd: root, allowFail: true }) || sha.slice(0, 7);
}

function gitShowFile(root, sha, p) {
  const res = git(["show", `${sha}:${p}`], { cwd: root, allowFail: true });
  return res.status === 0 ? res.stdout : null;
}

function listArchiveAt(root, sha) {
  const res = git(["ls-tree", "-r", "--name-only", sha, "--", ".pmm"], { cwd: root, allowFail: true });
  return res.status === 0 ? res.stdout.split("\n").filter(Boolean) : [];
}

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bghp_[A-Za-z0-9]{20,}/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /:\/\/[^/\s:]+:[^/\s@]+@/,
];

const GENERIC_SECRET =
  /(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*['"]?([A-Za-z0-9_\-!@#$%^&*]{12,})/i;

function looksLikeRealSecret(value) {
  // Skip env-var names and identifiers such as `LLM_API_KEY` / `service_token`.
  if (/^[A-Z][A-Z0-9_]+$/.test(value)) return false;
  if (/^[a-z0-9_]+$/i.test(value) && /token|key|secret|password/i.test(value)) return false;
  const counts = {};
  for (const ch of value) counts[ch] = (counts[ch] || 0) + 1;
  let entropy = 0;
  for (const n of Object.values(counts)) {
    const p = n / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy >= 3.0;
}

export function scanSecrets(text, { lineFilter = true } = {}) {
  const hits = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (lineFilter && !line.startsWith("+")) continue;
    const body = lineFilter ? line.slice(1) : line;
    if (body.includes("pmm:allow-secret")) continue;
    for (const re of SECRET_PATTERNS) {
      if (re.test(body)) {
        hits.push({ line: i + 1, text: body.trim().slice(0, 120) });
        break;
      }
    }
    const g = body.match(GENERIC_SECRET);
    if (g && looksLikeRealSecret(g[1])) {
      hits.push({ line: i + 1, text: body.trim().slice(0, 120) });
    }
  }
  return hits;
}

function lastRecordState(root) {
  return readJSON(path.join(pmmDir(root), "state", "last-record.json"), null);
}

function sessionState(root) {
  return readJSON(path.join(pmmDir(root), "state", "session.json"), null);
}

function saveLastRecord(root, sha, record = null) {
  const p = path.join(pmmDir(root), "state", "last-record.json");
  writeJSON(p, { sha, record, at: nowIso() });
}

function defaultSession() {
  return process.env.PMM_SESSION || (sessionState(process.cwd())?.session ?? "");
}

/* ================= init ================= */

function registryKey(reg, slug, root) {
  // Two independent clones can have the same package name or slug.
  const projects = reg.projects || {};
  const match = Object.keys(projects).find(k => projects[k]?.path === root);
  if (match) return match;
  let key = slug;
  for (let n = 2; key in projects; n++) key = slug + "-" + n;
  return key;
}

function projectFile(root, input) {
  const file = path.resolve(root, input);
  if (!exists(file)) die(`档案文件不存在：${input}`);
  if (!rel(root, file).startsWith(".pmm/") || fs.realpathSync(file) !== file || !fs.statSync(file).isFile()) {
    die("档案必须是本项目 .pmm/ 内的普通文件");
  }
  return file;
}

export function cmdInit(opts) {
  let root = path.resolve(opts.path || opts._[0] || process.cwd());
  const force = Boolean(opts.force);
  ensureDir(root);
  root = fs.realpathSync(root);
  checkMemoryPaths(root);

  let gitOk = !opts.noGit && exists(path.join(root, ".git"));
  if (!gitOk && !opts.noGit) {
    const r = run("git", ["init", "-q"], { cwd: root });
    if (r.status !== 0) die(`git init 失败：${r.stderr.trim()}`);
    gitOk = true;
  }

  const base = pmmDir(root);
  for (const d of ["decisions", "incidents", "devlog", "history", "evidence", "cache", "state", "hooks"]) {
    ensureDir(path.join(base, d));
  }

  const pkg = readJSON(path.join(root, "package.json"), null);
  const baseName = pkg?.name || path.basename(root);
  const slug = opts.slug || slugify(baseName);
  const cfgPath = path.join(base, "config.json");
  let cfg = readJSON(cfgPath, null);
  const isNew = !cfg;

  if (!cfg) {
    cfg = configTemplate(root, pkg?.name || path.basename(root), slug);
    writeJSON(cfgPath, cfg);
  } else if (force) {
    cfg = { ...cfg, ...configTemplate(root, cfg.name, cfg.slug) };
    writeJSON(cfgPath, cfg);
  }

  const vars = projectVars(root, cfg);
  for (const [name, fn] of SKELETON) {
    const p = path.join(base, name);
    if (exists(p) && !force) continue;
    writeText(p, fn(vars));
  }

  if (gitOk) {
    if (!gitOut(["config", "user.email"], { cwd: root, allowFail: true })) {
      git(["config", "user.email", process.env.PMM_GIT_EMAIL || "openclaw-agent@local"], { cwd: root });
      warn("已设置仓库级 git user.email=openclaw-agent@local（可用 PMM_GIT_EMAIL 覆盖）");
    }
    if (!gitOut(["config", "user.name"], { cwd: root, allowFail: true })) {
      git(["config", "user.name", process.env.PMM_GIT_NAME || "OpenClaw Agent"], { cwd: root });
      warn("已设置仓库级 git user.name=OpenClaw Agent");
    }
  }

  const cli = path.resolve(process.argv[1] || "");
  if (gitOk) {
    const installed = installHooks(root, cli);
    info(`已安装 Git hooks：${installed.join(", ")}`);
  }

  // registry
  const reg = readRegistry();
  const r = repoInfo(root);
  reg.projects ||= {};
  const key = registryKey(reg, cfg.slug, root);
  reg.projects[key] = {
    slug: cfg.slug,
    name: cfg.name,
    path: root,
    remote: r.remote || null,
    branch: r.branch || null,
    lastRecord: reg.projects[key]?.lastRecord || null,
    lastSeen: nowIso(),
  };
  saveRegistry(reg);

  // Initialization only prepares files. Only an explicit commit publishes them.
  buildIndex(root);

  log("");
  ok(`${cfg.name} 的 .pmm/ 已就绪（${root}）`);
  log(`  下一步：`);
  log(`    1. 编辑 ${c.cyan(".pmm/project.md")}（一句话、边界、仓库）`);
  log(`    2. 补 ${c.cyan(".pmm/deploy.md")} 的“快速启动”`);
  if (gitOk) info("初始化未提交。审阅后执行 git add .pmm 并用 pmm commit 保存。");
  log(`    3. 日常改动后：${c.cyan("pmm commit -m 'feat: ...'")}`);
  log(`    4. 新会话接手：${c.cyan("pmm context")}`);
  if (isNew) info("档案与代码同仓同提交；pmm context 是唯一入口。");
  return 0;
}

/* ================= commit ================= */

export function cmdCommit(opts) {
  const root = findRoot();
  if (opts.path && findRoot(opts.path) !== root) die("请进入目标项目后提交");
  const cfg = requireConfig(root);
  const info0 = repoInfo(root);
  if (!info0.git || gitOut(["rev-parse", "--show-toplevel"], { cwd: root }) !== root) {
    die("提交必须在独立 Git 项目中进行");
  }
  let record = opts.record ? projectFile(root, opts.record) : null;

  // Fresh clones have no identity; set a repo-local fallback instead of failing.
  if (!gitOut(["config", "user.email"], { cwd: root, allowFail: true })) {
    git(["config", "user.email", process.env.PMM_GIT_EMAIL || "openclaw-agent@local"], { cwd: root });
    git(["config", "user.name", process.env.PMM_GIT_NAME || "OpenClaw Agent"], { cwd: root });
    warn("仓库未配置 Git 身份，已设置仓库级 openclaw-agent@local（可用 PMM_GIT_EMAIL 覆盖）");
  }
  const hs = hookStatus(root);
  if (hs.git && Object.values(hs.hooks || {}).some((v) => !v)) {
    installHooks(root, process.argv[1]);
    info("已补装 PMM Git hooks（此前缺失）");
  }

  if (opts.all) git(["add", "-A"], { cwd: root });

  let files = staged(root);
  if (!record && !files.length && !opts.allowEmpty) die("没有暂存内容。用 `pmm commit -a` 或先 git add");

  if (record) {
    const rp = rel(root, record);
    if (!files.includes(rp)) {
      git(["add", rp], { cwd: root });
      files = staged(root);
    }
  }

  let codeFiles = files.filter((f) => isCodeFile(cfg, f));
  let archFiles = files.filter((f) => f.startsWith(".pmm/"));

  // Secret scan FIRST, so a blocked commit never leaves generated artifacts behind.
  if (!opts.noSecretScan) {
    const diff = gitOut(["diff", "--cached", "-U0", "--no-color"], { cwd: root, allowFail: true });
    const hits = scanSecrets(diff);
    if (hits.length) {
      bad(`检测到疑似密钥（${hits.length} 处），提交已阻止：`);
      for (const h of hits.slice(0, 8)) log(`  L${h.line}: ${h.text}`);
      log(`  确认误报可在该行加 ${c.cyan("pmm:allow-secret")}`);
      return 1;
    }
  }

  let skipped = Boolean(opts.skip);
  let autoDraft = null;
  if (codeFiles.length && !archFiles.length && !skipped) {
    if (opts.noAutoRecord) {
      warn("本次提交含代码变更但没有档案变更（--no-auto-record）");
    } else {
      autoDraft = makeDraft(root, cfg, {
        title: opts.subject || opts.message?.split("\n")[0] || "未命名变更",
        goal: opts.intent || "（待补充：本次需求/目标）",
        verify: (opts.verify || []).filter(Boolean).join("；") || "（待补充：验证命令与结果）",
        confidence: opts.intent ? "medium" : "low",
        source: "commit",
        session: opts.session || defaultSession(),
        files: codeFiles,
      });
      const draftText = readText(autoDraft, "");
      const draftHits = scanSecrets(draftText, { lineFilter: false });
      if (draftHits.length) {
        bad(`草稿包含疑似密钥（L${draftHits[0].line}），已删除并阻止提交`);
        try { fs.unlinkSync(autoDraft); } catch { /* ignore */ }
        return 1;
      }
      git(["add", rel(root, autoDraft)], { cwd: root });
      record = autoDraft;
      files = staged(root);
      codeFiles = files.filter((f) => isCodeFile(cfg, f));
      archFiles = files.filter((f) => f.startsWith(".pmm/"));
      info(`已生成 devlog 草稿：${c.cyan(rel(root, autoDraft))}`);
    }
  }

  const subject = buildSubject(opts, record, root);
  const body = opts.body || "";
  const trailers = [];
  if (record) trailers.push(`PMM-Record: ${rel(root, record)}`);
  if (opts.intent) trailers.push(`PMM-Intent: ${oneLine(opts.intent)}`);
  const verifies = [].concat(opts.verify || []);
  for (const v of verifies.filter(Boolean)) trailers.push(`PMM-Verify: ${oneLine(v)}`);
  trailers.push(`PMM-Status: ${opts.status || (record ? "done" : "done")}`);
  const session = opts.session || defaultSession();
  if (session) trailers.push(`PMM-Session: ${session}`);
  trailers.push(`PMM-Actor: ${opts.actor || process.env.PMM_ACTOR || "ai"}`);
  if (skipped) trailers.push(`PMM-Skip: ${oneLine(opts.skip === true ? "no archive update" : opts.skip)}`);

  const message = [subject, "", body.trim(), body.trim() ? "" : "", trailers.join("\n"), ""].join("\n");

  if (opts.dryRun) {
    log(c.dim("--- 提交信息预览 ---"));
    log(message);
    log(c.dim(`--- 文件（${files.length}）---`));
    for (const f of files) log(`  ${f}`);
    return 0;
  }

  const res = run("git", ["commit", "-q", "-F", "-"], { cwd: root, input: message });
  if (res.status !== 0) {
    bad(`提交失败：${(res.stderr || res.stdout).trim()}`);
    if (autoDraft) {
      try {
        git(["reset", "-q", "HEAD", rel(root, autoDraft)], { cwd: root, allowFail: true });
        fs.unlinkSync(autoDraft);
      } catch { /* ignore */ }
    }
    return 1;
  }

  const sha = gitOut(["rev-parse", "HEAD"], { cwd: root });
  saveLastRecord(root, sha, record ? rel(root, record) : null);

  const reg = readRegistry();
  const key = registryKey(reg, cfg.slug, root);
  if (reg.projects?.[key]?.path === root) {
    reg.projects[key].lastRecord = record ? rel(root, record) : reg.projects[key].lastRecord;
    reg.projects[key].lastSeen = nowIso();
    saveRegistry(reg);
  }
  buildIndex(root);

  ok(`提交 ${shortSha(root, sha)}  ${subject}`);
  if (record) log(`  档案：${c.cyan(rel(root, record))}`);
  log(`  代码文件 ${codeFiles.length} · 档案文件 ${archFiles.length}`);
  return 0;
}

function oneLine(s) {
  return String(s).replace(/\s*\n\s*/g, " ").slice(0, 300);
}

function buildSubject(opts, record, root) {
  if (opts.message) return opts.message.split("\n")[0].trim();
  if (record) {
    const text = readText(record, "");
    const t = h1(text) || path.basename(record, ".md");
    return `docs(pmm): ${t}`.slice(0, 100);
  }
  return `chore: update project files`;
}

export function makeDraft(root, cfg, o = {}) {
  const stamp = stampForFile();
  const name = `${stamp}-${slugify(o.title || "change")}.md`;
  let p = path.join(pmmDir(root), "devlog", name);
  let suffix = "";
  for (let n = 2; exists(p); n++) {
    suffix = "-" + n;
    p = path.join(pmmDir(root), "devlog", name.slice(0, -3) + suffix + ".md");
  }
  const r = repoInfo(root);
  const stat = run("git", ["diff", "--cached", "--stat"], { cwd: root }).stdout.trim();
  const files = o.files || [];
  const fileList = files.length
    ? files.map((f) => `- \`${f}\``).join("\n")
    : "- （无文件变更）";

  const content = T.devlog(
    projectVars(root, cfg, {
      title: o.title || "未命名变更",
      goal: o.goal || "（待补充：本次需求/目标）",
      changes: `${fileList}\n\n\`\`\`\n${stat || "（无 diff 统计）"}\n\`\`\`\n\n（待补充：为什么这样改）`,
      verify: o.verify || "（待补充：验证命令与结果）",
      decisions: "（无 / 待补充）",
      next: "（无 / 待补充）",
      files: files.join(", "),
      confidence: o.confidence || "low",
      source: o.source || "manual",
      session: o.session || "",
      tags: o.tags || "",
      before: r.head || "none",
      slug: slugify(o.title || "change") + suffix,
    }),
  );
  writeText(p, content, { overwrite: false });
  return p;
}

/* ================= context ================= */

export function cmdContext(opts) {
  const root = findRoot();
  const cfg = requireConfig(root);
  const at = opts.at || null;

  if (at && run("git", ["cat-file", "-e", `${at}^{commit}`], { cwd: root }).status !== 0) {
    die(`找不到提交：${at}`);
  }

  const readP = (p) => (at ? gitShowFile(root, at, p) : readText(path.join(root, p), null));
  const project = readP(".pmm/project.md") || "";
  const status = readP(".pmm/status.md") || "";
  const deploy = readP(".pmm/deploy.md") || "";
  const architecture = readP(".pmm/architecture.md") || "";
  const env = readP(".pmm/environment.md") || "";
  const serversBlock = renderServersForContext(env);

  const pTitle = h1(project) || cfg.name;
  const pOne = firstPara(project);

  const startBlock = fenced(section(deploy, "快速启动", "启动")) || fenced(deploy);
  const hasRollback = Boolean(section(deploy, "回滚"));
  const statusBody = bodyOf(status);
  const nextBody = section(status, "next", "下一步");
  const issueLines = section(status, "issues", "已知问题")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && /未验证|未复核|medium|unknown|未知|置信/i.test(l))
    .slice(0, 5);

  const devlogs = listFiles(root, at, ".pmm/devlog").slice(-3).reverse();
  const devlogTexts = devlogs.map((p) => {
    const text = at ? gitShowFile(root, at, p) : readText(path.join(root, p), "");
    return { p, title: h1(text || "") || path.basename(p, ".md"), summary: firstPara(text || ""), text: text || "" };
  });

  const adrs = listFiles(root, at, ".pmm/decisions").slice(-6);
  const adrTitles = adrs.map((p) => {
    const text = at ? gitShowFile(root, at, p) : readText(path.join(root, p), "");
    return `- ${h1(text || "") || path.basename(p, ".md")} \`${p}\``;
  });

  const lowConf = at ? [] : findLowConfidence(root);
  const lastVerify = readJSON(path.join(pmmDir(root), "state", "verify.json"), null);
  const head = at ? at : repoInfo(root).head || "working tree";

  const sections = [
    { t: "项目", b: `**${pTitle}**\n\n${pOne || "（project.md 尚未填写一句话说明）"}`, n: 260 },
    {
      t: "怎么跑起来",
      b:
        (startBlock || "（deploy.md 的“快速启动”为空）") +
        (hasRollback ? "\n\n回滚：见 `.pmm/deploy.md` 的「回滚」小节（切回上一镜像 tag；数据用 backup/restore）。" : ""),
      n: Math.max(500, Math.round((cfg.budget || 8000) * 0.16)),
    },
    ...(serversBlock ? [{ t: "服务器与连接", b: serversBlock, n: 700 }] : []),
    { t: "当前状态", b: statusBody || "（status.md 为空）", n: Math.round((cfg.budget || 8000) * 0.19) },
    {
      t: "结构与关键路径",
      b: section(architecture, "模块划分", "模块", "目录地图") || "（architecture.md 未给出模块划分）",
      n: Math.round((cfg.budget || 8000) * 0.14),
    },
    {
      t: "最近开发记录",
      b: devlogTexts.length
        ? devlogTexts.map((d) => `**${d.title}** \`${d.p}\`\n${d.summary || ""}`).join("\n\n")
        : "（暂无 devlog）",
      n: Math.round((cfg.budget || 8000) * 0.22),
    },
    { t: "关键决策", b: adrTitles.length ? adrTitles.join("\n") : "（暂无 ADR）", n: Math.round((cfg.budget || 8000) * 0.12) },
    { t: "下一步", b: nextBody || "（status.md 未给出 next）", n: Math.round((cfg.budget || 8000) * 0.06) },
    {
      t: "未验证 / 低置信",
      b: [
        lowConf.length
          ? lowConf.slice(0, 5).map((x) => `- \`${x.path}\`：${x.title}`).join("\n")
          : issueLines.length
            ? ""
            : "- 无",
        ...issueLines.map((l) => `- ${l.replace(/^-\s*/, "")}`),
        lastVerify ? `- 上次 verify：${lastVerify.at}（${lastVerify.status}）` : "- 尚未运行 pmm verify",
      ]
        .filter(Boolean)
        .join("\n"),
      n: 500,
    },
  ];

  if (opts.deep) {
    sections.splice(5, 0, { t: "架构", b: cap(bodyOf(architecture), 2500), n: 2500 });
    sections.splice(6, 0, { t: "环境", b: cap(bodyOf(env), 1500), n: 1500 });
  }

  if (opts.json) {
    console.log(JSON.stringify({ project: cfg.slug, at: head, sections }, null, 2));
    return 0;
  }

  let budget = Number(opts.budget || cfg.budget || 8000);
  let used = 0;
  const out = [`# PMM Brief — ${cfg.name} @ ${head}`, ""];
  for (const s of sections) {
    const body = cap(s.b, s.n);
    if (used + body.length > budget) continue;
    out.push(`## ${s.t}`, "", body, "");
    used += body.length;
  }
  if (at) out.push(c.dim(`（只读快照：git show ${at}:.pmm/...）`));
  log(out.join("\n").trim());
  return 0;
}

function bodyOf(md) {
  const { body } = parseFrontMatter(md || "");
  return body.replace(/^\s*#\s+.+\n/, "").trim();
}

function firstPara(md) {
  const { body } = parseFrontMatter(md || "");
  const blocks = body.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
  for (const b of blocks) {
    if (b.startsWith("#")) continue;
    if (b.startsWith("<!--")) continue;
    if (b.startsWith("|")) continue;
    return b.replace(/^>\s*/gm, "").trim();
  }
  return "";
}

function fenced(md) {
  if (!md) return "";
  const m = md.match(/```[a-zA-Z]*\n([\s\S]*?)```/);
  if (!m) return "";
  return "```bash\n" + m[1].trim() + "\n```";
}

function listFiles(root, at, dir) {
  if (at) {
    const r = git(["ls-tree", "-r", "--name-only", at, "--", dir], { cwd: root, allowFail: true });
    return r.status === 0 ? r.stdout.split("\n").filter((x) => x.endsWith(".md")).sort() : [];
  }
  const d = path.join(root, dir);
  if (!exists(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith(".md")).sort().map((f) => `${dir}/${f}`);
}

function findLowConfidence(root) {
  const out = [];
  for (const p of walk(path.join(pmmDir(root), "devlog"))) {
    const { data } = parseFrontMatter(readText(p, ""));
    if (data.confidence === "low") out.push({ path: rel(root, p), title: data.title || path.basename(p) });
  }
  return out;
}

/* ================= status ================= */

export function cmdStatus(opts) {
  const root = findRoot();
  const cfg = loadConfig(root);
  if (!cfg) die("未找到 .pmm/。先运行 pmm init");
  const r = repoInfo(root);
  const last = lastRecordState(root);
  const drift = docsDrift(root, cfg, last?.sha);
  const st = hookStatus(root);
  const missingHooks = Object.values(st.hooks || {}).filter((x) => !x).length;

  if (opts.json) {
    console.log(JSON.stringify({ root, ...r, lastRecord: last, drift, missingHooks, size: archiveSize(root) }, null, 2));
    return 0;
  }
  log(`${c.bold(cfg.name)}  ${c.dim(root)}`);
  log(
    `分支 ${c.cyan(r.branch || "-")} · HEAD ${r.head || "-"} · 未提交 ${r.dirty} 个文件` +
      (r.dirty ? c.dim(`（暂存 ${r.staged} / 修改 ${r.modified} / 未跟踪 ${r.untracked}）`) : ""),
  );
  log(`最后记录 ${last ? `${last.sha.slice(0, 7)} (${last.at})` : "无"}`);
  log(`文档漂移 ${drift.count ? c.yellow(drift.count + " 个提交缺档案") : c.green("无")} · 档案 ${bytes(archiveSize(root))}`);
  if (missingHooks) warn(`有 ${missingHooks} 个 Git hook 未安装：pmm hooks install`);
  return 0;
}

/* ================= change ================= */

export function cmdChange(opts) {
  const root = findRoot();
  const cfg = requireConfig(root);
  const last = lastRecordState(root);
  const sess = sessionState(root);
  const since = opts.since || sess?.startSha || last?.sha || null;
  const r = repoInfo(root);

  const dirty = gitOut(["status", "--porcelain"], { cwd: root, allowFail: true }).split("\n").filter(Boolean);
  let commits = [];
  if (since) {
    const out = gitOut(["rev-list", "--reverse", `${since}..HEAD`], { cwd: root, allowFail: true });
    commits = out ? out.split("\n") : [];
  } else {
    const out = gitOut(["rev-list", "--reverse", "-10", "HEAD"], { cwd: root, allowFail: true });
    commits = out ? out.split("\n") : [];
  }

  const rows = commits.map((sha) => {
    const subject = gitOut(["show", "-s", "--format=%s", sha], { cwd: root, allowFail: true });
    const msg = commitMessage(root, sha);
    const tr = parseTrailers(msg);
    const files = gitOut(["show", "--name-only", "--format=", sha], { cwd: root, allowFail: true })
      .split("\n")
      .filter(Boolean);
    const code = files.filter((f) => isCodeFile(cfg, f));
    const archiveOnly = files.length > 0 && code.length === 0 && files.some((f) => f.startsWith(".pmm/"));
    return {
      sha,
      short: shortSha(root, sha),
      subject,
      record: tr["PMM-Record"] || null,
      archiveOnly,
    };
  });
  const missing = rows.filter((x) => !x.record && !x.archiveOnly);

  if (opts.json) {
    console.log(JSON.stringify({ since, head: r.head, commits: rows, dirty }, null, 2));
    return 0;
  }

  log(`${c.bold("自")} ${since ? since.slice(0, 7) : "（无基线）"} ${c.bold("以来的提交")}：${rows.length}`);
  if (!rows.length) info("没有新提交（工作区改动见下）");
  for (const x of rows) {
    const missingArchive = !x.record && !x.archiveOnly;
    log(`  ${c.cyan(x.short)} ${x.subject}${missingArchive ? c.yellow("  [缺档案]") : ""}`);
  }
  if (missing.length && cfg.strict) warn(`${missing.length} 个提交没有 PMM-Record`);
  if (dirty.length) {
    log("");
    log(`${c.bold("未提交")}（${dirty.length}）：`);
    for (const d of dirty.slice(0, 30)) log(`  ${d}`);
  }
  return 0;
}

/* ================= show / trace ================= */

export function cmdShow(opts) {
  const root = findRoot();
  const cfg = requireConfig(root);
  const arg = opts._[0];
  if (!arg) die("用法：pmm show <sha|档案路径>");

  const isPath = arg.endsWith(".md") || exists(path.resolve(root, arg));
  if (isPath) {
    const p = projectFile(root, arg);
    const text = readText(p, null);
    if (text === null) die(`文件不存在：${arg}`);
    log(text.trim());
    log("");
    info("相关提交：");
    const logOut = gitOut(["log", "--oneline", "-10", "--", rel(root, p)], { cwd: root, allowFail: true });
    log(logOut || "  （无）");
    return 0;
  }

  const sha = gitOut(["rev-parse", arg], { cwd: root, allowFail: true });
  if (!sha) die(`找不到提交：${arg}`);

  const meta = gitOut(["show", "-s", "--format=%H%n%an <%ae>%n%ad%n%s", "--date=iso", sha], { cwd: root });
  const [full, author, date, subject] = meta.split("\n");
  const stat = gitOut(["show", "--stat", "--format=", sha], { cwd: root });
  const msg = commitMessage(root, sha);
  const tr = parseTrailers(msg);

  log(`${c.bold(subject)}`);
  log(`${c.dim(full)}`);
  log(`${author} · ${date}`);
  log("");
  log(stat.trim() || "（无文件变更）");
  log("");
  if (Object.keys(tr).length) {
    log(c.bold("PMM 元数据"));
    for (const [k, v] of Object.entries(tr)) log(`  ${k}: ${Array.isArray(v) ? v.join(" | ") : v}`);
    const describes = String(tr["PMM-Describes"] || "");
    if (describes.startsWith("worktree:")) {
      warn("该档案描述的是工作区状态（worktree），不对应任何代码提交；恢复时以代码提交为准。");
    }
  } else {
    warn("该提交没有 PMM trailer");
  }

  const status = gitShowFile(root, sha, ".pmm/status.md");
  if (!status) {
    info("该提交早于 PMM 初始化（无 .pmm/）");
    const idx = ensureIndex(root);
    const recs = (idx.entries || []).filter((e) =>
      (e.commits || []).some((c) => {
        const short = String(c);
        return sha.startsWith(short) || short.startsWith(sha.slice(0, 7));
      }),
    );
    if (recs.length) {
      log(c.bold("该版本对应的重建记录"));
      for (const r of recs) log(`  ${c.cyan(r.path)}  ${r.title}`);
      info("历史提交没有 trailer；关联是单向的（记录 → 提交），未改写 Git 历史。");
    }
    return 0;
  }
  log("");
  log(c.bold("当时的状态（.pmm/status.md）"));
  log(cap(bodyOf(status), 1200));
  const devs = listArchiveAt(root, sha).filter((p) => p.startsWith(".pmm/devlog/")).sort();
  if (devs.length) {
    const latest = devs[devs.length - 1];
    const text = gitShowFile(root, sha, latest) || "";
    log("");
    log(c.bold("当时的最近记录"));
    log(`  ${latest}`);
    log(`  ${h1(text) || ""}`);
  }
  return 0;
}

export function cmdTrace(opts) {
  const root = findRoot();
  const cfg = requireConfig(root);
  const arg = opts._[0];
  if (!arg) die("用法：pmm trace <sha|档案路径>");

  const idx = ensureIndex(root);

  if (arg.endsWith(".md")) {
    const p = rel(root, projectFile(root, arg));
    const commits = gitOut(
      ["log", "--all", "--format=%H", "--grep", `PMM-Record: ${p}`, "--fixed-strings"],
      { cwd: root, allowFail: true },
    )
      .split("\n")
      .filter(Boolean);
    const entry = idx.entries.find((e) => e.path === p);
    const extra = (entry?.commits || []).filter(Boolean);
    const all = [...new Set([...commits, ...extra])];
    log(`${p} ← ${all.length} 个提交`);
    for (const sha of all) {
      const s = gitOut(["show", "-s", "--format=%h %ad %s", "--date=short", sha], { cwd: root, allowFail: true });
      log(`  ${s}`);
    }
    if (!all.length) info("没有直接关联；用该文件所在提交的 sha 反查。");
    return 0;
  }

  const sha = gitOut(["rev-parse", arg], { cwd: root, allowFail: true });
  if (!sha) die(`找不到提交：${arg}`);
  const tr = parseTrailers(commitMessage(root, sha));
  const records = new Set();
  if (tr["PMM-Record"]) records.add(String(tr["PMM-Record"]));
  for (const [s, list] of Object.entries(idx.byCommit || {})) {
    if (sha.startsWith(s) || s.startsWith(sha.slice(0, 7))) for (const p of list) records.add(p);
  }
  log(`提交 ${shortSha(root, sha)} → ${records.size} 条记录`);
  for (const p of records) log(`  ${c.cyan(p)}`);
  if (tr["PMM-Intent"]) log(`  意图：${tr["PMM-Intent"]}`);
  if (!records.size) info("未找到关联档案（可能使用了 PMM-Skip）");
  return 0;
}

/* ================= verify / doctor ================= */

export function docsDrift(root, cfg, sinceSha) {
  const since = sinceSha || "";
  const range = since ? `${since}..HEAD` : "HEAD";
  const out = gitOut(["log", "--format=%H", range], { cwd: root, allowFail: true });
  const commits = out ? out.split("\n").filter(Boolean) : [];
  const lacking = [];
  for (const sha of commits) {
    const files = gitOut(["show", "--name-only", "--format=", sha], { cwd: root, allowFail: true })
      .split("\n")
      .filter(Boolean);
    if (!files.length) continue;
    const code = files.filter((f) => isCodeFile(cfg, f));
    const arch = files.filter((f) => f.startsWith(".pmm/"));
    if (code.length && !arch.length) lacking.push({ sha, subject: gitOut(["show", "-s", "--format=%s", sha], { cwd: root }) });
  }
  return { count: lacking.length, commits: lacking };
}

export function cmdVerify(opts) {
  const root = findRoot(opts._[0]);
  const cfg = requireConfig(root);
  const problems = [];
  const warnings = [];

  for (const f of ["project.md", "architecture.md", "environment.md", "deploy.md", "status.md", "README.md"]) {
    if (!exists(path.join(pmmDir(root), f))) problems.push(`缺少 .pmm/${f}`);
  }

  const ids = new Map();
  for (const p of walk(pmmDir(root))) {
    if (!p.endsWith(".md")) continue;
    const r = rel(root, p);
    const text = readText(p, "");
    const { data, body } = parseFrontMatter(text);
    const humanDoc = r === ".pmm/README.md";
    const sourceCopy = r.startsWith(".pmm/history/sources/") || r.startsWith(".pmm/handoff/");
    if (!text.startsWith("---\n") && !humanDoc && !sourceCopy) warnings.push(`${r} 缺少 front-matter`);
    if (data.id) {
      if (ids.has(data.id)) problems.push(`重复 id: ${data.id}（${r} 与 ${ids.get(data.id)}）`);
      ids.set(data.id, r);
    }
    if (r.includes("/devlog/") && !data.date) warnings.push(`${r} 缺少 date`);
    if (!sourceCopy && body.split("\n").length > 260) warnings.push(`${r} 超过 260 行，建议拆分`);
    const hits = scanSecrets(text, { lineFilter: false });
    if (hits.length) problems.push(`${r} 含疑似密钥（L${hits[0].line}）`);
  }

  // PMM-Record references exist at their commit
  const recent = gitOut(["log", "-50", "--format=%H"], { cwd: root, allowFail: true }).split("\n").filter(Boolean);
  for (const sha of recent) {
    const tr = parseTrailers(commitMessage(root, sha));
    const rec = tr["PMM-Record"];
    if (!rec) continue;
    if (String(tr["PMM-Describes"] || "").startsWith("worktree:")) {
      warnings.push(`提交 ${sha.slice(0, 7)} 的档案描述工作区状态，不对应代码提交`);
    }
    const res = git(["cat-file", "-e", `${sha}:${rec}`], { cwd: root, allowFail: true });
    if (res.status !== 0) problems.push(`提交 ${sha.slice(0, 7)} 的 PMM-Record 指向不存在的文件：${rec}`);
  }

  const last = lastRecordState(root);
  const drift = docsDrift(root, cfg, last?.sha);
  if (drift.count) warnings.push(`${drift.count} 个提交改了代码但未更新档案`);

  // status freshness
  const statusText = readText(path.join(pmmDir(root), "status.md"), "");
  const statusUpd = parseFrontMatter(statusText).data.updated;
  if (statusUpd) {
    const lastCommitDate = gitOut(["log", "-1", "--format=%cI"], { cwd: root, allowFail: true });
    if (lastCommitDate && statusUpd < lastCommitDate) warnings.push(`status.md 更新时间早于最后一次提交`);
  }

  const idx = buildIndex(root);

  const report = { at: nowIso(), status: problems.length ? "FAIL" : warnings.length ? "WARN" : "PASS", problems, warnings, entries: idx.count };
  writeJSON(path.join(pmmDir(root), "state", "verify.json"), report);

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return problems.length ? 1 : 0;
  }
  if (problems.length) {
    bad(`verify 失败（${problems.length}）`);
    for (const p of problems) log(`  - ${p}`);
  }
  if (warnings.length) {
    warn(`警告（${warnings.length}）`);
    for (const w of warnings) log(`  - ${w}`);
  }
  if (!problems.length && !warnings.length) ok("verify 通过");
  log(c.dim(`索引 ${idx.count} 条 · 结果已写 .pmm/state/verify.json`));
  return problems.length ? 1 : 0;
}

export function cmdDoctor(opts) {
  const root = findRoot();
  const checks = [];
  const add = (level, label, detail = "") => checks.push({ level, label, detail });

  const cfg = loadConfig(root);
  add(cfg ? "PASS" : "FAIL", ".pmm/ 配置", cfg ? `${cfg.slug}` : "缺失，运行 pmm init");

  const r = repoInfo(root);
  add(r.git ? "PASS" : "FAIL", "Git 仓库", r.git ? (r.remote || "无 remote") : "不是仓库");

  if (r.git) {
    const shallow = gitOut(["rev-parse", "--is-shallow-repository"], { cwd: root, allowFail: true });
    add(shallow === "true" ? "WARN" : "PASS", "历史完整性", shallow === "true" ? "浅克隆，无法完整追溯" : "完整");
    const name = gitOut(["config", "user.name"], { cwd: root, allowFail: true });
    const email = gitOut(["config", "user.email"], { cwd: root, allowFail: true });
    add(name && email ? "PASS" : "WARN", "Git 身份", name && email ? `${name} <${email}>` : "未配置，提交会失败");
    if (r.branch === "HEAD") add("WARN", "HEAD", "detached HEAD");
    else add("PASS", "分支", r.branch);
  }

  const hs = hookStatus(root);
  const missing = Object.values(hs.hooks || {}).filter((x) => !x).length;
  add(missing ? "WARN" : "PASS", "Git hooks", missing ? `${missing} 个未安装` : "全部就绪");

  const size = archiveSize(root);
  add(size > 1.5 * 1024 * 1024 ? "WARN" : "PASS", "档案体积", bytes(size));

  setImmediate(() => {});
  const idx = ensureIndex(root);
  add(idx.count >= 0 ? "PASS" : "WARN", "索引", `${idx.count} 条`);

  const lock = path.join(pmmDir(root), ".lock");
  add(exists(lock) ? "WARN" : "PASS", "锁文件", exists(lock) ? "存在 .pmm/.lock" : "无");

  const report = { at: nowIso(), root, checks, version: VERSION };
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
    return checks.some((x) => x.level === "FAIL") ? 1 : 0;
  }
  log(`${c.bold("pmm doctor")} ${c.dim(root)}`);
  for (const x of checks) {
    const icon = x.level === "PASS" ? c.green("✓") : x.level === "WARN" ? c.yellow("!") : c.red("✗");
    log(`${icon} ${x.label}${x.detail ? c.dim("  " + x.detail) : ""}`);
  }
  const fails = checks.filter((x) => x.level === "FAIL").length;
  const warns = checks.filter((x) => x.level === "WARN").length;
  log("");
  log(`${fails ? c.red(fails + " 项失败") : c.green("无失败")} · ${warns ? c.yellow(warns + " 项警告") : "无警告"}`);
  return fails ? 1 : 0;
}

/* ================= search / index ================= */

export function cmdSearch(opts) {
  const root = findRoot();
  requireConfig(root);
  const q = opts._.join(" ").trim();
  if (!q) die("用法：pmm search <关键词>");
  const idx = ensureIndex(root);
  const hits = searchIndex(idx, q, { type: opts.type, limit: Number(opts.limit || 20) });
  if (!hits.length) {
    info("无匹配");
    return 0;
  }
  for (const { e, score } of hits) {
    log(`${c.cyan(e.path)}  ${c.dim(e.type)}  ${e.title}`);
    if (e.summary) log(`  ${c.dim(e.summary.slice(0, 120))}`);
  }
  return 0;
}

export function cmdIndex() {
  const root = findRoot();
  requireConfig(root);
  const idx = buildIndex(root);
  ok(`索引已重建：${idx.count} 条 → .pmm/cache/index.json`);
  return 0;
}

/* ================= log draft ================= */

export function cmdLog(opts) {
  const root = findRoot();
  const cfg = requireConfig(root);
  if (opts.list || !opts.draft) {
    const files = listFiles(root, null, ".pmm/devlog").slice(-10).reverse();
    if (!files.length) info("暂无 devlog；用 pmm log --draft 创建草稿");
    for (const p of files) log(p);
    return 0;
  }
  const p = makeDraft(root, cfg, {
    title: opts.title || "未命名变更",
    goal: opts.intent || "（待补充：本次需求/目标）",
    confidence: "low",
    source: "manual",
    session: opts.session || defaultSession(),
    files: gitOut(["diff", "--name-only"], { cwd: root, allowFail: true }).split("\n").filter(Boolean),
  });
  ok(`已生成草稿：${rel(root, p)}`);
  info("补齐五段后执行：pmm commit -m '<type>: <subject>' --record " + rel(root, p));
  return 0;
}

/* ================= git wrappers ================= */

export function cmdMilestone(opts) {
  const root = findRoot();
  const cfg = requireConfig(root);
  const name = opts._[0];
  if (!name) die("用法：pmm milestone <name>");
  if (repoInfo(root).dirty) die("工作区不干净，先提交或 stash");
  const brief = gitOut(["show", "-s", "--format=%s", "HEAD"], { cwd: root });
  git(["tag", "-a", `pmm/${name}`, "-m", `PMM milestone ${name}\n\n${brief}\n${nowIso()}`], { cwd: root });
  ok(`已创建 tag pmm/${name}`);
  info(`恢复：pmm checkout pmm/${name}`);
  return 0;
}

export function cmdArchive(opts) {
  const root = findRoot();
  requireConfig(root);
  const ref = opts._[0] || "HEAD";
  const out = opts.out || `${path.basename(root)}-${ref.replace(/[^\w.-]/g, "_")}.tar.gz`;
  const res = run("git", ["archive", "--format=tar.gz", "-o", out, ref], { cwd: root });
  if (res.status !== 0) die(`git archive 失败：${res.stderr.trim()}`);
  ok(`已导出 ${out}（含 .pmm/）`);
  return 0;
}

export function cmdCheckout(opts) {
  const root = findRoot();
  requireConfig(root);
  const ref = opts._[0];
  if (!ref) die("用法：pmm checkout <sha|tag>");
  if (repoInfo(root).dirty) die("工作区不干净：先 pmm commit 或 git stash");
  const res = run("git", ["switch", "--detach", ref], { cwd: root });
  if (res.status !== 0) die((res.stderr || res.stdout).trim());
  ok(`已切换到 ${ref}（代码与档案同时回到该版本）`);
  info("查看档案：pmm context   返回主线：git switch -");
  return 0;
}

export function cmdRestore(opts) {
  const root = findRoot();
  requireConfig(root);
  const ref = opts._[0];
  const file = opts._[1];
  if (!ref || !file) die("用法：pmm restore <sha> <path>");
  if (gitOut(["rev-parse", "--show-toplevel"], { cwd: root }) !== root) die("需要独立的 Git 项目");
  const relative = rel(root, path.resolve(root, file));
  if (!relative || relative.startsWith("../") || relative === "..") die("只能恢复本项目中的文件");
  const commit = gitOut(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"], { cwd: root });
  if (gitOut(["cat-file", "-t", commit + ":" + relative], { cwd: root }) !== "blob") die("请选择单个文件");
  git(["--literal-pathspecs", "checkout", commit, "--", relative], { cwd: root });
  ok(`已从 ${ref} 恢复 ${file}`);
  warn("这是一次内容变更，请用 pmm commit 记录原因");
  return 0;
}

export function cmdRevert(opts) {
  const root = findRoot();
  requireConfig(root);
  const ref = opts._[0];
  if (!ref) die("用法：pmm revert <sha>");
  if (repoInfo(root).dirty) die("工作区不干净：先提交或 stash");
  const res = run("git", ["revert", "--no-commit", ref], { cwd: root });
  if (res.status !== 0) die((res.stderr || res.stdout).trim());
  warn("已应用反向变更并暂存（未提交）");
  info("查看：git diff --cached；补一条 incident 后执行 pmm commit -m 'revert: ...'");
  return 0;
}

/* ================= hook dispatcher ================= */

export function cmdHook(opts) {
  const root = findRoot();
  const sub = opts._[0];
  const cfg = loadConfig(root);
  const strict = process.env.PMM_STRICT === "1" || Boolean(cfg?.strict);

  if (sub === "pre-commit") {
    const diff = gitOut(["diff", "--cached", "-U0", "--no-color"], { cwd: root, allowFail: true });
    const hits = scanSecrets(diff);
    if (hits.length) {
      bad(`pmm pre-commit：检测到疑似密钥（${hits.length} 处）`);
      for (const h of hits.slice(0, 5)) log(`  L${h.line}: ${h.text}`);
      log(`  误报可在该行加 pmm:allow-secret`);
      return 1;
    }
    if (!cfg) return 0;
    const files = staged(root);
    const code = files.filter((f) => isCodeFile(cfg, f));
    const arch = files.filter((f) => f.startsWith(".pmm/"));
    if (code.length && !arch.length) {
      const msg = `pmm: ${code.length} 个代码文件已暂存但没有 .pmm 变更。推荐 pmm commit（自动生成草稿），或显式加 PMM-Skip。`;
      if (strict) {
        bad(msg);
        return 1;
      }
      warn(msg);
    }
    return 0;
  }

  if (sub === "commit-msg") {
    const file = opts._[1];
    if (!file || !exists(file)) return 0;
    const msg = readText(file, "");
    const tr = parseTrailers(msg);
    if (tr["PMM-Record"]) {
      const rec = String(tr["PMM-Record"]);
      const inCommit = git(["cat-file", "-e", `:${rec}`], { cwd: root, allowFail: true }).status === 0;
      const inHead = git(["cat-file", "-e", `HEAD:${rec}`], { cwd: root, allowFail: true }).status === 0;
      if (!inCommit && !inHead) {
        bad(`pmm commit-msg：PMM-Record 指向的文件不存在：${rec}`);
        return 1;
      }
    }
    if (tr["PMM-Status"] && !["done", "partial", "wip"].includes(String(tr["PMM-Status"]))) {
      bad(`pmm commit-msg：PMM-Status 只能是 done|partial|wip`);
      return 1;
    }
    if (cfg) {
      const files = staged(root);
      const code = files.filter((f) => isCodeFile(cfg, f));
      if (code.length && !tr["PMM-Record"] && !tr["PMM-Skip"]) {
        warn("pmm: 本次提交没有 PMM-Record/PMM-Skip，档案可能滞后");
      }
    }
    return 0;
  }

  if (sub === "post-commit") {
    try {
      const sha = gitOut(["rev-parse", "HEAD"], { cwd: root });
      const tr = parseTrailers(commitMessage(root, sha));
      const changed = gitOut(["show", "--format=", "--name-only", sha, "--", ".pmm/"], { cwd: root });
      if (changed) saveLastRecord(root, sha, tr["PMM-Record"] || null);
      buildIndex(root);
    } catch {
      /* never block a commit */
    }
    return 0;
  }

  if (sub === "post-checkout") {
    const flag = opts._[3];
    if (flag !== "1") return 0;
    try {
      const status = gitShowFile(root, "HEAD", ".pmm/status.md");
      if (!status) return 0;
      const meta = parseFrontMatter(status).data;
      const subject = gitOut(["show", "-s", "--format=%s", "HEAD"], { cwd: root, allowFail: true });
      info(`pmm: 档案版本 ${meta.updated || "?"} · ${subject}`);
    } catch {
      /* ignore */
    }
    return 0;
  }

  if (sub === "post-merge" || sub === "post-rewrite") {
    try {
      buildIndex(root);
    } catch {
      /* ignore */
    }
    return 0;
  }

  return 0;
}
