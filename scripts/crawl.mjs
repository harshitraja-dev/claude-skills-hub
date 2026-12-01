#!/usr/bin/env node
// Crawls GitHub for open-source Claude skills, plugins and plugin marketplaces,
// and writes site/data/catalog.json. Star history is kept in data/history.json
// so "trending" can be computed as the 7-day star gain.
//
// Env:
//   GH_SEARCH_TOKEN | GITHUB_TOKEN | GH_TOKEN   token (code search needs one)
//   MAX_PAGES        pages per code-search query (default 10, max 10)
//   MAX_SKILLS_PER_REPO  default 40
//   DRY_RUN=1        print counts, write nothing

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { categorize } from "./categories.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG = path.join(ROOT, "site", "data", "catalog.json");
const HISTORY = path.join(ROOT, "data", "history.json");

const TOKEN = process.env.GH_SEARCH_TOKEN || process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!TOKEN) {
  console.error("Set GH_SEARCH_TOKEN, GITHUB_TOKEN or GH_TOKEN (e.g. GH_TOKEN=$(gh auth token)).");
  process.exit(1);
}
const MAX_PAGES = Math.min(Number(process.env.MAX_PAGES || 10), 10);
const MAX_SKILLS_PER_REPO = Number(process.env.MAX_SKILLS_PER_REPO || 40);
const HISTORY_DAYS = 35;
const today = new Date().toISOString().slice(0, 10);

// Code search caps every query at 1000 results, so SKILL.md is split by file size.
const SIZE_BUCKETS = ["0..700", "701..1200", "1201..2000", "2001..3500", "3501..6000", "6001..12000", "12001..400000"];
const CODE_QUERIES = [
  ...SIZE_BUCKETS.map((s) => ({ kind: "skill", q: `filename:SKILL.md size:${s}` })),
  { kind: "plugin", q: "filename:plugin.json path:.claude-plugin" },
  { kind: "marketplace", q: "filename:marketplace.json path:.claude-plugin" },
];
// Repo searches (sorted by stars) catch the popular repos that code search's
// 1000-result cap would otherwise miss.
const REPO_QUERIES = [
  ...["claude-skills", "claude-skill", "agent-skills", "claude-code-plugin", "claude-code-plugins", "claude-plugins", "claude-code-skills"].map((t) => `topic:${t}`),
  "claude skills in:name,description", "agent skills claude in:name,description,readme",
  "claude code plugin in:name,description", "claude plugin marketplace in:name,description,readme",
];
const MIN_STARS = Number(process.env.MIN_STARS ?? 1);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function gh(url, init = {}, attempt = 0) {
  const res = await fetch(url.startsWith("http") ? url : `https://api.github.com${url}`, {
    signal: AbortSignal.timeout(30_000),
    ...init,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "claude-skills-hub-crawler",
      ...init.headers,
    },
  });
  if ((res.status === 403 || res.status === 429) && attempt < 6) {
    const retryAfter = Number(res.headers.get("retry-after"));
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const wait = retryAfter ? retryAfter * 1000 : reset ? Math.max(reset * 1000 - Date.now(), 1000) + 1000 : 60_000;
    log(`rate limited (${res.status}), waiting ${Math.round(wait / 1000)}s`);
    await sleep(Math.min(wait, 5 * 60_000));
    return gh(url, init, attempt + 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${url}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

// ---------- 1. discovery ----------
const found = new Map(); // full_name -> { skill:Set, plugin:Set, marketplace:Set, topic:boolean }
const entry = (full) => {
  if (!found.has(full)) found.set(full, { skill: new Set(), plugin: new Set(), marketplace: new Set(), topic: false });
  return found.get(full);
};

for (const { kind, q } of CODE_QUERIES) {
  for (let page = 1; page <= MAX_PAGES; page++) {
    let data;
    try {
      data = await gh(`/search/code?q=${encodeURIComponent(q)}&per_page=100&page=${page}`);
    } catch (e) {
      log(`code search failed for "${q}" p${page}: ${e.message}`);
      break;
    }
    for (const it of data.items) entry(it.repository.full_name)[kind].add(it.path);
    log(`[${kind}] "${q}" p${page}: ${data.items.length} (total ${data.total_count})`);
    await sleep(6500); // code search allows 10 requests/minute
    if (data.items.length < 100 || page * 100 >= data.total_count) break;
  }
}

for (const q of REPO_QUERIES) {
  for (let page = 1; page <= 5; page++) {
    let data;
    try {
      data = await gh(`/search/repositories?q=${encodeURIComponent(`${q} stars:>=${Math.max(MIN_STARS, 1)}`)}&sort=stars&per_page=100&page=${page}`);
    } catch (e) {
      log(`repo search failed for "${q}": ${e.message}`);
      break;
    }
    for (const r of data.items) entry(r.full_name).topic = true;
    log(`[repos] "${q}" p${page}: ${data.items.length}`);
    await sleep(2100); // search allows 30 requests/minute
    if (data.items.length < 100) break;
  }
}
log(`discovered ${found.size} repos`);

// ---------- 2. repo metadata (GraphQL, 50 per request) ----------
const repos = {};
const names = [...found.keys()];
for (let i = 0; i < names.length; i += 50) {
  const batch = names.slice(i, i + 50);
  const fields = batch
    .map((full, j) => {
      const [owner, name] = full.split("/");
      return `r${j}: repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(name)}) {
        nameWithOwner url description stargazerCount isFork isArchived pushedAt createdAt
        licenseInfo { spdxId } defaultBranchRef { name }
        repositoryTopics(first: 20) { nodes { topic { name } } } }`;
    })
    .join("\n");
  let data;
  try {
    const res = await gh("/graphql", { method: "POST", body: JSON.stringify({ query: `{ ${fields} }` }) });
    data = res.data || {};
  } catch (e) {
    log(`graphql batch ${i} failed: ${e.message}`);
    continue;
  }
  for (const r of Object.values(data)) {
    if (!r) continue; // deleted / renamed / private
    repos[r.nameWithOwner] = {
      url: r.url,
      description: r.description || "",
      stars: r.stargazerCount,
      fork: r.isFork,
      archived: r.isArchived,
      pushedAt: r.pushedAt,
      createdAt: r.createdAt,
      license: r.licenseInfo?.spdxId || null,
      branch: r.defaultBranchRef?.name || "HEAD",
      topics: r.repositoryTopics.nodes.map((n) => n.topic.name),
      _found: found.get(r.nameWithOwner) || found.get(names.find((n) => n.toLowerCase() === r.nameWithOwner.toLowerCase())),
    };
  }
  log(`metadata ${Math.min(i + 50, names.length)}/${names.length}`);
}

// ---------- 3. open-source filter ----------
const dropped = { fork: 0, archived: 0, noLicense: 0, lowStars: 0 };
for (const [full, r] of Object.entries(repos)) {
  const reason = r.fork ? "fork" : r.archived ? "archived" : !r.license || ["NOASSERTION", "OTHER"].includes(r.license) ? "noLicense" : r.stars < MIN_STARS ? "lowStars" : null;
  if (reason || !r._found) {
    if (reason) dropped[reason]++;
    delete repos[full];
  }
}
log(`kept ${Object.keys(repos).length} open-source repos, dropped`, dropped);

// ---------- 4. read the actual skill / plugin files ----------
async function raw(full, branch, p) {
  const res = await fetch(`https://raw.githubusercontent.com/${full}/${branch}/${p.split("/").map(encodeURIComponent).join("/")}`, { signal: AbortSignal.timeout(20_000) });
  return res.ok ? res.text() : null;
}

function frontmatter(text) {
  const m = text?.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    let [, key, val] = kv;
    if (/^[>|][-+]?$/.test(val)) {
      const block = [];
      while (i + 1 < lines.length && /^(\s+|$)/.test(lines[i + 1]) && !/^[A-Za-z_-]+:/.test(lines[i + 1])) block.push(lines[++i].trim());
      val = block.join(val.startsWith("|") ? "\n" : " ").trim();
    }
    out[key] = val.replace(/^(["'])([\s\S]*)\1$/, "$2").trim();
  }
  return out;
}

async function pool(items, size, fn) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]).catch(() => null);
    }
  }));
  return results;
}

