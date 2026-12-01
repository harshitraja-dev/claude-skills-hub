const $ = (id) => document.getElementById(id);
const PAGE = 60;
const TYPES = [["all", "All"], ["skill", "Skills"], ["plugin", "Plugins"], ["marketplace", "Marketplaces"], ["repo", "Repos"]];

const state = { q: "", type: "all", cat: null, sort: "trending", shown: PAGE };
let catalog, items;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + "k" : String(n));
const ago = (iso) => {
  const d = Math.floor((Date.now() - Date.parse(iso)) / 864e5);
  return d < 1 ? "today" : d < 30 ? `${d}d ago` : d < 365 ? `${Math.floor(d / 30)}mo ago` : `${Math.floor(d / 365)}y ago`;
};

// --- URL hash <-> state, so searches are shareable ---
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  state.q = p.get("q") || "";
  state.type = TYPES.some(([t]) => t === p.get("type")) ? p.get("type") : "all";
  state.cat = p.get("cat");
  state.sort = p.get("sort") || "trending";
}
function writeHash() {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.type !== "all") p.set("type", state.type);
  if (state.cat) p.set("cat", state.cat);
  if (state.sort !== "trending") p.set("sort", state.sort);
  history.replaceState(null, "", p.toString() ? `#${p}` : location.pathname);
}

// --- search: every query word must appear; name hits rank higher ---
function score(it, words) {
  let s = 0;
  for (const w of words) {
    if (it._name.includes(w)) s += it._name === w ? 10 : it._name.startsWith(w) ? 6 : 4;
    else if (it._hay.includes(w)) s += 1;
    else return -1;
  }
  return s;
}

const trend = (it) => it._repo.gain ?? it._repo.velocity ?? 0;
const SORTS = {
  trending: (a, b) => trend(b) - trend(a) || b._repo.stars - a._repo.stars,
  stars: (a, b) => b._repo.stars - a._repo.stars,
  updated: (a, b) => Date.parse(b._repo.pushedAt) - Date.parse(a._repo.pushedAt),
  name: (a, b) => a.name.localeCompare(b.name),
};

function filtered() {
  const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
  let list = items.filter((it) => (state.type === "all" || it.t === state.type) && (!state.cat || it.cats.includes(state.cat)));
  if (words.length) {
    list = list.map((it) => [it, score(it, words)]).filter(([, s]) => s >= 0)
      .sort(([a, sa], [b, sb]) => sb - sa || SORTS[state.sort](a, b)).map(([it]) => it);
  } else {
    list.sort(SORTS[state.sort]);
    if (state.sort !== "name") list = diversify(list);
  }
  return list;
}

// Skills inherit their repo's stars, so one big repo would fill the top of the list.
// Keep at most 2 items per repo on top; the rest follow afterwards, in the same order.
function diversify(list, perRepo = 2) {
  const seen = {}, top = [], rest = [];
  for (const it of list) ((seen[it.repo] = (seen[it.repo] || 0) + 1) <= perRepo ? top : rest).push(it);
  return top.concat(rest);
}

function card(it, i) {
  const r = it._repo;
  const rank = !state.q && state.sort === "trending" && i < 3 ? `<span class="rank" title="Trending rank">#${i + 1}</span>` : "";
  const gain = r.gain != null && r.gain > 0
    ? `<span class="gain" title="Stars gained over the last ${r.gainDays} days">+${num(r.gain)} ★ / ${r.gainDays}d</span>`
    : r.velocity ? `<span title="Lifetime average; real 7-day trend appears after a week of tracking">~${num(r.velocity)} ★/wk</span>` : "";
  const install = it.install
    ? `<div class="install"><code>${esc(it.install)}</code><button data-copy="${esc(it.install)}">Copy</button></div>`
    : it.t === "skill" ? `<div class="hint">Install: copy the folder into <code>~/.claude/skills/</code> (or a project's <code>.claude/skills/</code>).</div>` : "";
  return `<article class="card" data-type="${it.t}" style="animation-delay:${Math.min(i % PAGE, 12) * 25}ms">
    <div class="head"><span class="badge">${it.t}</span>${rank}</div>
    <h3><a href="${esc(it.url)}" target="_blank" rel="noopener">${esc(it.name)}</a></h3>
    <p class="desc">${esc(it.desc) || "<em>No description.</em>"}</p>
    ${it.plugins ? `<div class="hint">${it.plugins} plugins in this marketplace</div>` : ""}
    ${install}
    <div class="cats">${it.cats.map((c) => `<span>${esc(c)}</span>`).join("")}</div>
    <div class="meta">
      <a class="repo" href="${esc(r.url)}" target="_blank" rel="noopener">${esc(it.repo)}</a>
      <span class="stars">★ ${num(r.stars)}</span>${gain}
      <span class="lic">${esc(r.license)}</span>
      <span>updated ${ago(r.pushedAt)}</span>
      ${it.copies > 1 ? `<span title="Same skill found in other repos">${it.copies - 1} copies elsewhere</span>` : ""}
    </div>
  </article>`;
}

