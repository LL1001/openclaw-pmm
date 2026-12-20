// pmm/lib/infra.js — global infrastructure & remote-connection memory
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  c, log, ok, warn, info, die, run, exists, readText, writeText, readJSON, writeJSON,
  ensureDir, nowIso, section,
} from "./core.js";

const HOME = () => process.env.PMM_HOME || path.join(os.homedir(), ".pmm");
const SERVERS = () => path.join(HOME(), "servers.json");
const SERVERS_MD = () => path.join(HOME(), "SERVERS.md");

export function loadServers() {
  return readJSON(SERVERS(), { version: 1, servers: {} });
}

export function saveServers(db) {
  ensureDir(HOME());
  writeJSON(SERVERS(), db);
  syncServersMd(db);
}

/* ---------------- ssh config ---------------- */

export function sshConfigPath() {
  return path.join(os.homedir(), ".ssh", "config");
}

export function parseSshConfig() {
  const text = readText(sshConfigPath(), "") || "";
  const hosts = {};
  let cur = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(\w+)\s+(.+)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === "host") {
      const aliases = val.split(/\s+/).filter(Boolean);
      for (const a of aliases) {
        if (a.includes("*") || a.includes("?")) continue;
        cur = a;
        hosts[cur] = hosts[cur] || {};
      }
      continue;
    }
    if (!cur) continue;
    if (key === "hostname") hosts[cur].host = val;
    if (key === "user") hosts[cur].user = val;
    if (key === "port") hosts[cur].port = Number(val);
    if (key === "proxyjump") hosts[cur].jump = val;
    if (key === "identityfile") hosts[cur].identityFile = val;
  }
  return hosts;
}

export function ensureSshHost(server) {
  if (!server?.alias || !server.host) return { changed: false };
  const cfg = parseSshConfig();
  if (cfg[server.alias]) return { changed: false, existing: cfg[server.alias] };
  const p = sshConfigPath();
  ensureDir(path.dirname(p));
  if (exists(p)) {
    const ts = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    try { fs.copyFileSync(p, `${p}.bak-${ts}`); } catch { /* ignore */ }
  }
  const block = [
    "",
    "# >>> pmm managed >>>",
    `Host ${server.alias}`,
    `  HostName ${server.host}`,
    server.user ? `  User ${server.user}` : null,
    server.port && server.port !== 22 ? `  Port ${server.port}` : null,
    server.jump ? `  ProxyJump ${server.jump}` : null,
    "# <<< pmm managed <<<",
    "",
  ].filter(Boolean).join("\n");
  const prev = readText(p, "") || "";
  writeText(p, prev.replace(/\s*$/, "\n") + block);
  try { fs.chmodSync(p, 0o600); } catch { /* ignore */ }
  return { changed: true };
}

/* ---------------- command building ---------------- */

export function sshTarget(server) {
  if (server.local) return null;
  return server.alias || `${server.user ? server.user + "@" : ""}${server.host}`;
}

export function sshCommand(server) {
  if (server.local) return "local";
  const parts = ["ssh"];
  if (server.jump) parts.push("-J", server.jump);
  if (!server.alias && server.port && server.port !== 22) parts.push("-p", String(server.port));
  parts.push(sshTarget(server));
  return parts.join(" ");
}

export function authLabel(server) {
  if (server.local) return "本机";
  const a = String(server.auth || "");
  if (a.startsWith("passwordFile:")) return `口令文件 ${a.slice("passwordFile:".length)}（取冒号后部分）`;
  if (a.startsWith("key:")) return `密钥 ${a.slice("key:".length)}`;
  return "默认密钥 / 交互";
}

function passFile(server) {
  const a = String(server.auth || "");
  return a.startsWith("passwordFile:") ? a.slice("passwordFile:".length) : null;
}

function extractPassword(file) {
  const raw = readText(file, "");
  if (!raw) return null;
  const line = raw.split("\n").find((l) => l.trim()) || "";
  const v = line.includes(":") ? line.slice(line.indexOf(":") + 1) : line;
  return v.trim() || null;
}

/* ---------------- verify ---------------- */

