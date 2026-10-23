// pmm/lib/capture.js — automatic project memory capture from OpenClaw session trajectories
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import {
  c, log, ok, warn, info, die, git, gitOut, run, exists, ensureDir, readText, writeText,
  readJSON, writeJSON, rel, pmmDir, loadConfig, nowIso, stampForFile, today, slugify,
  parseFrontMatter, stringifyFrontMatter, cap, bytes,
} from "./core.js";
import { buildIndex } from "./index.js";
import * as T from "./templates.js";
import { audit } from "./ops.js";

const OPS = /(^|\s)(docker|podman|systemctl|service|nginx|curl|wget|ssh|scp|rsync|tar|backup|restore|deploy|compose|kubectl|mysql|psql|redis-cli|kill|rm|mv|cp|chmod|chown|mount|umount|iptables|ufw|ss|lsof|journalctl)(\s|$)/;
const WRITE_TOOLS = new Set(["write", "edit", "apply_patch", "notebook_edit"]);
const EXEC_TOOLS = new Set(["exec", "process", "terminal"]);

/* ---------------- state ---------------- */

export function stateRoot() {
  const base = process.env.PMM_STATE || path.join(os.homedir(), ".pmm");
  return path.join(base, "sessions");
}

function statePath(sessionKey) {
  const h = crypto.createHash("sha1").update(sessionKey).digest("hex").slice(0, 16);
  return path.join(stateRoot(), `${h}.json`);
}

function loadState(sessionKey) {
  return readJSON(statePath(sessionKey), { sessionKey, lastSeq: 0, lastAt: null, project: null, lastRecord: null, baseline: null });
}

function saveState(sessionKey, st) {
  ensureDir(stateRoot());
  writeJSON(statePath(sessionKey), st);
}

/* ---------------- trajectory ---------------- */

function exportTrajectory(sessionKey, opts = {}) {
  if (opts.fromDir) return { dir: path.resolve(opts.fromDir), cleanup: false };
  const base = path.join(os.homedir(), ".pmm", "trajectory");
  ensureDir(base);
  const name = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const res = run("openclaw", ["sessions", "export-trajectory", "--session-key", sessionKey, "--workspace", base, "--output", name, "--json"], { cwd: base, timeout: 30000 });
  if (res.status !== 0) {
    return { error: (res.stderr || res.stdout || "export failed").trim().slice(0, 400) };
  }
  let payload = null;
  try {
    payload = JSON.parse(res.stdout.slice(res.stdout.indexOf("{")));
  } catch {
    /* ignore */
  }
  const dir = payload?.outputDir || path.join(base, ".openclaw", "trajectory-exports", name);
  if (!exists(path.join(dir, "events.jsonl"))) return { error: `trajectory missing events.jsonl: ${dir}` };
  return { dir, cleanup: true };
}

function loadEvents(dir) {
  const text = readText(path.join(dir, "events.jsonl"), "");
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* ignore */
    }
  }
  return out.sort((a, b) => (a.seq || 0) - (b.seq || 0));
}

function textOfContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((b) => b && b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("\n");
  }
  return "";
}

/* ---------------- analysis ---------------- */

function cleanTask(text) {
  let s = String(text || "").replace(/\r/g, "").trim();
  const marker = s.lastIndexOf("[Subagent Task]");
  if (marker >= 0) s = s.slice(marker + "[Subagent Task]".length).trim();
  s = s.replace(/^\[[^\]]*Context\][^\n]*\n+/gm, "");
  return sanitize(s).trim();
}

