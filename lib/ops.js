// pmm/lib/ops.js — live verification, backup/restore, audit
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import {
  c, log, ok, warn, bad, info, die, git, gitOut, run, exists, ensureDir, readText,
  readJSON, writeJSON, rel, walk, pmmDir, loadConfig, checkMemoryPaths, nowIso, bytes,
} from "./core.js";
import { scanSecrets } from "./commands.js";
import { snapshotConnections } from "./infra.js";

/* ---------------- verify --live ---------------- */

function tableRows(md) {
  const rows = [];
  for (const line of String(md || "").split("\n")) {
    if (!line.trim().startsWith("|")) continue;
    if (/^\|\s*-+/.test(line)) continue;
    const cells = line.split("|").slice(1, -1).map((s) => s.trim());
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function firstInt(s) {
  const m = String(s || "").match(/(\d{2,5})/);
  return m ? Number(m[1]) : null;
}

function portSection(md) {
  const parts = String(md || "").split(/^##\s+/m);
  const hit = parts.find((p) => /^(端口与服务|端口|服务)/.test(p.trim()));
  return hit ? `## ${hit}` : "";
}

function backtick(s) {
  const m = String(s || "").match(/`([^`]+)`/);
  return m ? m[1].trim() : null;
}

export function verifyLive(root, opts = {}) {
  const envMd = readText(path.join(pmmDir(root), "environment.md"), "") || "";
  const depMd = readText(path.join(pmmDir(root), "deploy.md"), "") || "";
  const rows = tableRows(portSection(envMd));
  const results = [];
  const dockers = run("docker", ["ps", "--format", "{{.Names}}\t{{.Image}}\t{{.Status}}"], { allowFail: true });
  const dockerLines = dockers.status === 0 ? dockers.stdout.split("\n").filter(Boolean) : [];
  const names = new Map(dockerLines.map((l) => {
    const [name, image, ...st] = l.split("\t");
    return [name, { image, status: st.join(" ") }];
  }));
  const ss = run("ss", ["-lntp"], { allowFail: true }).stdout || "";

  for (const cells of rows) {
    const rowText = cells.join(" | ");
    const portCell = String(cells[1] || "").replace(/`/g, "").trim();
    if (!/^\d{2,5}$/.test(portCell)) continue;
    const port = Number(portCell);
    if (!port || port < 1 || port > 65535) continue;
    const container = backtick(cells[2]) || null;
    const healthCmd = (rowText.match(/curl[^`|]+/) || [null])[0];
    const expectedCode = (rowText.match(/\b(20\d|30\d|40\d|50\d)\b/) || [])[1] || null;

    const item = { row: rowText.slice(0, 120), port, container, checks: [] };

    const remote = /\bprod(uction)?\b|\bremote\b|远程/i.test(rowText);
    if (remote) {
      item.checks.push({ name: "远程主机", status: "UNKNOWN", detail: "需在目标主机执行（本机只验证 localhost）" });
      results.push(item);
      continue;
    }

    const listening = new RegExp(`:${port}\\b`).test(ss);
    item.checks.push({ name: "监听", status: listening ? "OK" : "DRIFT", detail: listening ? `:${port} listening` : `:${port} 未监听` });

    if (container) {
      const d = names.get(container);
      item.checks.push({ name: "容器", status: d ? "OK" : "DRIFT", detail: d ? `${container} ${d.status}` : `容器 ${container} 不在运行` });
      if (d) item.checks.push({ name: "镜像", status: "INFO", detail: d.image });
    }

    if (healthCmd && /127\.0\.0\.1|localhost/.test(healthCmd)) {
      const url = (healthCmd.match(/https?:\/\/[^\s`'"]+/) || [])[0];
      if (url) {
        const res = run("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", "-m", "5", url], { allowFail: true });
        const code = (res.stdout || "").trim();
        const good = expectedCode ? code === expectedCode : /^2\d\d$/.test(code);
        item.checks.push({
          name: "健康检查",
          status: res.status === 0 && good ? "OK" : "DRIFT",
          detail: `${url} -> ${code || "无响应"}${expectedCode ? `（期望 ${expectedCode}）` : ""}`,
        });
      }
    }
    results.push(item);
  }

  // deploy.md: image references should exist locally when deployed here
  for (const m of depMd.matchAll(/^\s*image:\s*([^\s#]+:[^\s#]+)/gm)) {
    const image = m[1];
    const found = run("docker", ["image", "inspect", image], { allowFail: true }).status === 0;
    results.push({
      row: `deploy.md 镜像 ${image}`,
      checks: [{ name: "镜像", status: found ? "OK" : "UNKNOWN", detail: found ? "存在" : "本机不存在（可能在其他主机）" }],
    });
  }

  const drift = results.filter((r) => r.checks.some((x) => x.status === "DRIFT"));
  const unknown = results.filter((r) => r.checks.some((x) => x.status === "UNKNOWN"));
  const report = { at: nowIso(), root, checked: results.length, drift: drift.length, unknown: unknown.length, results };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    log(`${c.bold("live verify")} ${root}`);
    for (const r of results) {
      const icon = r.checks.some((x) => x.status === "DRIFT") ? c.red("✗") : r.checks.some((x) => x.status === "UNKNOWN") ? c.yellow("?") : c.green("✓");
      log(`${icon} ${r.row}`);
      for (const x of r.checks) log(`    ${x.status.padEnd(6)} ${x.name}: ${x.detail}`);
    }
    if (drift.length) warn(`${drift.length} 项漂移`);
    else ok("live verify 无漂移");
    if (unknown.length) info(`${unknown.length} 项无法验证`);
  }
  return drift.length ? 1 : 0;
}

/* ---------------- backup / restore ---------------- */

const EXCLUDES = [
  ".pmm/cache", ".pmm/evidence", ".pmm/state", "node_modules", "__pycache__",
  ".openclaw/trajectory-exports", ".pmm/.lock", ".pmm/handoff",
];

function digest(file) {
  const hash = crypto.createHash("sha256");
  const buf = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, "r");
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, n));
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}

