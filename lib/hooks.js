// pmm/lib/hooks.js — install/remove git hooks without clobbering existing ones
import fs from "node:fs";
import path from "node:path";
import { ensureDir, exists, readText, writeText, c, ok, warn, info } from "./core.js";

const HOOKS = [
  { name: "pre-commit", args: false },
  { name: "commit-msg", args: true },
  { name: "post-commit", args: false },
  { name: "post-checkout", args: true },
  { name: "post-merge", args: true },
  { name: "post-rewrite", args: true },
];

const BEGIN = "# >>> pmm v1 >>>";
const END = "# <<< pmm v1 <<<";

export function hooksDir(root) {
  return path.join(root, ".git", "hooks");
}

function blockFor(name, cli, forward) {
  const fwd = forward ? ' "$@"' : "";
  return [
    BEGIN,
    `PMM_CLI=${shellQuote(cli)}`,
    `if [ -x "$PMM_CLI" ]; then`,
    `  "$PMM_CLI" hook ${name}${fwd} || exit $?`,
    `elif command -v pmm >/dev/null 2>&1; then`,
    `  pmm hook ${name}${fwd} || exit $?`,
    `fi`,
    END,
  ].join("\n");
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

export function installHooks(root, cli) {
  if (!exists(path.join(root, ".git"))) {
    warn("不是 Git 仓库，跳过 hooks 安装（pmm init --no-git）");
    return [];
  }
  ensureDir(hooksDir(root));
  const installed = [];
  for (const h of HOOKS) {
    const file = path.join(hooksDir(root), h.name);
    const block = blockFor(h.name, cli, h.args);
    let content = readText(file, null);

    if (content === null) {
      content = `#!/bin/sh\n${block}\n`;
    } else if (content.includes(BEGIN) && content.includes(END)) {
      const re = new RegExp(`${escapeRe(BEGIN)}[\\s\\S]*?${escapeRe(END)}`);
      content = content.replace(re, block);
    } else {
      if (!content.startsWith("#!")) content = "#!/bin/sh\n" + content;
      content = content.replace(/\s*$/, "\n\n") + block + "\n";
    }
    writeText(file, content);
    try {
      fs.chmodSync(file, 0o755);
    } catch {
      /* ignore */
    }
    installed.push(h.name);
  }
  return installed;
}

export function uninstallHooks(root) {
  const removed = [];
  for (const h of HOOKS) {
    const file = path.join(hooksDir(root), h.name);
    const content = readText(file, null);
    if (content === null || !content.includes(BEGIN)) continue;
    const re = new RegExp(`\\n?${escapeRe(BEGIN)}[\\s\\S]*?${escapeRe(END)}\\n?`, "g");
    const next = content.replace(re, "\n").trim();
    if (next === "#!/bin/sh" || next === "" || next === "#!/bin/sh\n") {
      fs.unlinkSync(file);
    } else {
      writeText(file, next.endsWith("\n") ? next : next + "\n");
      try {
        fs.chmodSync(file, 0o755);
      } catch {
        /* ignore */
      }
    }
    removed.push(h.name);
  }
  return removed;
}

export function hookStatus(root) {
  if (!exists(path.join(root, ".git"))) return { git: false, hooks: {} };
  const out = {};
  for (const h of HOOKS) {
    const file = path.join(hooksDir(root), h.name);
    const content = readText(file, null);
    out[h.name] = Boolean(content && content.includes(BEGIN));
  }
  return { git: true, hooks: out };
}

export function printHookStatus(root) {
  const st = hookStatus(root);
  if (!st.git) {
    warn("当前目录不是 Git 仓库");
    return;
  }
  for (const [name, installed] of Object.entries(st.hooks)) {
    console.log(`${installed ? c.green("✓") : c.yellow("!")} ${name}`);
  }
  const missing = Object.values(st.hooks).filter((x) => !x).length;
  if (missing) info(`有 ${missing} 个 hook 未安装：pmm hooks install`);
}

export function explainHookFailure(name, code) {
  if (code === 0) return;
  console.error(`${c.red("pmm:")} ${name} 检查未通过（exit ${code}）`);
  if (name === "pre-commit") {
    console.error("  - 密钥扫描命中：删除该行，或在行尾加 `pmm:allow-secret`");
    console.error("  - 严格模式要求档案随代码一起提交：pmm commit");
  }
  if (name === "commit-msg") {
    console.error("  提交信息中的 PMM-Record 指向的文件不存在于本次提交");
  }
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