// Repos found by repo search have no file paths yet: list their tree once.
const TREE_LIMIT = Number(process.env.TREE_LIMIT || 300);
const needTree = Object.entries(repos)
  .filter(([, r]) => !r._found.skill.size && !r._found.plugin.size && !r._found.marketplace.size)
  .sort(([, a], [, b]) => b.stars - a.stars)
  .slice(0, TREE_LIMIT);
log(`listing file trees for ${needTree.length} repos`);
await pool(needTree, 6, async ([full, r]) => {
  const tree = await gh(`/repos/${full}/git/trees/${encodeURIComponent(r.branch)}?recursive=1`);
  for (const { path: p, type } of tree.tree || []) {
    if (type !== "blob") continue;
    if (/(^|\/)SKILL\.md$/.test(p)) r._found.skill.add(p);
    else if (/(^|\/)\.claude-plugin\/plugin\.json$/.test(p)) r._found.plugin.add(p);
    else if (/(^|\/)\.claude-plugin\/marketplace\.json$/.test(p)) r._found.marketplace.add(p);
  }
});

const jobs = [];
for (const [full, r] of Object.entries(repos)) {
  const f = r._found;
  [...f.skill].slice(0, MAX_SKILLS_PER_REPO).forEach((p) => jobs.push({ full, kind: "skill", p }));
  f.plugin.forEach((p) => jobs.push({ full, kind: "plugin", p }));
  f.marketplace.forEach((p) => jobs.push({ full, kind: "marketplace", p }));
}
log(`fetching ${jobs.length} files`);

const items = [];
const short = (s, n = 400) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");
const treeUrl = (full, branch, p) => `https://github.com/${full}/tree/${branch}/${p}`;