function gitState(root) {
  if (!exists(path.join(root, ".git"))) return { gitHead: "", dirtyFiles: 0 };
  if (!fs.lstatSync(path.join(root, ".git")).isDirectory()) die("需要独立 Git 仓库，不能仅备份链接工作树");
  const gitHead = gitOut(["rev-parse", "--verify", "HEAD"], { cwd: root, allowFail: true });
  const status = gitOut(["--no-optional-locks", "status", "--porcelain"], { cwd: root });
  return { gitHead, dirtyFiles: status.split("\n").filter(Boolean).length };
}

function checkProject(root) {
  checkMemoryPaths(root);
  const dir = pmmDir(root);
  if (!exists(dir) || !fs.lstatSync(dir).isDirectory() || !loadConfig(root)?.slug) die("项目缺少有效 .pmm/config.json");
}

export function backup(root, opts = {}) {
  root = fs.realpathSync(root);
  checkProject(root);
  const name = path.basename(root);
  if (!name) die("不能备份文件系统根目录");
  const stamp = new Date().toISOString().replace(/[-:.]/g, "");
  const out = path.resolve(opts.out || path.join(path.dirname(root), name + "-pmm-" + stamp + ".tar.gz"));
  const parent = path.dirname(out);
  const inside = (dir) => dir === root || dir.startsWith(root + path.sep);
  if (inside(parent)) die("备份输出目录必须在项目之外");
  ensureDir(parent);
  if (inside(fs.realpathSync(parent))) die("备份输出目录必须在项目之外");
  const destManifest = out + ".manifest.json";
  if (exists(out) || exists(destManifest)) die("备份文件已存在，请使用新的输出路径");
  const temp = fs.mkdtempSync(path.join(parent, ".pmm-backup-"));
  const archive = path.join(temp, "payload.tgz");
  try {
    const state = gitState(root);
    // Keep generated connection notes out of the original working tree.
    const overlay = path.join(temp, "overlay");
    const snapshot = snapshotConnections(root, path.join(overlay, name));
    const args = ["-czf", archive, "--anchored", "--no-wildcards",
      ...EXCLUDES.map(e => "--exclude=./" + name + "/" + e),
      "-C", path.dirname(root), "./" + name];
    // Exclusions match only the ./project tree, not the generated overlay.
    if (snapshot) args.push("-C", overlay, "--", rel(overlay, snapshot));
    const res = run("tar", args);
    if (res.status !== 0) die("备份失败：" + (res.stderr.trim() || res.error || res.status));
    if (gitState(root).gitHead !== state.gitHead) die("备份期间 HEAD 发生变化");
    const manifest = {
      at: nowIso(), project: name, root, archive: out, bytes: fs.statSync(archive).size,
      sha256: digest(archive), ...state, excludes: EXCLUDES,
    };
    const metadata = path.join(temp, "manifest.json");
    writeJSON(metadata, manifest);
    fs.chmodSync(archive, 0o600);
    fs.chmodSync(metadata, 0o600);
    // Same-filesystem hard links publish without replacing previous backups.
    fs.linkSync(metadata, destManifest);
    try { fs.linkSync(archive, out); }
    catch (error) { fs.unlinkSync(destManifest); throw error; }
    if (!opts.quiet) {
      ok("已备份 " + out);
      log(`  ${bytes(manifest.bytes)} · sha256 ${manifest.sha256.slice(0, 16)}… · HEAD ${state.gitHead.slice(0, 7) || "none"}`);
      info("同时保留校验清单：" + destManifest);
    }
    return 0;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function restore(archive, opts = {}) {
  if (!archive || !opts.to || opts._?.length > 1) die("用法：pmm restore <archive.tar.gz> --to <dir>");
  const file = path.resolve(archive);
  const dest = path.resolve(opts.to);
  const meta = readJSON(file + ".manifest.json");
  if (!meta?.project || typeof meta.gitHead !== "string") die("缺少有效的 .manifest.json 校验清单");
  if (fs.statSync(file).size !== meta.bytes || digest(file) !== meta.sha256) die("备份大小或 SHA-256 校验失败");
  if (exists(dest) && (!fs.lstatSync(dest).isDirectory() || fs.readdirSync(dest).length)) die("目标必须为空目录");
  ensureDir(path.dirname(dest));
  const temp = fs.mkdtempSync(path.join(path.dirname(dest), ".pmm-restore-"));
  try {
    const res = run("tar", ["-xzf", file, "--no-same-owner", "-C", temp]);
    if (res.status !== 0) die("解包失败：" + (res.stderr.trim() || res.error || res.status));
    const entries = fs.readdirSync(temp, { withFileTypes: true });
    if (entries.length !== 1 || !entries[0].isDirectory() || entries[0].name !== meta.project) die("备份项目目录与清单不符");
    const root = path.join(temp, entries[0].name);
    checkProject(root);
    const state = gitState(root);
    if (state.gitHead !== meta.gitHead) die("恢复后的 Git HEAD 与清单不符");
    if (state.gitHead) git(["fsck", "--no-dangling"], { cwd: root });
    const env = { ...process.env };
    delete env.PMM_ROOT;
    const verify = run(process.execPath, [fileURLToPath(new URL("../bin/pmm", import.meta.url)), "verify"], { cwd: root, env });
    if (verify.status !== 0) die("恢复档案校验失败：" + (verify.stderr || verify.stdout).trim());
    // verify writes derived paths under the temporary root. Regenerate on demand.
    fs.rmSync(path.join(pmmDir(root), "cache", "index.json"), { force: true });
    fs.renameSync(temp, dest);
    ok("已恢复并校验 " + path.join(dest, meta.project));
    return 0;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

/* ---------------- audit ---------------- */

export function audit(root, opts = {}) {
  const base = pmmDir(root);
  const cfg = loadConfig(root);
  const problems = [];
  const warnings = [];
  const stats = {};
  const ignore = readText(path.join(base, "auditignore"), "")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith("#"));
  const isIgnored = (f) =>
    ignore.some((pat) => {
      let re = pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*/g, "\u0000").replace(/\*/g, "[^/]*").replace(/\u0000/g, ".*");
      return new RegExp(`^${re}$`).test(f);
    });

  // secrets in tracked files + archive
  const files = new Set();
  for (const f of gitOut(["ls-files"], { cwd: root, allowFail: true }).split("\n").filter(Boolean)) {
    if (/\.(png|jpg|jpeg|gif|webp|pdf|zip|gz|tgz|woff2?|ttf|ico|mp4|lock)$/i.test(f)) continue;
    files.add(f);
  }
  for (const f of gitOut(["ls-files", "--others", "--exclude-standard"], { cwd: root, allowFail: true }).split("\n").filter(Boolean)) {
    if (/\.(png|jpg|jpeg|gif|webp|pdf|zip|gz|tgz|woff2?|ttf|ico|mp4|lock)$/i.test(f)) continue;
    files.add(f);
  }
  for (const p of walk(base)) files.add(rel(root, p));
  let scanned = 0;
  let secretHits = 0;
  for (const f of files) {
    if (isIgnored(f)) continue;
    const abs = path.join(root, f);
    let size = 0;
    try { size = fs.statSync(abs).size; } catch { continue; }
    if (size > 2 * 1024 * 1024) continue;
    const text = readText(abs, "");
    if (!text) continue;
    scanned++;
    const hits = scanSecrets(text, { lineFilter: false });
    if (hits.length) {
      secretHits += hits.length;
      problems.push(`疑似密钥：${f}:${hits[0].line}`);
    }
  }
  stats.filesScanned = scanned;

  // ids and duplicates
  const ids = new Map();
  let records = 0;
  let worktree = 0;
  let lowConf = 0;
  let largest = { path: null, size: 0 };
  for (const p of walk(base)) {
    if (!p.endsWith(".md")) continue;
    const r = rel(root, p);
    const text = readText(p, "");
    const { data } = parseFm(text);
    if (r.includes("/devlog/") || r.includes("/incidents/") || r.includes("/decisions/")) records++;
    if (data.id) {
      if (ids.has(data.id)) problems.push(`重复 id：${data.id}（${ids.get(data.id)} 与 ${r}）`);
      ids.set(data.id, r);
    }
    if (String(data.describes || "").startsWith("worktree:") || String(data.source) === "auto" && !data.commits?.length) worktree++;
    if (data.confidence === "low") lowConf++;
    const size = fs.statSync(p).size;
    if (size > largest.size) largest = { path: r, size };
  }
  stats.records = records;
  stats.worktreeRecords = worktree;
  stats.lowConfidence = lowConf;
  stats.largest = largest;

  const size = walk(base).reduce((n, p) => {
    try { return n + fs.statSync(p).size; } catch { return n; }
  }, 0);
  stats.archiveBytes = size;
  if (size > 1.5 * 1024 * 1024) warnings.push(`档案 ${bytes(size)} 超过 1.5 MB 预算`);

  const totalLogs = walk(path.join(base, "devlog")).length;
  if (totalLogs > 60) warnings.push(`devlog ${totalLogs} 条，建议整理旧记录`);

  // unrecovered commits (recent)
  const recent = gitOut(["log", "-50", "--format=%H"], { cwd: root, allowFail: true }).split("\n").filter(Boolean);
  let unrecovered = 0;
  for (const sha of recent) {
    const msg = gitOut(["show", "-s", "--format=%B", sha], { cwd: root, allowFail: true });
    if (!/^PMM-Record:/m.test(msg) && !/^PMM-Skip:/m.test(msg)) unrecovered++;
  }
  stats.unrecoveredCommits = unrecovered;
  if (unrecovered > 5) warnings.push(`最近 50 个提交中 ${unrecovered} 个没有档案（可 pmm backfill）`);

  // state/cache hygiene
  const cache = path.join(base, "cache", "index.json");
  if (!exists(cache)) warnings.push("索引缺失（pmm index 可重建）");
  const lock = path.join(base, ".lock");
  if (exists(lock)) warnings.push("存在 .pmm/.lock");

  const report = { at: nowIso(), root, stats, problems, warnings };
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else if (!opts.quiet) {
    log(`${c.bold("pmm audit")} ${root}`);
    log(`  文件扫描 ${scanned} · 记录 ${records} · 档案 ${bytes(size)} · 最大 ${largest.path} ${bytes(largest.size)}`);
    log(`  worktree 档案 ${worktree} · 低置信 ${lowConf} · 无档案提交 ${unrecovered}`);
    if (problems.length) for (const p of problems.slice(0, 20)) bad(p);
    if (warnings.length) for (const w of warnings.slice(0, 20)) warn(w);
    if (!problems.length && !warnings.length) ok("audit 通过");
  }
  return problems.length ? 1 : 0;
}

function parseFm(text) {
  if (!text.startsWith("---\n")) return { data: {} };
  const end = text.indexOf("\n---", 4);
  if (end === -1) return { data: {} };
  const data = {};
  for (const line of text.slice(4, end).split("\n")) {
    const m = line.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith("[") && v.endsWith("]")) v = v.slice(1, -1).split(",").map((s) => s.trim()).filter(Boolean);
    else v = v.replace(/^"|"$/g, "");
    data[m[1]] = v;
  }
  return { data };
}