function sanitize(text) {
  return String(text || "")
    .replace(/\[Malformed diagnostic JSON redacted\]/g, "")
    .replace(/\[redacted\]/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractCdPaths(cmd) {
  const out = [];
  const re = /(?:^|&&|;|\|\|)\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
  let m;
  while ((m = re.exec(String(cmd)))) {
    const p = m[1] || m[2] || m[3];
    if (p && p !== "-" && !p.startsWith("$")) out.push(p);
  }
  return out;
}

function resolveProject(dirs, fallback) {
  const votes = new Map();
  for (const d of dirs) {
    if (!d) continue;
    let abs = path.isAbsolute(d) ? d : path.resolve(fallback || process.cwd(), d);
    if (!exists(abs)) continue;
    let cur = abs;
    for (;;) {
      if (exists(path.join(cur, ".pmm")) && loadConfig(cur)) {
        votes.set(cur, (votes.get(cur) || 0) + 1);
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  if (!votes.size) return null;
  return [...votes.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

function summarizeExec(ev) {
  const args = ev.args || ev.arguments || {};
  const cmd = String(args.command || args.cmd || "").replace(/\s+/g, " ").trim();
  const res = ev._result;
  return {
    kind: "exec",
    command: cap(cmd, 300),
    exitCode: res?.details?.exitCode ?? (res?.success === false ? 1 : 0),
    success: res?.success !== false,
    durationMs: res?.details?.durationMs ?? null,
    ops: OPS.test(cmd),
  };
}

function summarizeWrite(ev) {
  const args = ev.args || ev.arguments || {};
  const p = args.path || args.file_path || args.filePath || "";
  const patch = String(args.patch || args.input || args.content || "");
  const paths = p ? [p] : [];
  if (!p && patch) {
    for (const m of patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) paths.push(m[1].trim());
  }
  return { kind: "write", paths, bytes: patch.length };
}

/* ---------------- record ---------------- */

function recordFrontMatter(v) {
  return {
    id: `devlog-${v.stamp}-${v.slug}`,
    type: v.type,
    project: v.project,
    date: v.now,
    commits: v.commits,
    commit_before: v.before,
    commit_after: v.after || "pending",
    branch: v.branch,
    files: v.files,
    confidence: v.confidence,
    source: "auto",
    session: v.session,
    supersedes: null,
    tags: v.tags,
  };
}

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

function appendToRecord(file, section) {
  const text = readText(file, "");
  if (!text) return false;
  const clean = text.replace(/\n## 追加[\s\S]*$/, "").trimEnd();
  writeText(file, `${clean}\n\n## 追加（${section.time}）\n\n${section.body}\n`);
  return true;
}

function archiveCommit(root, file, slug, describes) {
  const rp = rel(root, file);
  git(["add", rp], { cwd: root, allowFail: true });
  const msg = [
    `chore(pmm): auto record ${slug}`,
    "",
    `PMM-Record: ${rp}`,
    `PMM-Describes: ${describes}`,
    `PMM-Code: ${String(describes).startsWith("worktree:") ? "none" : describes}`,
    "PMM-Status: partial",
    "PMM-Actor: ai",
    "",
  ].join("\n");
  const res = run("git", ["commit", "-q", "-F", "-", "--", rp], { cwd: root, input: msg });
  if (res.status !== 0) return null;
  return gitOut(["rev-parse", "HEAD"], { cwd: root, allowFail: true }) || null;
}

/* ---------------- main capture ---------------- */

export function cmdCapture(opts) {
  if (opts.recent) {
    const minutes = Number(opts.minutes || 240);
    const res = run("openclaw", ["sessions", "--json", "--active", String(minutes)], { timeout: 15000 });
    if (res.status !== 0) {
      if (!opts.quiet) warn(`无法列出会话：${(res.stderr || "").trim()}`);
      return 1;
    }
    let payload = null;
    try {
      payload = JSON.parse(res.stdout);
    } catch {
      if (!opts.quiet) warn("会话列表 JSON 解析失败");
      return 1;
    }
    const keys = (payload.sessions || [])
      .filter((s) => (s.ageMs ?? 0) > 120000)
      .map((s) => s.key)
      .filter(Boolean);
    let n = 0;
    for (const key of keys) {
      const rc = cmdCapture({ session: key, quiet: true, debounce: 0, force: Boolean(opts.force) });
      if (rc === 0) n++;
    }
    if (!opts.quiet) ok(`已检查 ${keys.length} 个会话（${n} 个成功）`);
    return 0;
  }

  const sessionKey = opts.session || opts._[0];
  if (!sessionKey) die("用法：pmm capture --session <sessionKey> [--force] [--from-dir <trajectoryDir>]");

  const st = loadState(sessionKey);
  if (!opts.force && opts.debounce) {
    const gap = st.lastAt ? Date.now() - Date.parse(st.lastAt) : Infinity;
    if (gap < Number(opts.debounce) * 1000) return 0;
  }

  const exp = exportTrajectory(sessionKey, opts);
  if (exp.error) {
    if (!opts.quiet) warn(`capture 跳过：${exp.error}`);
    return 0;
  }

  try {
    const events = loadEvents(exp.dir).filter((e) => (e.seq || 0) > (st.lastSeq || 0));
    if (!events.length) {
      if (!opts.quiet) info("没有新事件");
      return 0;
    }

    const maxSeq = Math.max(...events.map((e) => e.seq || 0));
    const calls = new Map();
    const results = new Map();
    let userText = "";
    let assistantText = "";
    let workspaceFromEvent = "";

    for (const e of events) {
      const d = e.data || {};
      if (e.source === "runtime" && e.workspaceDir && e.workspaceDir !== "$WORKSPACE_DIR") {
        workspaceFromEvent = e.workspaceDir;
      }
      if (e.type === "user.message") {
        const t = cleanTask(textOfContent(d.message?.content ?? d.message?.text ?? d.text));
        if (t) userText = t;
      } else if (e.type === "assistant.message") {
        const t = textOfContent(d.message?.content);
        if (t && t.length > 40) assistantText = t;
      } else if (e.type === "tool.call" && d.toolCallId) {
        const prev = calls.get(d.toolCallId) || {};
        const args = d.arguments || d.args || prev.args || {};
        calls.set(d.toolCallId, { ...prev, ...d, args });
      } else if (e.type === "tool.result" && d.toolCallId) {
        results.set(d.toolCallId, d);
      }
    }

    const actions = [];
    for (const [id, ev] of calls) {
      const result = results.get(id);
      const withResult = { ...ev, _result: result?.result || result };
      if (EXEC_TOOLS.has(ev.name)) {
        const a = summarizeExec(withResult);
        if (!a.command || /redacted|malformed diagnostic/i.test(a.command)) continue;
        actions.push(a);
      }
      else if (WRITE_TOOLS.has(ev.name)) actions.push(summarizeWrite(withResult));
    }

    const dirs = [];
    for (const a of actions) {
      if (a.kind === "exec") dirs.push(...extractCdPaths(a.command));
      if (a.kind === "write") dirs.push(...a.paths.map((p) => path.dirname(p)));
    }
    if (workspaceFromEvent) dirs.push(workspaceFromEvent);

    // Attribute per turn, never by sticky session binding: a chat-only turn
    // (or a turn in another project) must not write into a previously bound one.
    const project = resolveProject(dirs, workspaceFromEvent || process.cwd());
    if (!project) {
      if (!opts.quiet) info("未检测到 .pmm 项目，跳过");
      saveState(sessionKey, { ...st, lastSeq: maxSeq, lastAt: nowIso() });
      return 0;
    }

    const cfg = loadConfig(project);
    const repo = { branch: gitOut(["rev-parse", "--abbrev-ref", "HEAD"], { cwd: project, allowFail: true }) || "HEAD" };
    const baseline = st.project === project && st.baseline ? st.baseline : (gitOut(["rev-parse", "HEAD"], { cwd: project, allowFail: true }) || null);

    // Commits since baseline
    let commits = [];
    if (baseline) {
      const out = gitOut(["log", "--format=%H%x09%s", `${baseline}..HEAD`], { cwd: project, allowFail: true });
      commits = out ? out.split("\n").filter(Boolean).map((l) => {
        const [sha, subject] = l.split("\t");
        const msg = gitOut(["show", "-s", "--format=%B", sha], { cwd: project, allowFail: true });
        const hasRecord = /^PMM-Record:/m.test(msg);
        return { sha, short: sha.slice(0, 7), subject, hasRecord };
      }) : [];
    }
    const unrecovered = commits.filter((x) => !x.hasRecord);
    const dirty = gitOut(["status", "--porcelain"], { cwd: project, allowFail: true }).split("\n").filter(Boolean);

    const execs = actions.filter((a) => a.kind === "exec");
    const writes = actions.filter((a) => a.kind === "write");
    const ops = execs.filter((a) => a.ops);
    const failures = execs.filter((a) => !a.success || (a.exitCode ?? 0) !== 0);

    const meaningful =
      writes.length > 0 || ops.length > 0 || failures.length > 0 || unrecovered.length > 0 || dirty.length > 0;
    if (!meaningful && !opts.force) {
      saveState(sessionKey, { ...st, lastSeq: maxSeq, lastAt: nowIso(), project, baseline });
      return 0;
    }

    // Content fingerprint: the same trajectory may be observed under more than
    // one session key (parent/child, retries). Keep one record per fingerprint.
    const fp = crypto
      .createHash("sha1")
      .update(JSON.stringify({ userText: userText.slice(0, 400), cmds: execs.map((a) => a.command), writes: writes.flatMap((w) => w.paths), commits: unrecovered.map((x) => x.sha) }))
      .digest("hex");
    const fpFile = path.join(pmmDir(project), "state", "capture.json");
    const fpState = readJSON(fpFile, { fingerprints: [] });
    const seen = (fpState.fingerprints || []).find((x) => x.h === fp);
    if (seen && Date.now() - Date.parse(seen.at) < 6 * 60 * 60 * 1000) {
      saveState(sessionKey, { ...st, lastSeq: maxSeq, lastAt: nowIso(), project, baseline });
      if (!opts.quiet) info(`相同内容已记录过：${seen.path}`);
      return 0;
    }

    const now = nowIso();
    const stamp = stampForFile();
    const cleanUser = sanitize(userText);
    const fallbackLine = assistantText
      .split("\n")
      .map((l) => sanitize(l))
      .find((l) => l && l.length > 8 && !/^(i'?ll|i will|let me|i'm going to|sure[,.]?)/i.test(l));
    const fallbackTitle = fallbackLine || "";
    const title =
      (cleanUser.split("\n").find((l) => l.trim()) || "").replace(/^#+\s*/, "").slice(0, 80) ||
      fallbackTitle.slice(0, 80) ||
      unrecovered[0]?.subject ||
      "会话自动记录";
    const slug = slugify(title) || "auto-record";
    const type = failures.length && !execs.some((a) => a.success) ? "incident" : "devlog";

    const changes = [];
    if (unrecovered.length) changes.push("提交：\n" + unrecovered.map((x) => `- \`${x.short}\` ${x.subject}`).join("\n"));
    if (writes.length) changes.push("改动文件：\n" + [...new Set(writes.flatMap((w) => w.paths))].slice(0, 20).map((p) => `- \`${p}\``).join("\n"));
    if (dirty.length) changes.push("未提交：\n" + dirty.slice(0, 15).map((d) => `- ${d}`).join("\n"));

    const verify = execs.length
      ? execs.slice(-15).map((a) => `- \`${cap(a.command, 120)}\` → ${a.success ? "ok" : "失败"}${a.exitCode != null ? ` (exit ${a.exitCode})` : ""}`).join("\n")
      : "（无命令执行）";

    const issues = failures.length
      ? failures.slice(0, 8).map((a) => `- 失败：\`${cap(a.command, 120)}\` (exit ${a.exitCode ?? 1})`).join("\n")
      : "";

    const next = /下一步|next step|todo/i.test(assistantText)
      ? cap(assistantText.slice(Math.max(0, assistantText.search(/下一步|next step|todo/i))), 600)
      : "";

    const dirtyPaths = dirty.map((l) => l.replace(/^..\s*/, "").replace(/^.* -> /, "").trim()).filter(Boolean);
    const writePaths = writes
      .flatMap((w) => w.paths)
      .map((p) => rel(project, path.resolve(project, p)))
      .filter((p) => !p.startsWith(".."));
    const allFiles = [...new Set([...writePaths, ...dirtyPaths])].slice(0, 20);
    const diffText = gitOut(["diff", "--no-color"], { cwd: project, allowFail: true });
    const describes = unrecovered.length
      ? unrecovered[unrecovered.length - 1].sha
      : dirty.length
        ? `worktree:${crypto.createHash("sha1").update(diffText).digest("hex").slice(0, 12)}`
        : "none";

    const fm = recordFrontMatter({
      stamp,
      slug: `${type === "incident" ? "inc" : "auto"}-${slug}`,
      type,
      project: cfg.slug,
      now,
      commits: unrecovered.map((x) => x.sha),
      before: baseline || "none",
      after: unrecovered.length ? unrecovered[unrecovered.length - 1].sha : null,
      branch: repo.branch,
      files: allFiles,
      confidence: execs.length || writes.length ? "medium" : "low",
      session: sessionKey.split(":").pop()?.slice(0, 8),
      tags: ["auto", ...(ops.length ? ["ops"] : []), ...(failures.length ? ["failure"] : [])],
    });
    fm.describes = describes;

    const body = buildBody({
      title: `${type === "incident" ? "故障/异常" : "自动记录"}：${title}`,
      goal: cap(cleanUser || "（自动记录：会话未提供明确目标）", 800),
      changes: changes.join("\n\n") || "（无文件或提交变化）",
      verify: verify + (assistantText ? `\n\n助手结论：\n${cap(assistantText, 900)}` : ""),
      issues,
      next,
    });
    const content = stringifyFrontMatter(fm, body);

    // Coalesce records within 30 minutes for the same session.
    const lastPath = st.lastRecord ? path.join(project, st.lastRecord) : null;
    const canAppend =
      lastPath && exists(lastPath) && st.lastAt && Date.now() - Date.parse(st.lastAt) < 30 * 60 * 1000;
    let recordPath;
    if (canAppend) {
      const appendix = [changes.join("\n\n"), "验证：\n" + verify].filter(Boolean).join("\n\n");
      appendToRecord(lastPath, { time: now.slice(11, 16), body: appendix });
      recordPath = lastPath;
    } else {
      const dir = path.join(pmmDir(project), type === "incident" ? "incidents" : "devlog");
      ensureDir(dir);
      const file = path.join(dir, `${stamp}-${type === "incident" ? "inc" : "auto"}-${slug}.md`);
      writeText(file, content);
      recordPath = file;
    }

    const sha = archiveCommit(project, recordPath, slug, describes);
    fpState.fingerprints = [
      ...(fpState.fingerprints || []).filter((x) => x.h !== fp).slice(-199),
      { h: fp, at: now, path: rel(project, recordPath) },
    ];
    writeJSON(fpFile, fpState);
    buildIndex(project);

    saveState(sessionKey, {
      sessionKey,
      lastSeq: maxSeq,
      lastAt: now,
      project,
      baseline: sha || baseline,
      lastRecord: rel(project, recordPath),
    });

    if (!opts.quiet) {
      ok(`已自动记录：${rel(project, recordPath)}${sha ? `（${sha.slice(0, 7)}）` : "（未提交）"}`);
      log(c.dim(`  ${execs.length} 条命令 · ${writes.length} 次写入 · ${unrecovered.length} 个提交 · ${bytes(content.length)}`));
    }
    return 0;
  } finally {
    if (exp.cleanup) {
      try {
        fs.rmSync(exp.dir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  }
}

/* ---------------- backfill ---------------- */

export function cmdBackfill(opts) {
  const root = path.resolve(opts.path || process.cwd());
  const cfg = loadConfig(root);
  if (!cfg) die("not a .pmm project");

  const since = opts.since || "30 days ago";
  const limit = Number(opts.limit || 20);
  const range = opts.all ? "HEAD" : `${since}..HEAD`;
  const out = gitOut(["log", "--reverse", "--format=%H", range], { cwd: root, allowFail: true });
  const shas = out ? out.split("\n").filter(Boolean) : [];
  const missing = [];
  for (const sha of shas) {
    const msg = gitOut(["show", "-s", "--format=%B", sha], { cwd: root, allowFail: true });
    if (/^PMM-Record:/m.test(msg) || /^PMM-Skip:/m.test(msg)) continue;
    missing.push(sha);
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
      goal: "（该提交早于 PMM，无直接意图记录；以下为提交信息与文件变化，不含推测）",
      changes: `- 提交：\`${sha}\`\n- 主题：${subject}\n\n\`\`\`\n${cap(stat, 2000)}\n\`\`\``,
      verify: "（历史提交未重新验证）",
      issues: "",
      next: "",
    });
    const file = path.join(pmmDir(root), "devlog", `${stamp}-backfill-${sha.slice(0, 7)}-${slug}.md`.slice(0, 120));
    writeText(file, stringifyFrontMatter(fm, body));
    created.push(file);
  }

  git(["add", ...created.map((f) => rel(root, f))], { cwd: root, allowFail: true });
  const msg = [
    `chore(pmm): backfill ${created.length} historical commits`,
    "",
    `PMM-Status: partial`,
    "PMM-Actor: ai",
    "PMM-Skip: backfill records link historical commits without trailers",
    "",
  ].join("\n");
  const res = run("git", ["commit", "-q", "-F", "-", "--", ...created.map((f) => rel(root, f))], { cwd: root, input: msg });
  buildIndex(root);
  ok(`已补记 ${created.length} 个提交${res.status === 0 ? "" : "（档案未提交，请检查 git 身份）"}`);
  return 0;
}

/* ---------------- missed scan ---------------- */

export function cmdCurate(opts) {
  const root = path.resolve(opts.path || process.cwd());
  const cfg = loadConfig(root);
  if (!cfg) die("not a .pmm project");

  let backfilled = 0;
  if (opts.missed || opts.all) {
    const before = cmdBackfill({ ...opts, path: root, dryRun: false, limit: Number(opts.limit || 10) });
    backfilled = before;
  }
  if (opts.missed) {
    const dir = stateRoot();
    if (exists(dir)) {
      const cutoff = Date.now() - parseSinceMs(opts.since || "2 days ago");
      const states = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => readJSON(path.join(dir, f), null))
        .filter((st) => st?.sessionKey && (!st.lastAt || Date.parse(st.lastAt) >= cutoff))
        .slice(0, 25);
      for (const st of states) {
        if (!st.project || path.resolve(st.project) !== path.resolve(root)) continue;
        cmdCapture({ session: st.sessionKey, quiet: true, debounce: 0 });
      }
      ok(`已检查 ${states.length} 个会话状态`);
    }
  }
  return 0;
}

function parseSinceMs(text) {
  const m = String(text || "").match(/(\d+)\s*(day|hour|minute|week)/i);
  if (!m) return 2 * 24 * 3600 * 1000;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const mult = unit.startsWith("day")
    ? 86400000
    : unit.startsWith("hour")
      ? 3600000
      : unit.startsWith("minute")
        ? 60000
        : 604800000;
  return n * mult;
}

/* ---------------- maintain (cron entry) ---------------- */

export function cmdMaintain(opts) {
  const reg = readJSON(path.join(os.homedir(), ".pmm", "registry.json"), { projects: {} });
  const since = opts.since || "2 days ago";
  let projects = 0;
  let failed = 0;
  let findings = 0;

  for (const [slug, p] of Object.entries(reg.projects || {})) {
    if (!p?.path || !exists(path.join(p.path, ".pmm"))) continue;
    projects++;
    try {
      cmdCurate({ path: p.path, missed: true, since, quiet: true, limit: Number(opts.limit || 10) });
      if (audit(p.path, { quiet: true }) !== 0) findings++;
      if (!opts.quiet) info(`${slug}: ok`);
    } catch (e) {
      failed++;
      if (!opts.quiet) warn(`${slug}: ${e?.message || e}`);
    }
  }

  if (!opts.quiet) ok(`maintain 完成：${projects} 个项目，${failed} 个失败，${findings} 个项目有审计问题（since=${since}）`);
  return failed ? 1 : 0;
}