await pool(jobs, 12, async ({ full, kind, p }) => {
  const r = repos[full];
  const text = await raw(full, r.branch, p);
  if (!text) return;
  const dir = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
  if (kind === "skill") {
    const fm = frontmatter(text);
    const name = fm.name || dir.split("/").pop() || full.split("/")[1];
    if (!fm.description) return; // not a real Agent Skill
    items.push({ t: "skill", name, desc: short(fm.description), repo: full, path: dir, url: treeUrl(full, r.branch, dir) });
  } else {
    let json;
    try { json = JSON.parse(text); } catch { return; }
    const pluginRoot = dir.replace(/\/?\.claude-plugin$/, "");
    if (kind === "plugin") {
      items.push({ t: "plugin", name: json.name || full.split("/")[1], desc: short(json.description), repo: full, path: pluginRoot, url: treeUrl(full, r.branch, pluginRoot) });
    } else {
      const mName = json.name || full.split("/")[1];
      const plugins = Array.isArray(json.plugins) ? json.plugins : [];
      items.push({
        t: "marketplace", name: mName, desc: short(json.description || json.metadata?.description || r.description),
        repo: full, path: pluginRoot, url: r.url, plugins: plugins.length,
        install: `/plugin marketplace add ${full}`,
      });
      for (const pl of plugins) {
        if (!pl?.name) continue;
        items.push({
          t: "plugin", name: pl.name, desc: short(pl.description), repo: full,
          path: typeof pl.source === "string" ? pl.source.replace(/^\.\//, "") : "",
          url: typeof pl.source === "string" && pl.source.startsWith("./") ? treeUrl(full, r.branch, pl.source.slice(2)) : r.url,
          install: `/plugin marketplace add ${full}\n/plugin install ${pl.name}@${mName}`,
        });
      }
    }
  }
});

// Repos with nothing parsed get an entry only if they are tagged as skill/plugin repos
// (free-text repo search also returns big unrelated lists like "awesome").
const withItems = new Set(items.map((i) => i.repo));
for (const [full, r] of Object.entries(repos)) {
  if (withItems.has(full)) continue;
  if (!r.topics.some((t) => /claude|skill|agent|plugin/.test(t))) delete repos[full];
  else items.push({ t: "repo", name: full.split("/")[1], desc: short(r.description), repo: full, path: "", url: r.url });
}

// ---------- 5. dedupe vendored copies, categorize ----------
const byKey = new Map();
for (const it of items) {
  const key = it.t === "repo" ? `repo:${it.repo}` : `${it.t}:${it.name.toLowerCase()}:${it.desc.toLowerCase().slice(0, 120)}`;
  const prev = byKey.get(key);
  if (!prev) { byKey.set(key, { ...it, copies: 1 }); continue; }
  // same plugin listed in its own plugin.json and in the marketplace: keep the one with an install hint
  if (prev.repo === it.repo) { if (!prev.install && it.install) byKey.set(key, { ...it, copies: prev.copies }); continue; }
  const keep = repos[it.repo].stars > repos[prev.repo].stars ? it : prev;
  byKey.set(key, { ...keep, copies: prev.copies + 1 });
}
const finalItems = [...byKey.values()].map((it) => ({
  ...it,
  cats: categorize(it.name.replace(/[-_]/g, " "), it.desc, repos[it.repo].topics.map((t) => t.replace(/-/g, " "))),
}));

// ---------- 6. star history -> trending ----------
let history = {};
try { history = JSON.parse(await fs.readFile(HISTORY, "utf8")); } catch {}
const cutoff = new Date(Date.now() - HISTORY_DAYS * 864e5).toISOString().slice(0, 10);
const weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
const newHistory = {};
for (const [full, r] of Object.entries(repos)) {
  const h = Object.fromEntries(Object.entries(history[full] || {}).filter(([d]) => d >= cutoff && d !== today));
  const dates = Object.keys(h).sort();
  // baseline: the newest point at least 7 days old, else the oldest point we have
  const base = dates.filter((d) => d <= weekAgo).pop() || dates[0];
  if (base) {
    r.gain = r.stars - h[base];
    r.gainDays = Math.round((Date.parse(today) - Date.parse(base)) / 864e5);
  } else {
    // first sighting: estimate weekly velocity from lifetime average
    const ageWeeks = Math.max((Date.now() - Date.parse(r.createdAt)) / (7 * 864e5), 1);
    r.gain = null;
    r.velocity = Math.round(r.stars / ageWeeks);
  }
  h[today] = r.stars;
  newHistory[full] = h;
  delete r._found; delete r.fork; delete r.archived;
}

const counts = finalItems.reduce((a, i) => ((a[i.t] = (a[i.t] || 0) + 1), a), {});
const catalog = { generatedAt: new Date().toISOString(), counts, repoCount: Object.keys(repos).length, dropped, repos, items: finalItems };
log("items", counts);

if (process.env.DRY_RUN) process.exit(0);
await fs.mkdir(path.dirname(CATALOG), { recursive: true });
await fs.mkdir(path.dirname(HISTORY), { recursive: true });
await fs.writeFile(CATALOG, JSON.stringify(catalog));
await fs.writeFile(HISTORY, JSON.stringify(newHistory, null, 0).replace(/},"/g, '},\n"'));
log(`wrote ${CATALOG}`);
