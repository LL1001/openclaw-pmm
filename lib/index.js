// pmm/lib/index.js — derived search index (never committed)
import fs from "node:fs";
import path from "node:path";
import { pmmDir, walk, rel, readText, writeJSON, readJSON, parseFrontMatter, h1 } from "./core.js";

const TYPES = new Set(["devlog", "adr", "incident"]);

export function indexPath(root) {
  return path.join(pmmDir(root), "cache", "index.json");
}

export function buildIndex(root) {
  const base = pmmDir(root);
  const files = walk(base).filter((p) => p.endsWith(".md"));
  const entries = [];
  const byCommit = {};

  for (const abs of files) {
    const r = rel(root, abs);
    const text = readText(abs) ?? "";
    const { data, body } = parseFrontMatter(text);
    const name = path.basename(abs);
    if (!data.id && !TYPES.has(data.type) && !/\.md$/.test(name)) continue;

    const headings = [...body.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim());
    const tags = Array.isArray(data.tags) ? data.tags.map(String) : [];
    const commits = Array.isArray(data.commits) ? data.commits.map(String) : [];
    const title = h1(body) || data.title || name;
    const firstPara =
      body
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .find((s) => s && !s.startsWith("#") && !s.startsWith(">") && !s.startsWith("|")) || "";

    const entry = {
      path: r,
      type: data.type || guessType(r),
      id: data.id || null,
      title,
      tags,
      commits,
      commit_before: data.commit_before || null,
      commit_after: data.commit_after || null,
      date: data.date || null,
      confidence: data.confidence || null,
      summary: firstPara.slice(0, 240),
      headings,
      size: Buffer.byteLength(text, "utf8"),
    };
    entries.push(entry);
    for (const sha of commits) {
      if (!sha || sha === "pending") continue;
      (byCommit[sha] ||= []).push(r);
    }
  }

  const idx = {
    version: 1,
    generatedAt: new Date().toISOString(),
    root,
    count: entries.length,
    entries,
    byCommit,
  };
  writeJSON(indexPath(root), idx);
  return idx;
}

function guessType(p) {
  if (p.includes("/devlog/")) return "devlog";
  if (p.includes("/decisions/")) return "adr";
  if (p.includes("/incidents/")) return "incident";
  if (p.endsWith("status.md")) return "status";
  return "doc";
}

export function loadIndex(root) {
  return readJSON(indexPath(root), null);
}

export function ensureIndex(root) {
  const idx = loadIndex(root);
  if (!idx) return buildIndex(root);
  return idx;
}

export function searchIndex(idx, query, { type, limit = 20 } = {}) {
  const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const scored = [];
  for (const e of idx.entries) {
    if (type && e.type !== type) continue;
    let score = 0;
    const hay = [e.path, e.title, e.summary, ...(e.headings || []), ...(e.tags || [])].join(" ").toLowerCase();
    for (const t of terms) {
      if (!hay.includes(t)) continue;
      score += 3;
      if (e.title.toLowerCase().includes(t)) score += 5;
      if (e.path.toLowerCase().includes(t)) score += 2;
      if ((e.tags || []).some((x) => String(x).toLowerCase().includes(t))) score += 2;
    }
    if (score > 0) scored.push({ e, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function archiveSize(root) {
  let total = 0;
  for (const p of walk(pmmDir(root))) {
    try {
      total += fs.statSync(p).size;
    } catch {
      /* ignore */
    }
  }
  return total;
}
