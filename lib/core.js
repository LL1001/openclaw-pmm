// pmm/lib/core.js — shared utilities (zero dependencies)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const VERSION = "1.0.0";
export const PMM_MARK = "pmm";

/* ---------------- shell ---------------- */

export function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: opts.env || process.env,
    input: opts.input,
    timeout: opts.timeout,
    killSignal: "SIGKILL",
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    error: res.error,
  };
}

export function git(args, opts = {}) {
  const res = run("git", args, opts);
  if (res.status !== 0 && !opts.allowFail) {
    const msg = (res.stderr || res.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed${msg ? `: ${msg}` : ""}`);
  }
  return res;
}

export function gitOut(args, opts = {}) {
  return git(args, opts).stdout.trim();
}

/* ---------------- filesystem ---------------- */

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

export function readText(p, fallback = null) {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return fallback;
  }
}

export function writeText(p, content, { overwrite = true } = {}) {
  ensureDir(path.dirname(p));
  if (!overwrite && fs.existsSync(p)) return false;
  fs.writeFileSync(p, content, "utf8");
  return true;
}

export function readJSON(p, fallback = null) {
  const t = readText(p);
  if (t === null) return fallback;
  try {
    return JSON.parse(t);
  } catch {
    return fallback;
  }
}

export function writeJSON(p, obj) {
  writeText(p, JSON.stringify(obj, null, 2) + "\n");
}

export function exists(p) {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
}

export function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function walk(dir, out = [], skip = new Set([".git", "node_modules", "evidence", "cache", "state"])) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (skip.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out, skip);
    else if (e.isFile()) out.push(p);
  }
  return out;
}

export function rel(root, p) {
  return path.relative(root, p).split(path.sep).join("/");
}

export function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/* ---------------- project root ---------------- */

export function checkMemoryPaths(root) {
  // Do not write a project's memory through another project's symlinks.
  for (const name of ["", "config.json", "devlog", "incidents", "decisions", "state", "cache", "handoff"]) {
    const location = path.join(pmmDir(root), name);
    if (fs.lstatSync(location, { throwIfNoEntry: false })?.isSymbolicLink()) {
      die("项目档案不能链接到其他路径：" + location);
    }
  }
}

export function findRoot(start = process.cwd()) {
  // Stop at the nearest repository, including an uninitialized nested clone.
  let cur = fs.realpathSync(start);
  const pinned = process.env.PMM_ROOT && fs.realpathSync(process.env.PMM_ROOT);
  for (;;) {
    if (exists(path.join(cur, ".git")) || exists(configPath(cur))) {
      if (pinned && pinned !== cur) die("PMM_ROOT 与当前项目不一致");
      checkMemoryPaths(cur);
      return cur;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return fs.realpathSync(start);
}

export function pmmDir(root) {
  return path.join(root, ".pmm");
}

export function configPath(root) {
  return path.join(root, ".pmm", "config.json");
}

export function loadConfig(root) {
  return readJSON(configPath(root), null);
}

export function requireConfig(root) {
  const cfg = loadConfig(root);
  if (!cfg) die("未找到 .pmm/ 配置。先运行：pmm init");
  return cfg;
}

/* ---------------- time ---------------- */

const TZ = process.env.PMM_TZ || "Asia/Shanghai";

export function nowIso(date = new Date()) {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  // sv-SE gives YYYY-MM-DD HH:mm:ss
  const base = fmt.format(date).replace(" ", "T");
  const offset = tzOffset(date, TZ);
  return `${base}${offset}`;
}

function tzOffset(date, timeZone) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "longOffset",
  });
  const part = dtf.formatToParts(date).find((p) => p.type === "timeZoneName");
  const name = part?.value || "GMT+08:00";
  const m = name.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  if (!m) return "+00:00";
  return `${m[1]}${m[2]}:${m[3] || "00"}`;
}

export function stampForFile(date = new Date()) {
  const iso = nowIso(date); // 2026-10-23T15:40:00+08:00
  return iso.slice(0, 10) + "-" + iso.slice(11, 16).replace(":", "");
}

export function today() {
  return nowIso().slice(0, 10);
}

/* ---------------- front matter (YAML subset) ---------------- */

export function parseFrontMatter(text) {
  const src = String(text ?? "");
  if (!src.startsWith("---\n") && !src.startsWith("---\r\n")) {
    return { data: {}, body: src };
  }
  const lines = src.split(/\r?\n/);
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return { data: {}, body: src };
  const data = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = line.match(/^([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (!m) continue;
    data[m[1]] = parseScalar(m[2]);
  }
  return { data, body: lines.slice(end + 1).join("\n") };
}

function parseScalar(raw) {
  const v = raw.trim();
  if (v === "" || v === "null" || v === "~") return null;
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^\[.*\]$/.test(v)) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTop(inner).map((x) => unquote(x.trim()));
  }
  if (/^-?\d+$/.test(v)) return Number(v);
  return unquote(v);
}

function splitTop(s) {
  const out = [];
  let cur = "";
  let q = null;
  for (const ch of s) {
    if (q) {
      cur += ch;
      if (ch === q) q = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
      continue;
    }
    if (ch === ",") {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function unquote(v) {
  if (
    (v.startsWith('"') && v.endsWith('"') && v.length >= 2) ||
    (v.startsWith("'") && v.endsWith("'") && v.length >= 2)
  ) {
    const inner = v.slice(1, -1);
    if (v[0] === '"') {
      try {
        return JSON.parse(v);
      } catch {
        return inner;
      }
    }
    return inner;
  }
  return v;
}

export function stringifyFrontMatter(data, body = "") {
  const lines = ["---"];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined) continue;
    if (v === null) lines.push(`${k}: null`);
    else if (Array.isArray(v)) lines.push(`${k}: [${v.map(fmtScalar).join(", ")}]`);
    else if (typeof v === "boolean" || typeof v === "number") lines.push(`${k}: ${v}`);
    else lines.push(`${k}: ${fmtScalar(String(v))}`);
  }
  lines.push("---", "");
  return lines.join("\n") + body.replace(/^\n+/, "");
}

function fmtScalar(v) {
  if (/^[A-Za-z0-9_./@+-]+$/.test(v) && !/^(true|false|null|~)$/i.test(v)) return v;
  if (/^-?\d+$/.test(v)) return v;
  return JSON.stringify(v);
}

/* ---------------- misc ---------------- */

export function slugify(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "item";
}

export function cap(text, n) {
  const s = String(text ?? "").trim();
  if (s.length <= n) return s;
  return s.slice(0, Math.max(0, n - 20)).trimEnd() + "\n…（已截断）";
}

export function h1(text) {
  const m = String(text || "").match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

export function section(text, ...names) {
  const lines = String(text || "").split(/\r?\n/);
  const wanted = names.map((n) => n.toLowerCase());
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+(.+)$/);
    if (!m) continue;
    const title = m[2].trim().toLowerCase();
    if (wanted.some((w) => title.includes(w))) {
      start = i + 1;
      level = m[1].length;
      break;
    }
  }
  if (start === -1) return "";
  const out = [];
  for (let i = start; i < lines.length; i++) {
    const m = lines[i].match(/^(#{1,6})\s+/);
    if (m && m[1].length <= level) break;
    out.push(lines[i]);
  }
  return out.join("\n").trim();
}

export function die(msg, code = 1) {
  const e = new Error(msg);
  e.pmmExit = code;
  throw e;
}

/* ---------------- output ---------------- */

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = {
  bold: paint("1"),
  dim: paint("2"),
  red: paint("31"),
  green: paint("32"),
  yellow: paint("33"),
  blue: paint("34"),
  cyan: paint("36"),
};

export function log(...a) {
  console.log(...a);
}
export function ok(msg) {
  console.log(`${c.green("✓")} ${msg}`);
}
export function warn(msg) {
  console.error(`${c.yellow("!")} ${msg}`);
}
export function bad(msg) {
  console.error(`${c.red("✗")} ${msg}`);
}
export function info(msg) {
  console.log(`${c.blue("·")} ${msg}`);
}

export function homeDir() {
  return process.env.PMM_REGISTRY
    ? path.dirname(path.resolve(process.env.PMM_REGISTRY))
    : path.join(os.homedir(), ".pmm");
}

export function registryPath() {
  return process.env.PMM_REGISTRY || path.join(homeDir(), "registry.json");
}

export function readRegistry() {
  return readJSON(registryPath(), { version: 1, projects: {} });
}

export function saveRegistry(reg) {
  writeJSON(registryPath(), reg);
}