function renderFilters() {
  const inType = items.filter((it) => state.type === "all" || it.t === state.type);
  const typeCount = (t) => (t === "all" ? items.length : items.filter((it) => it.t === t).length);
  $("types").innerHTML = TYPES.filter(([t]) => typeCount(t) > 0)
    .map(([t, label]) => `<button data-type="${t}" aria-pressed="${state.type === t}">${label}<span>${num(typeCount(t))}</span></button>`).join("");
  const catCounts = {};
  for (const it of inType) for (const c of it.cats) catCounts[c] = (catCounts[c] || 0) + 1;
  $("cats").innerHTML = Object.entries(catCounts).sort((a, b) => b[1] - a[1])
    .map(([c, n]) => `<button data-cat="${esc(c)}" aria-pressed="${state.cat === c}">${esc(c)}<span>${num(n)}</span></button>`).join("");
}

function render() {
  if (!items) return; // controls used before the catalog loaded
  writeHash();
  renderFilters();
  const list = filtered();
  $("count").textContent = `${list.length.toLocaleString()} result${list.length === 1 ? "" : "s"}`;
  $("grid").innerHTML = list.length ? list.slice(0, state.shown).map(card).join("") : `<p class="empty"><b>Nothing matches.</b>Try fewer words, or clear the category filter.</p>`;
  $("more").hidden = list.length <= state.shown;
}

// --- events ---
let t;
$("q").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value; state.shown = PAGE; render(); }, 120); });
$("sort").addEventListener("change", (e) => { state.sort = e.target.value; state.shown = PAGE; render(); });
$("types").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  state.type = b.dataset.type; state.cat = null; state.shown = PAGE; render();
});
$("cats").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  state.cat = state.cat === b.dataset.cat ? null : b.dataset.cat; state.shown = PAGE; render();
});
$("more").addEventListener("click", () => { state.shown += PAGE; render(); });
$("grid").addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-copy]"); if (!b) return;
  await navigator.clipboard.writeText(b.dataset.copy);
  b.textContent = "Copied ✓"; b.classList.add("done");
  setTimeout(() => { b.textContent = "Copy"; b.classList.remove("done"); }, 1400);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement !== $("q")) { e.preventDefault(); $("q").focus(); }
});

// --- boot ---
try {
  catalog = await (await fetch("data/catalog.json")).json();
} catch {
  $("stats").textContent = "Could not load data/catalog.json. Run the crawler first (see README).";
  throw new Error("no catalog");
}
items = catalog.items.map((it) => ({
  ...it,
  _repo: catalog.repos[it.repo],
  _name: it.name.toLowerCase(),
  _hay: [it.name, it.desc, it.repo, it.cats.join(" "), catalog.repos[it.repo].topics.join(" ")].join(" ").toLowerCase(),
}));
const c = catalog.counts;
$("stats").innerHTML = [
  [num(c.skill || 0), "skills"], [num(c.plugin || 0), "plugins"], [num(c.marketplace || 0), "marketplaces"],
  [num(catalog.repoCount), "open-source repos"],
].map(([n, l]) => `<li><b>${n}</b>${l}</li>`).join("") + `<li class="live"><b>●</b>updated ${ago(catalog.generatedAt)}</li>`;
readHash();
$("q").value = state.q;
$("sort").value = state.sort;
render();