export function verifyServer(name, opts = {}) {
  const db = loadServers();
  const s = db.servers[name];
  if (!s) die(`未知服务器：${name}`);
  if (s.local) {
    s.status = "verified";
    s.verifiedAt = nowIso();
    s.lastError = null;
    saveServers(db);
    ok(`${name}: 本机（无需 SSH）`);
    return 0;
  }

  const target = sshTarget(s);
  const common = ["-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=8"];
  if (s.jump) common.push("-J", s.jump);
  if (s.port && s.port !== 22) common.push("-p", String(s.port));
  common.push(target, "true");

  let res;
  const pf = passFile(s);
  if (pf && exists(pf)) {
    const pw = extractPassword(pf);
    if (!pw) die(`口令文件无法解析：${pf}`);
    const tmp = path.join(os.tmpdir(), `.pmm-ssh-${process.pid}-${Date.now()}`);
    try {
      fs.writeFileSync(tmp, pw + "\n", { mode: 0o600 });
      res = run("sshpass", ["-f", tmp, "ssh", ...common], { timeout: 20000 });
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    }
  } else {
    res = run("ssh", ["-o", "BatchMode=yes", ...common], { timeout: 20000 });
  }

  if (res.status === 0) {
    s.status = "verified";
    s.verifiedAt = nowIso();
    s.lastError = null;
    if (opts.writeSshConfig !== false) ensureSshHost(s);
    ok(`${name}: 已验证（${target}）`);
  } else {
    s.status = "unknown";
    s.verifiedAt = nowIso();
    s.lastError = (res.stderr || res.stdout || "connection failed").split("\n").filter(Boolean).slice(-2).join(" | ").slice(0, 300);
    warn(`${name}: 未验证 — ${s.lastError}`);
  }
  saveServers(db);
  return res.status === 0 ? 0 : 1;
}

/* ---------------- project server table ---------------- */

export function projectServers(envMd) {
  const body = section(envMd, "服务器", "连接", "server", "connection", "ssh");
  if (!body) return [];
  const rows = body.split("\n").filter((l) => l.trim().startsWith("|"));
  if (rows.length < 2) return [];
  const headers = rows[0].split("|").slice(1, -1).map((s) => s.trim().toLowerCase());
  const out = [];
  for (const line of rows.slice(2)) {
    const cells = line.split("|").slice(1, -1).map((s) => s.trim());
    if (!cells.length) continue;
    const get = (names) => {
      for (const n of names) {
        const i = headers.findIndex((h) => h.includes(n));
        if (i >= 0) return cells[i] || "";
      }
      return "";
    };
    const name = get(["名称", "name", "主机"]).replace(/`/g, "");
    if (!name) continue;
    out.push({
      name,
      ssh: get(["ssh", "别名", "地址"]).replace(/`/g, ""),
      user: get(["用户", "user"]).replace(/`/g, ""),
      port: get(["端口", "port"]).replace(/`/g, ""),
      jump: get(["跳板", "jump"]).replace(/`/g, ""),
      deploy: get(["部署", "目录", "deploy"]).replace(/`/g, ""),
      status: get(["状态", "status"]),
    });
  }
  return out;
}

function resolveServer(row) {
  const db = loadServers();
  const s = db.servers[row.name];
  const placeholder = /^(—|-|–|n\/a|none)$/i;
  // A common label (e.g. "prod") is not enough to substitute another project's endpoint.
  const specified = v => v && !placeholder.test(v);
  const conflict = s && (
    (specified(row.ssh) && ![s.host, s.alias].includes(row.ssh) && !(s.local && /^(local|localhost|本机)$/i.test(row.ssh))) ||
    (specified(row.port) && Number(row.port) !== (s.port || 22)) ||
    (specified(row.user) && row.user !== s.user) ||
    (specified(row.jump) && row.jump !== s.jump)
  );
  if (s && !conflict) return { ...s, deploy: row.deploy };
  const local = /^(local|localhost|本机)$/i.test(row.ssh) || /^(local|本机)$/i.test(row.name);
  return {
    name: row.name,
    host: row.ssh,
    user: row.user,
    port: placeholder.test(row.port) ? 22 : Number(row.port) || 22,
    jump: placeholder.test(row.jump) ? null : row.jump || null,
    deploy: row.deploy,
    local,
    status:
      !conflict && /verified|已验证/i.test(row.status) && !/not verified|unverified|demo only|示例/i.test(row.status)
        ? "verified"
        : "unknown",
    verifiedAt: null,
  };
}

export function renderServersForContext(envMd) {
  const rows = projectServers(envMd);
  if (!rows.length) return "";
  const lines = [];
  for (const row of rows) {
    const s = resolveServer(row);
    const target = s.local ? "本机" : sshCommand(s);
    const deploy = s.deploy ? ` · 部署目录 \`${s.deploy}\`` : "";
    const status = s.status === "verified" ? `已验证${s.verifiedAt ? " " + String(s.verifiedAt).slice(0, 16) : ""}` : "状态未知";
    const auth = s.local ? "" : ` · 认证：${authLabel(s)}`;
    lines.push(`- **${row.name}**：\`${target}\`${deploy} · ${status}${auth}`);
  }
  return lines.join("\n");
}

export function snapshotConnections(root, outputRoot = root) {
  const env = readText(path.join(root, ".pmm", "environment.md"), "") || "";
  const rows = projectServers(env);
  if (!rows.length) return null;
  const dir = path.join(outputRoot, ".pmm", "handoff");
  ensureDir(dir);
  const lines = [
    "# 连接说明（备份快照）",
    "",
    `生成：${nowIso()}`,
    "",
    "> 只含主机、用户、端口、跳板与目录；不含口令/私钥。",
    "",
    "| 名称 | 命令 | 主机 | 用户 | 端口 | 跳板 | 部署目录 | 状态 |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const s = resolveServer(row);
    lines.push(`| ${row.name} | \`${s.local ? "本机" : sshCommand(s)}\` | ${s.host || "-"} | ${s.user || "-"} | ${s.local ? "-" : s.port || 22} | ${s.jump || "-"} | ${s.deploy || "-"} | ${s.status} |`);
  }
  const file = path.join(dir, "connections.md");
  writeText(file, lines.join("\n") + "\n");
  return file;
}

/* ---------------- markdown ---------------- */

export function syncServersMd(db = loadServers()) {
  const lines = [
    "# 基础设施概览（PMM）",
    "",
    `更新：${nowIso()}`,
    "",
    "| 名称 | 用途 | 命令 | 跳板 | 验证 | 说明 |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  for (const s of Object.values(db.servers || {})) {
    const cmd = s.local ? "本机" : sshCommand(s);
    const v = s.status === "verified" ? `已验证 ${String(s.verifiedAt || "").slice(0, 16)}` : "未知";
    lines.push(`| ${s.name} | ${s.purpose || "-"} | \`${cmd}\` | ${s.jump || "-"} | ${v} | ${s.notes || "-"} |`);
  }
  const p = SERVERS_MD();
  ensureDir(path.dirname(p));
  writeText(p, lines.join("\n") + "\n");
  return p;
}

/* ---------------- CLI ---------------- */

export function cmdInfra(opts) {
  const sub = opts._[0] || "list";
  const db = loadServers();

  if (sub === "list") {
    if (opts.json) {
      console.log(JSON.stringify(db, null, 2));
      return 0;
    }
    console.log(`${c.bold("infra")}  ${SERVERS()}`);
    for (const s of Object.values(db.servers || {})) {
      const v = s.status === "verified" ? c.green("✓") : c.yellow("?");
      console.log(`${v} ${s.name.padEnd(12)} ${s.local ? "本机" : sshCommand(s)}`);
      if (s.purpose) console.log(`  ${c.dim(s.purpose)}${s.deploy ? c.dim(" · " + s.deploy) : ""}`);
    }
    return 0;
  }

  if (sub === "show") {
    const name = opts._[1];
    const s = db.servers[name];
    if (!s) die(`未知服务器：${name}`);
    console.log(`${s.name}: ${s.local ? "本机" : sshCommand(s)}`);
    if (!s.local) console.log(`  认证：${authLabel(s)}`);
    console.log(`  状态：${s.status || "unknown"}${s.verifiedAt ? " · " + s.verifiedAt : ""}`);
    if (s.deploy) console.log(`  部署：${s.deploy}`);
    if (s.notes) console.log(`  说明：${s.notes}`);
    return 0;
  }

  if (sub === "add" || sub === "set") {
    const name = opts._[1];
    if (!name) die("用法：pmm infra add <name> --host <ip> --user <u> --port <p> [--jump <alias>] [--alias <ssh别名>] [--deploy <dir>] [--purpose <text>] [--auth-file <path>]");
    const s = db.servers[name] || { name };
    if (opts.host) s.host = opts.host;
    if (opts.user) s.user = opts.user;
    if (opts.port) s.port = Number(opts.port);
    if (opts.jump !== undefined) s.jump = opts.jump || null;
    if (opts.alias !== undefined) s.alias = opts.alias || null;
    if (opts.deploy) s.deploy = opts.deploy;
    if (opts.purpose) s.purpose = opts.purpose;
    if (opts.authFile) s.auth = `passwordFile:${opts.authFile}`;
    if (opts.local) s.local = true;
    s.status = s.status || "unknown";
    db.servers[name] = s;
    saveServers(db);
    const cfg = ensureSshHost(s);
    ok(`已保存 ${name}${cfg.changed ? "（已写入 ~/.ssh/config）" : ""}`);
    console.log(`  ${s.local ? "本机" : sshCommand(s)}`);
    return 0;
  }

  if (sub === "verify") {
    const names = opts._.slice(1);
    const targets = names.length ? names : Object.keys(db.servers || {});
    let failed = 0;
    for (const n of targets) if (verifyServer(n, opts)) failed++;
    return failed ? 1 : 0;
  }

  if (sub === "sync") {
    const p = syncServersMd(db);
    ok(`已生成 ${p}`);
    return 0;
  }

  die(`未知子命令：infra ${sub}`);
}
