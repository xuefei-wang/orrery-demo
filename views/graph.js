import { load, fmt, makeTypeColor, readJSON, getDomain, humanize } from "../data.js";
import {
  mergeEdges, pickMinDegree, DEGREE_STEPS, orderTypes, pickEvidenceNumber, relationLabel, relationStyles,
  capEdges, EDGE_BUDGET_STEPS, DEFAULT_EDGE_BUDGET, nextEdgeBudget,
  applyModules, moduleEdgeDetail, moduleClaimDetail, isModuleNode, MODULE_TYPE, IMMUNE_MODULES, IMMUNE_PICK,
} from "./graph-model.js";

// Ported from the pre-prune dashboard's SVG graph: a deterministic left→right
// column layout by entity type, an ego-network focus, relation-colored edges,
// and a panel that shows the claims behind each edge (clickable through to
// the Claims view). No force sim — legibility over motion.
//
// A fresh visit is an OVERVIEW, not the whole graph: nodes below an
// auto-picked degree cut are hidden (most graphs are >60% degree-1 leaves)
// so the canvas stays a screen or two tall. A domain may pin the opening cut
// instead (graph.json `min_degree`, from domain.toml [dashboard]). The cut is
// a toolbar control and a URL param; focus and search always look at every node.
//
// Every drawn view also has an edge budget (toolbar control and URL param
// `edges`, DEFAULT_EDGE_BUDGET by default): past it, only the edges with the
// most claims are drawn (capEdges), and a focused node's own edges come first.
// claims.json, the largest file of a domain, is not needed to draw: the view
// draws from graph.json and fetches the claims when the browser is idle; a
// panel that shows claim text waits for them.
//
// Gene modules (modules.json, tools/build_modules.py; only a domain whose
// meta.modules says it has one): the toolbar toggle "Gene modules" (URL param
// `modules=1`) folds every expression edge to a module gene into one edge
// source -> module node (type gene_module, the last column), and adds the
// edges whose object names a gene program ("ISGs"). A gene stays on the
// canvas through its other edges. Clicking a module node lists its genes in
// the corpus; clicking a module edge lists the genes and claims behind it.

const esc = (s) =>
  (s || "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]);

// A quantity label on a relation button competes for room with the two node
// names; past ~24 characters it pushes the relation off the line.
const clip = (s, n = 24) =>
  (s || "").length > n ? `${(s || "").slice(0, n - 1)}\u2026` : s || "";

// SVG stroke attributes per dash style of relationStyles. The dot is a round
// cap on a near-zero dash, so it scales with the edge's width.
const DASH_ATTRS = { solid: "", dashed: ' stroke-dasharray="7 4"', dotted: ' stroke-dasharray="0.1 4" stroke-linecap="round"' };
const CAP = 140; // bounds only the focused ego view (one node's neighbour list); the default view renders every node.
const COL_MIN_W = 150; // min horizontal room per column; canvas scrolls past it
// Layout geometry is derived from the data, not fixed: a column is as wide as
// its longest label and a row as tall as its circle, so 800-node graphs with
// 100-char ids stay legible instead of overlapping (canvas scrolls both ways).
const LABEL_MAX = 30; // chars shown beside a node; the full id stays in the <title>
const HEAD_CHAR_W = 10; // ~px per char of the 12px uppercase bold column header
const ROW_GAP = 6; // vertical gap between neighbouring circles in a column
const ROW_MIN_R = 9; // a row is never shorter than the label line, even at r=4
const ROW_SPREAD_MAX = 40; // extra px per row when a short column is spread to fill the height
const EDGE_FADE_FROM = 300; // above this many edges, edge opacity scales down (floor 0.15)
const DENSE_FROM = 600; // above this many edges, the hover dim switches instantly (no fade)
const HOVER_EDGE_DIM = 0.08; // effective opacity of the edges a hover does not light up
const SAME_COL_BOW_MAX = 220; // same-column arcs bow left in proportion to their span, up to this many px
const shortId = (id) => (id.length > LABEL_MAX ? id.slice(0, LABEL_MAX - 1) + "\u2026" : id);
// Estimated label width at the 11px font (measured: caps/digits ~8px, lowercase ~6.5px).
const textW = (str) => [...str].reduce((w, ch) => w + (/[a-z]/.test(ch) ? 6.5 : 8), 0);

// The claims of one domain, held by a worker. JSON.parse of the 70 MB
// claims.json of a big domain took ~1.4 s on the main thread, and the idle
// prefetch froze every hover in that window. The worker fetches and parses
// the file itself (with data.js readJSON, so a gzipped file works too), keeps
// the map, and answers get(ids) with just those claims. One store at a time:
// a visit to another domain ends the old worker. Without workers (or if one
// fails to start) the store falls back to load("claims") on the main thread.
let store = null;
function claimStore(domain) {
  if (store && store.domain === domain) return store;
  if (store && store.worker) store.worker.terminate();
  const url = new URL(`../data/${domain}/claims.json`, import.meta.url).href;
  let worker = null;
  try {
    const src = `${readJSON.toString()}
      const ready = fetch(${JSON.stringify(url)}).then((r) => {
        if (!r.ok) throw new Error("claims.json: HTTP " + r.status);
        return readJSON(r);
      }).then((cs) => new Map(cs.map((c) => [c.id, c])));
      ready.catch(() => {});
      onmessage = (ev) => ready.then(
        (m) => postMessage({ n: ev.data.n, claims: ev.data.ids.map((id) => m.get(id) || null) }),
        (err) => postMessage({ n: ev.data.n, error: String(err) }),
      );`;
    const blobUrl = URL.createObjectURL(new Blob([src], { type: "text/javascript" }));
    worker = new Worker(blobUrl);
    URL.revokeObjectURL(blobUrl);
  } catch {
    worker = null;
  }
  const calls = new Map();
  let n = 0;
  let fallback = null;
  const viaMain = (ids) => {
    if (!fallback) fallback = load("claims").then((cs) => new Map(cs.map((c) => [c.id, c])));
    return fallback.then((m) => ids.map((id) => m.get(id) || null));
  };
  if (worker) {
    worker.onmessage = (ev) => {
      const call = calls.get(ev.data.n);
      if (!call) return;
      calls.delete(ev.data.n);
      // A failed worker fetch (e.g. a 401 behind basic auth) retries on the main thread.
      if (ev.data.error) viaMain(call.ids).then(call.resolve, call.reject);
      else call.resolve(ev.data.claims);
    };
    // A worker that cannot start (a blocked blob: URL) fails every call over to the main thread.
    worker.onerror = (ev) => {
      ev.preventDefault();
      worker = null;
      for (const [, call] of calls) viaMain(call.ids).then(call.resolve, call.reject);
      calls.clear();
    };
  }
  store = {
    domain,
    get worker() { return worker; },
    get(ids) {
      if (!worker) return viaMain(ids);
      return new Promise((resolve, reject) => {
        const k = ++n;
        calls.set(k, { resolve, reject, ids });
        worker.postMessage({ n: k, ids });
      });
    },
  };
  return store;
}

// A legend shows ONE scrollable row per kind, so 30 entity types and 20
// relations do not push the canvas half off the screen. The button opens
// every row to wrap in full; it shows only when a row does not fit.
// Plots uses the same pattern.
export function fitLegends(box, btn) {
  const rows = [...box.querySelectorAll(".legend-scroll")];
  const check = () => {
    if (box.classList.contains("open")) return;
    btn.hidden = !rows.some((r) => r.scrollWidth > r.clientWidth + 1);
  };
  btn.addEventListener("click", () => {
    const open = box.classList.toggle("open");
    btn.textContent = open ? "Show less" : "Show full legend";
    btn.setAttribute("aria-expanded", String(open));
  });
  check();
  if (typeof ResizeObserver === "function") new ResizeObserver(check).observe(box);
}

export async function render(root, params = {}) {
  const [graph, meta] = await Promise.all([load("graph"), load("meta").catch(() => ({}))]);
  // Only a domain whose build wrote modules.json says so in meta, so no other
  // domain fetches a file it does not have.
  const modBundle = meta.modules ? await load("modules").catch(() => null) : null;
  // claims.json is ~70-90 MB of JSON on the large biology domains. A worker
  // (claimStore) fetches and parses it off the main thread, when the browser
  // is idle; a panel asks it only for the claims it shows, and they are kept
  // here. claimOf() of a claim not here yet returns {} and notes the id, so
  // showPanel() can fetch what the panel wanted and draw it again.
  const claimCache = new Map();
  let wanted = new Set();
  const claimOf = (cid) => {
    if (claimCache.has(cid)) return claimCache.get(cid);
    wanted.add(cid);
    return {};
  };
  // True when every claim in `ids` is here; else notes the missing ones.
  const haveClaims = (ids) => ids.filter((cid) => !claimCache.has(cid) && wanted.add(cid)).length === 0;
  const fetchClaims = (ids) =>
    claimStore(getDomain()).get(ids).then((cs) => ids.forEach((cid, i) => claimCache.set(cid, cs[i] || {})));
  const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
  // An organism-qualified canonical (HB@7227) is shown by its display label
  // (HB (Drosophila melanogaster)) when the build exported one; the id stays
  // the key for data-id, focus, and links.
  const labelOf = (id) => (nodeById.get(id) || {}).label || id;
  const edges = graph.edges.map((e) => ({
    subject: e.source, object: e.target, relation: e.relation, layer: e.layer, claim_id: e.claim_id, claim_ids: e.claim_ids,
  }));
  // The module view of the same edges, computed once. Its module nodes join
  // nodeById, so a focus or a label on a module node works in either view.
  // The module picker narrows the fold to one module (state.module); each
  // narrowed view is computed once, when first chosen.
  const modAll = modBundle ? applyModules(edges, modBundle) : null;
  if (modAll) modAll.nodes.forEach((n) => nodeById.set(n.id, n));
  const modCache = new Map([["", modAll]]);
  const curMod = () => {
    const k = state.module || "";
    if (!modCache.has(k)) modCache.set(k, applyModules(edges, modBundle, k));
    return modCache.get(k);
  };
  const viewEdges = () => (state.modules && modAll ? curMod().edges : edges);
  // Opt-in edge qualifiers (a relation's glossary declares them) are per
  // claim, but mergeEdges folds claims into one line, so keep them by
  // claim + triple and read them back for every claim behind a drawn edge.
  // A mapped system_id is shown by its declared label (systems.json is
  // fetched only when some edge carries one); system_id null means the
  // domain's systems layer matched no system, shown as "<phrase> (unmapped)".
  // A missing system_id is different: build_kg.apply_qualifiers sets the key
  // only when the domain declares a systems layer, and build_dashboard
  // exports it only when the kept row has it. So no key means there was no
  // layer to map against, and the phrase is shown bare, not as a failed map.
  // One claim can yield several edges on the same triple (two systems, say),
  // so each key holds a list. A `metric` qualifier is not listed with the
  // others: it says what a comparison compares, so it rides on the relation
  // name instead (relLabel), wherever the view names an edge's relation.
  const sysLabel = {};
  if (graph.edges.some((e) => e.system_id)) {
    const sys = await load("systems").catch(() => null);
    (sys?.systems || []).forEach((s) => (sysLabel[s.id] = s.label));
  }
  const qualKey = (cid, e) => `${cid}\t${e.subject}\t${e.relation}\t${e.object}`;
  const push = (map, key, v) => (map.has(key) ? map.get(key).push(v) : map.set(key, [v]));
  const qualByKey = new Map();
  const metricByKey = new Map();
  graph.edges.forEach((e) => {
    const q = e.qualifiers || {};
    // A merged edge lists its claims in `claim_ids`; a single edge has one `claim_id`.
    for (const cid of e.claim_ids || [e.claim_id]) {
    const key = qualKey(cid, { subject: e.source, relation: e.relation, object: e.target });
    if (q.metric) push(metricByKey, key, q.metric);
    const parts = Object.keys(q).filter((k) => k !== "system" && k !== "metric").map((k) => `${k}: ${q[k]}`);
    const sys = e.system_id
      ? sysLabel[e.system_id] || e.system_id
      : q.system && e.system_id === null ? `${q.system} (unmapped)` : q.system;
    if (sys) parts.push(`system: ${sys}`);
    if (parts.length) push(qualByKey, key, parts.join("; "));
    }
  });
  // What every claim folded into a merged edge stored under `map`.
  const perClaim = (map, e) => (e.claim_ids || [e.claim_id]).flatMap((cid) => map.get(qualKey(cid, e)) || []);
  // Plain text (callers esc() it): the distinct qualifier strings of every
  // edge folded into a merged edge, "" when none carry any.
  const qualText = (e) => [...new Set(perClaim(qualByKey, e))].join(" | ");
  // Plain text: the edge's relation with its metrics, "outperforms (CMC)".
  const relLabel = (e) => relationLabel(e.relation, perClaim(metricByKey, e));

  // Most used first, so the legend and the relation filter read in that order.
  const relStyle = relationStyles(edges);
  const relations = [...relStyle.keys()];
  const relStroke = (r) => `stroke:var(--rel-${(relStyle.get(r) || { hue: 1 }).hue})`;
  const relDash = (r) => DASH_ATTRS[(relStyle.get(r) || { dash: "solid" }).dash];
  const layers = [...new Set(edges.map((e) => e.layer))].sort();
  // Columns are generated from the entity types present, ordered by total
  // degree (most-connected types leftmost) unless the domain's own data
  // declares a reading order (meta.graph.column_order) — no hardcoded
  // per-domain layout, the order is data the domain declares.
  const typeDegree = {};
  graph.nodes.forEach((n) => {
    const t = n.type || "untyped";
    typeDegree[t] = (typeDegree[t] || 0) + (n.degree || 0);
  });
  // The gene_module column comes first, so the modules are on screen when the
  // toggle is on (as the last column they were off to the right at 1400 px).
  // A column with no node on the canvas takes no room.
  const types = (modAll ? [MODULE_TYPE] : []).concat(
    orderTypes([...new Set(graph.nodes.map((n) => n.type || "untyped"))], typeDegree, meta.graph?.column_order),
  );
  const colIndex = new Map(types.map((t, i) => [t, i]));
  const typeColor = makeTypeColor(types);

  const autoDeg = graph.min_degree > 0 ? graph.min_degree : pickMinDegree(graph.nodes, graph.edges);
  const paramDeg = parseInt(params.deg, 10);
  const paramEdges = parseInt(params.edges, 10);
  const state = {
    focus: params.focus && nodeById.has(params.focus) ? params.focus : "",
    type: params.type || "",
    layer: params.layer || "",
    rel: params.rel || "",
    q: params.q || "",
    deg: paramDeg > 0 ? paramDeg : autoDeg,
    budget: paramEdges >= 0 ? paramEdges : DEFAULT_EDGE_BUDGET,
    // modules=1: the immune and macrophage modules (the default fold);
    // modules=all: every module; modules=<set id>: that one module.
    modules: !!modAll && !!params.modules && params.modules !== "0",
    module:
      modAll && nodeById.has(`module:${params.modules}`) ? params.modules : params.modules === "all" ? "" : IMMUNE_PICK,
  };
  if (!state.modules && isModuleNode(state.focus)) state.focus = "";
  const degSteps = DEGREE_STEPS.includes(state.deg) ? DEGREE_STEPS : [...DEGREE_STEPS, state.deg].sort((a, b) => a - b);
  const budgetSteps = EDGE_BUDGET_STEPS.includes(state.budget)
    ? EDGE_BUDGET_STEPS
    : [...EDGE_BUDGET_STEPS.filter((b) => b > 0), state.budget].sort((a, b) => a - b).concat([0]);
  const nodeType = (id) => (nodeById.get(id) || {}).type || "untyped";
  const nodeDeg = (id) => (nodeById.get(id) || {}).degree || 0;
  // The degree cut only shapes the overview: a focused node shows its whole
  // neighbourhood and a search matches every node, leaves included.
  const activeCut = () => (state.focus || state.q ? 1 : state.deg);
  const columnOf = (n) => colIndex.get(n.type || "untyped") ?? 0;
  // Area grows with degree (sqrt), so hubs stand out without every degree-8
  // node hitting the cap and doubling the column height.
  const nodeRadius = (deg) => Math.max(4, Math.min(16, 4 + 1.6 * Math.sqrt(deg || 0)));

  function edgePass(e, cut) {
    if (cut > 1 && (nodeDeg(e.subject) < cut || nodeDeg(e.object) < cut)) return false;
    if (state.layer && e.layer !== state.layer) return false;
    if (state.rel && e.relation !== state.rel) return false;
    if (state.type && nodeType(e.subject) !== state.type && nodeType(e.object) !== state.type) return false;
    if (state.q) {
      const q = state.q.toLowerCase();
      if (!`${e.subject} ${e.object} ${e.relation}`.toLowerCase().includes(q)) return false;
    }
    return true;
  }

  function egoComponent(es, focusId) {
    const deg = {};
    es.forEach((e) => {
      deg[e.subject] = (deg[e.subject] || 0) + 1;
      deg[e.object] = (deg[e.object] || 0) + 1;
    });
    const keep = { [focusId]: true };
    es.forEach((e) => {
      if (e.subject === focusId) keep[e.object] = true;
      if (e.object === focusId) keep[e.subject] = true;
    });
    let ids = Object.keys(keep);
    const total = ids.length;
    if (ids.length > CAP) {
      ids = ids.filter((i) => i !== focusId).sort((a, b) => (deg[b] || 0) - (deg[a] || 0)).slice(0, CAP - 1);
      ids.push(focusId);
    }
    const set = new Set(ids);
    const keptEdges = es.filter((e) => set.has(e.subject) && set.has(e.object));
    const nodes = ids.map((id) => nodeById.get(id) || { id, type: "untyped", degree: 0 });
    return { nodes, edges: keptEdges, truncated: total > CAP, total, ego: focusId };
  }

  function fullView(es) {
    const present = new Set();
    es.forEach((e) => { present.add(e.subject); present.add(e.object); });
    const ids = [...present];
    const nodes = ids.map((id) => nodeById.get(id) || { id, type: "untyped", degree: 0 });
    return { nodes, edges: es, truncated: false, total: ids.length };
  }

  function sub() {
    const cut = activeCut();
    // Filter the per-claim edges first (layer is per claim), then fold the
    // survivors so one drawn line stands for every claim behind a triple.
    const es = mergeEdges(viewEdges().filter((e) => edgePass(e, cut)));
    const focused = state.focus && nodeById.has(state.focus);
    const view = focused ? egoComponent(es, state.focus) : fullView(es);
    // The edge budget: the best-supported edges only, and the nodes they
    // touch (a focused node stays even when none of its edges is left).
    const capped = capEdges(view.edges, state.budget, focused ? state.focus : "");
    if (!capped.dropped) return { ...view, dropped: 0 };
    const present = new Set(focused ? [state.focus] : []);
    capped.edges.forEach((e) => { present.add(e.subject); present.add(e.object); });
    return {
      ...view,
      nodes: view.nodes.filter((n) => present.has(n.id)),
      edges: capped.edges,
      dropped: capped.dropped,
      edgesBefore: view.edges.length,
    };
  }

  // --- shell ---
  const opts = (list, sel, lbl) =>
    list.map((v) => `<option value="${esc(v)}"${v === sel ? " selected" : ""}>${esc(lbl ? lbl(v) : v)}</option>`).join("");
  const degLabel = (k) => (k === 1 ? "All nodes" : `Degree ≥ ${k}`);
  const budgetLabel = (b) => (b > 0 ? `≤ ${fmt(b)} edges` : "All edges");
  root.innerHTML = `
    <div class="canvas-head">
      <div class="toolbar">
        <select id="gf-deg" title="Hide nodes with fewer relations than this">${opts(degSteps.map(String), String(state.deg), (v) => degLabel(+v))}</select>
        <select id="gf-edges" title="Draw at most this many edges: the ones with the most claims">${opts(budgetSteps.map(String), String(state.budget), (v) => budgetLabel(+v))}</select>
        <select id="gf-type"><option value="">All types</option>${opts(types, state.type, humanize)}</select>
        <select id="gf-rel"><option value="">All relations</option>${opts(relations, state.rel, humanize)}</select>
        <select id="gf-layer"><option value="">All layers</option>${opts(layers, state.layer)}</select>
        <input type="search" id="gf-q" placeholder="Filter by entity or relation…" value="${esc(state.q)}" style="min-width:200px"/>
        ${modAll ? `<label class="g-toggle" title="Fold the expression edges to module genes into one edge per gene module"><input type="checkbox" id="gf-modules"${state.modules ? " checked" : ""}/> Gene modules</label>
        <select id="gf-module" title="Fold into every module, or into one"${state.modules ? "" : ' style="display:none"'}><option value="${IMMUNE_PICK}"${state.module === IMMUNE_PICK ? " selected" : ""}>Immune and macrophage modules (${IMMUNE_MODULES.length})</option><option value=""${state.module === "" ? " selected" : ""}>All ${modAll.nodes.length} modules</option>${modAll.nodes.slice().sort((a, b) => a.label.localeCompare(b.label)).map((n) => { const id = n.id.slice("module:".length); return `<option value="${esc(id)}"${id === state.module ? " selected" : ""}>${esc(n.label)} (${fmt(n.degree)})</option>`; }).join("")}</select>` : ""}
        <button class="btn" id="gf-reset">Reset</button>
      </div>
      <div class="canvas-stats">
        <span id="g-count"></span>
        <button type="button" class="legend-more" id="g-legend-more" hidden aria-expanded="false">Show full legend</button>
      </div>
      <div class="canvas-legends" id="g-legends">
        <div class="legend legend-scroll" id="g-legend"></div>
        <div class="legend legend-scroll" id="g-edge-legend"></div>
      </div>
    </div>
    <div class="graph-wrap">
      <div class="graph-scroll" id="graph-canvas"></div>
      <aside class="inspector" id="g-panel"></aside>
    </div>`;

  // Node legend (dot swatch = entity type) and edge legend (line swatch =
  // relation). Edge colors are otherwise undocumented on the canvas. Hovering
  // a relation chip lights up every edge of that relation (and its endpoints)
  // on the current canvas; the legend sits above the scrolling canvas, so it
  // stays reachable wherever the user has scrolled to.
  root.querySelector("#g-legend").innerHTML =
    `<span class="legend-label">Nodes</span>` +
    types
      .map((t) => `<span class="chip"><span class="dot" style="background:${typeColor(t)}"></span>${esc(humanize(t))}</span>`)
      .join("");
  root.querySelector("#g-edge-legend").innerHTML =
    `<span class="legend-label">Edges</span>` +
    relations
      .map((r) => `<span class="chip chip-rel" data-rel="${esc(r)}" title="Highlight ${esc(humanize(r))} edges"><svg class="edge-swatch" viewBox="0 0 18 4" aria-hidden="true"><line x1="1" y1="2" x2="17" y2="2" stroke-width="3" style="${relStroke(r)}"${relDash(r)}></line></svg>${esc(humanize(r))}</span>`)
      .join("");
  for (const chip of root.querySelectorAll("#g-edge-legend .chip-rel")) {
    const rel = chip.getAttribute("data-rel");
    chip.addEventListener("mouseenter", () => setHover(`r:${rel}`));
    chip.addEventListener("mouseleave", () => setHover(""));
  }
  fitLegends(root.querySelector("#g-legends"), root.querySelector("#g-legend-more"));

  const canvas = root.querySelector("#graph-canvas");
  const panel = root.querySelector("#g-panel");

  function renderSVG(s, availW) {
    const padY = 46, cols = types.length;
    const byCol = Array.from({ length: cols }, () => []);
    s.nodes.forEach((n) => byCol[columnOf(n)].push(n));
    // Same-column arcs bow LEFT of their column; the leftmost drawn column
    // needs room for them (a quadratic arc reaches half its control offset).
    const firstCol = byCol.findIndex((list) => list.length);
    const leftArcs = s.edges.some((e) => columnOf(nodeById.get(e.subject) || {}) === firstCol
      && columnOf(nodeById.get(e.object) || {}) === firstCol && e.subject !== e.object);
    const padX = 24 + (leftArcs ? SAME_COL_BOW_MAX / 2 : 0);
    // Column width = widest label beside the biggest circle, or the header,
    // whichever is wider. Columns stretch evenly when the graph is narrower
    // than the canvas; otherwise the canvas scrolls horizontally. Types with
    // no node under the current focus/filters take no room (order is kept).
    const geom = byCol.map((list, ci) => {
      if (!list.length) return { rMax: 0, w: 0 };
      const rMax = list.reduce((m, n) => Math.max(m, nodeRadius(n.degree)), 6);
      const labelW = list.reduce((m, n) => Math.max(m, textW(shortId(labelOf(n.id)))), 0);
      const headW = humanize(types[ci]).length * HEAD_CHAR_W;
      return { rMax, w: Math.max(COL_MIN_W, rMax * 2 + 6 + labelW + 24, headW + 16) };
    });
    const used = geom.filter((g) => g.w).length;
    const needW = padX * 2 + geom.reduce((sum, g) => sum + g.w, 0);
    const stretch = needW < availW ? (availW - needW) / used : 0;
    const W = Math.ceil(Math.max(needW, availW));
    let x = padX;
    geom.forEach((g) => { if (g.w) { g.x = x + g.rMax; x += g.w + stretch; } });
    // Row height = the circle's own diameter (never less than the label line)
    // plus a gap, so labels never sit on a neighbour. Short columns spread
    // out a little, capped so a 3-node column does not span the canvas.
    const rowH = (n) => Math.max(nodeRadius(n.degree), ROW_MIN_R) * 2 + ROW_GAP;
    const colH = byCol.map((list) => list.reduce((h, n) => h + rowH(n), 0));
    const H = Math.ceil(Math.max(440, padY * 2 + Math.max(...colH)));
    const pos = {};
    byCol.forEach((list, ci) => {
      list.sort((a, b) => (b.degree || 0) - (a.degree || 0));
      const extra = list.length ? Math.min(ROW_SPREAD_MAX, (H - 2 * padY - colH[ci]) / list.length) : 0;
      let y = padY;
      list.forEach((node) => {
        const h = rowH(node) + extra;
        pos[node.id] = { x: geom[ci].x, y: y + h / 2 };
        y += h;
      });
    });
    const headers = types.map((label, ci) => geom[ci].w
      ? `<text class="g-col-head" x="${geom[ci].x - geom[ci].rMax}" y="22" text-anchor="start">${esc(humanize(label))}</text>`
      : "").join("");
    const edgeSvg = s.edges.map((e, idx) => {
      const a = pos[e.subject], b = pos[e.object];
      if (!a || !b) return "";
      // Same-column edges bow out to the left so they clear the labels, which
      // sit to the right of the circles. The bow grows with the span so long
      // and short arcs separate instead of stacking into one bundle.
      const bow = a.x === b.x ? -Math.min(SAME_COL_BOW_MAX, 20 + Math.abs(b.y - a.y) * 0.35) : 0;
      const mx = (a.x + b.x) / 2 + bow, my = (a.y + b.y) / 2 - Math.abs(b.y - a.y) * 0.12 - 14;
      // Line weight grows with the number of claims folded into the edge (capped so a 20-claim edge is not a bar).
      const w = (1.6 + 0.8 * (Math.min(e.weight, 6) - 1)).toFixed(1);
      const claims = e.weight > 1 ? ` (${e.weight} claims)` : "";
      const quals = qualText(e);
      const qual = quals ? ` — ${esc(quals)}` : "";
      return `<path class="g-edge" data-i="${idx}" d="M${a.x},${a.y} Q${mx},${my} ${b.x},${b.y}" fill="none" style="--w:${w};${relStroke(e.relation)}"${relDash(e.relation)}><title>${esc(labelOf(e.subject))} ${esc(relLabel(e))} ${esc(labelOf(e.object))}${claims}${qual}</title></path>`;
    }).join("");
    const nodeSvg = s.nodes.map((n) => {
      const p = pos[n.id], r = nodeRadius(n.degree);
      return `<g class="g-node" data-id="${esc(n.id)}" tabindex="0" role="button"><title>${esc(labelOf(n.id))} — ${esc(n.type)}, degree ${fmt(n.degree || 0)}</title><circle cx="${p.x}" cy="${p.y}" r="${r}" fill="${typeColor(n.type)}"></circle><text x="${p.x + r + 5}" y="${p.y}" dy="0.35em" text-anchor="start">${esc(shortId(labelOf(n.id)))}</text></g>`;
    }).join("");
    // Dense graphs fade their edges so the canvas is not a solid wall of lines; hover still lifts a node's own edges to full.
    const alpha = Math.max(0.15, Math.min(0.55, 0.55 * (EDGE_FADE_FROM / s.edges.length)));
    // On hover the whole edge layer dims to an effective opacity of HOVER_EDGE_DIM.
    const dim = Math.min(1, HOVER_EDGE_DIM / alpha);
    const dense = s.edges.length > DENSE_FROM ? " dense" : "";
    // Four layers: every edge, the hovered edges (copies), every node, the
    // hovered nodes (copies). A hover dims the two base layers with ONE
    // opacity each (a composited layer, so no repaint of thousands of paths)
    // and draws copies of the hovered node's edges and neighbours at full
    // strength. The copied nodes take no pointer events, so the pointer
    // always stays on the real node under it and the hover cannot flicker.
    return `<svg class="graph-svg${dense}" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="--edge-alpha:${alpha.toFixed(2)};--edge-dim:${dim.toFixed(2)}">${headers}<g class="g-edges">${edgeSvg}</g><g class="g-hot-edges"></g><g class="g-nodes">${nodeSvg}</g><g class="g-hot-nodes" aria-hidden="true"></g></svg>`;
  }

  // Conditions (experiment.system/perturbation/measurement) and numbers
  // (quantity = value) behind a claim, so "hosts superconductivity" shows
  // the material/temperature/twist-angle it was measured at, not just the
  // bare relation.
  function evidenceLine(c) {
    const conditions = [c.experiment?.system, c.experiment?.perturbation, c.experiment?.measurement]
      .filter(Boolean).map(esc).join(" · ");
    // A number with no label, or a label with no value, must not render as
    // " = " or "null = null": keep only the parts that are actually there.
    const numbers = (c.numbers || [])
      .map((v) => [v && v.quantity, v && v.value].filter(Boolean).map(esc).join(" = "))
      .filter(Boolean)
      .join(" · ");
    if (!conditions && !numbers) return "";
    return `<div class="g-evidence">${conditions}${conditions && numbers ? "<br>" : ""}${numbers}</div>`;
  }

  // A claims-view link for claim row c.
  function claimsHref(c, param, value) {
    return `#/claims?${param}=${encodeURIComponent(value)}`;
  }

  // One block per claim folded into the edge: adjudicated text, first quote, links.
  function claimBlock(cid, n, total) {
    const c = claimOf(cid);
    const q = c.quotes && c.quotes[0];
    const head = total > 1 ? `Claim ${n} of ${total}` : "Adjudicated claim";
    return `
      ${c.text ? `<div class="g-sec"><h4>${head} ${c.verdict ? `<span class="chip">${esc(c.verdict)}</span>` : ""}</h4>
        <div>${esc(c.text)}</div>${evidenceLine(c)}</div>` : ""}
      ${q ? `<div class="g-sec"><h4>Paper quote</h4><blockquote class="quote">"${esc(q.quote)}"${q.page != null ? ` <span class="muted">p.${q.page}</span>` : ""}</blockquote></div>` : ""}
      <div class="g-sec g-links">
        ${c.id ? `<a class="btn" href="${claimsHref(c, "claim", c.id)}">Jump to this claim →</a>` : ""}
        ${c.paper ? `<a href="${claimsHref(c, "paper", c.paper)}">All claims in ${esc(c.paper)}</a>` : ""}
      </div>`;
  }

  // A gene as a button that focuses it (the panel's click handler reads data-focus).
  const geneBtn = (id, extra = "") =>
    `<button class="g-gene-btn" data-focus="${esc(id)}" title="Focus ${esc(labelOf(id))}">${esc(labelOf(id))}${extra}</button>`;
  const VIA_TEXT = {
    gene: "an expression edge to a module gene",
    mrna_term: "the object names one gene's mRNA or transcription",
    program_term: "the object names the gene program",
  };

  // What a source -> module edge stands for: the genes (with their claim
  // counts) and the program terms its claims name.
  function moduleEdgeSec(e) {
    const d = moduleEdgeDetail(e, modAll.detail);
    const genes = d.genes.map((g) => geneBtn(g.gene, g.claims.length > 1 ? ` <span class="g-rel-n">×${g.claims.length}</span>` : "")).join(" ");
    const terms = d.terms.map((t) => `<span class="chip">${esc(t)}</span>`).join(" ");
    return `<div class="g-sec"><h4>Module genes behind this edge (${d.genes.length})</h4>${genes || '<span class="muted">none: the claims name the program, not a gene</span>'}</div>
      ${terms ? `<div class="g-sec"><h4>Program terms in the claims</h4>${terms}</div>` : ""}`;
  }

  // One claim of a module edge: which gene or term it reaches the module by.
  function moduleClaimLine(e, cid) {
    const d = moduleClaimDetail(e, cid, modAll.detail);
    if (!d) return "";
    const what = [
      d.genes.length ? `gene ${d.genes.map((g) => esc(labelOf(g))).join(", ")}` : "",
      d.terms.length ? `object “${d.terms.map(esc).join("”, “")}”` : "",
    ].filter(Boolean).join(" · ");
    return `<div class="g-sec g-module-via muted">Into the module by ${what} (${d.via.map((v) => esc(VIA_TEXT[v] || v)).join("; ")})</div>`;
  }

  function edgePanel(e) {
    if (!e) return panelHint();
    const ids = e.claim_ids || [e.claim_id];
    const toModule = modAll && isModuleNode(e.object);
    const block = (cid, i) => (toModule ? moduleClaimLine(e, cid) : "") + claimBlock(cid, i + 1, ids.length);
    const body = (toModule ? moduleEdgeSec(e) + '<hr class="g-rule">' : "") + (haveClaims(ids)
      ? ids.map(block).join('<hr class="g-rule">')
      : `<div class="g-sec muted">Loading the ${ids.length > 1 ? `${fmt(ids.length)} claims` : "claim"} behind this edge…</div>`);
    return `
      <div class="g-panel-head"><strong>${esc(labelOf(e.subject))}</strong> <span class="chip">${esc(relLabel(e))}</span> <strong>${esc(labelOf(e.object))}</strong>
        <span class="muted mono" style="font-size:11px">${esc(e.layer)}</span></div>
      ${body}`;
  }

  // Panel content that reads claims: drawn now, and again when the claims
  // arrive, unless the panel has changed since (the token).
  let panelToken = 0;
  function showPanel(html) {
    const t = ++panelToken;
    wanted = new Set();
    panel.innerHTML = html();
    if (!wanted.size) return;
    fetchClaims([...wanted]).then(
      () => { if (t === panelToken) panel.innerHTML = html(); },
      () => { if (t === panelToken) panel.insertAdjacentHTML("beforeend", `<div class="g-sec muted">The claims could not be loaded.</div>`); },
    );
  }

  function originLine(n) {
    // Ungrounded nodes (no origin block from build_dashboard) render nothing —
    // never a fabricated "introduced by".
    if (!n.origin) return "";
    const label = esc(n.origin.display || n.origin.key || "source");
    const link = n.origin.url
      ? `<a href="${esc(n.origin.url)}" target="_blank" rel="noopener">${label}</a>`
      : label;
    return `<div class="g-sec g-origin">Introduced by ${link} <span class="chip">${esc(n.origin.source)}</span></div>`;
  }

  function nodePanel(id, s) {
    const n = nodeById.get(id) || { id, type: "untyped", degree: 0 };
    const incident = s.edges.filter((e) => e.subject === id || e.object === id);
    // Read from the focused node outward: "uses → X" (it is the subject) or
    // "X outperforms (CMC) →" (it is the object, the relation named with its
    // metric when it has one). Merged edges show their claim count.
    // Edges whose first claim carries a number sort first — a materials
    // scientist scanning relations sees the value without opening the claim.
    // The number that speaks for the edge, not the claim's first number: a
    // claim states several unrelated quantities, and numbers[0] labelled
    // "hosts → hybridised exciton states" with a PL redshift.
    const evidenceNumber = (e) => {
      const nums = claimOf(e.claim_id).numbers;
      return pickEvidenceNumber(nums, e.subject, e.object);
    };
    const rels = incident
      .slice()
      .sort((a, b) => (evidenceNumber(a) ? 0 : 1) - (evidenceNumber(b) ? 0 : 1))
      .map((e) => {
        const i = s.edges.indexOf(e);
        const rel = `<span class="mono">${esc(relLabel(e))}</span>`;
        const dir = e.subject === id
          ? `${rel} → <strong>${esc(labelOf(e.object))}</strong>`
          : `<strong>${esc(labelOf(e.subject))}</strong> ${rel} →`;
        const n = e.weight > 1 ? ` <span class="g-rel-n">×${e.weight}</span>` : "";
        const num = evidenceNumber(e);
        const val = num
          ? `<span class="g-val"> · ${esc(clip(num.quantity))} = ${esc(num.value)}</span>`
          : "";
        const quals = qualText(e);
        const qual = quals ? `<span class="g-val"> · ${esc(quals)}</span>` : "";
        return `<li><button class="g-rel-btn" data-i="${i}">${dir}${n}${val}${qual}</button></li>`;
      }).join("");
    const isMod = isModuleNode(n.id);
    return `
      <div class="g-panel-head"><span class="dot" style="background:${typeColor(n.type)};width:11px;height:11px;border-radius:50%"></span>
        <strong>${esc(labelOf(n.id))}</strong> <span class="chip">${esc(humanize(n.type))}</span>
        <span class="muted" style="font-size:12px">${isMod ? `${fmt(n.degree)} claim edges` : `degree ${fmt(n.degree)}`}</span></div>
      ${isMod ? modulePanelSec(n, incident) : originLine(n)}
      <div class="g-sec"><h4>Relations (${incident.length})</h4><ul class="g-rels">${rels || '<li class="muted">none under filters</li>'}</ul></div>
      ${isMod ? "" : `<a href="#/claims?q=${encodeURIComponent(n.id)}">Search claims for ${esc(n.id)} →</a>`}`;
  }

  // A module node: its source set, and its genes in the corpus. A gene that a
  // drawn edge into this module reaches is listed first and marked.
  function modulePanelSec(n, incident) {
    const m = n.module || {};
    const reached = new Map();
    for (const e of incident) {
      for (const g of moduleEdgeDetail(e, modAll.detail).genes) reached.set(g.gene, (reached.get(g.gene) || 0) + g.claims.length);
    }
    const genes = [...(m.genes || [])].sort((a, b) => (reached.get(b) || 0) - (reached.get(a) || 0) || labelOf(a).localeCompare(labelOf(b)));
    const list = genes.map((g) => geneBtn(g, reached.has(g) ? ` <span class="g-rel-n">×${reached.get(g)}</span>` : "")).join(" ");
    return `<div class="g-sec g-module-src">${esc(m.label || m.collection || "")} gene set <a href="${esc(m.url || "#")}" target="_blank" rel="noopener">${esc(m.id || "")}</a>, ${fmt(m.size)} genes${m.source ? ` <span class="muted">(${esc(m.source)})</span>` : ""}
        ${m.description ? `<div class="muted" style="font-size:12px;margin-top:4px">${esc(m.description)}</div>` : ""}</div>
      <div class="g-sec"><h4>Genes in the corpus (${fmt(genes.length)}; ${fmt(reached.size)} with an edge here)</h4><div class="g-gene-list">${list || '<span class="muted">none</span>'}</div></div>`;
  }

  const panelHint = () =>
    `<div class="inspector-empty"><p class="inspector-empty-title">Nothing selected</p><p>Click a node to focus its neighbourhood, or an edge to see the claim behind it.</p></div>`;

  function draw() {
    const s = sub();
    const focused = state.focus && nodeById.has(state.focus);
    const count = root.querySelector("#g-count");
    const cut = activeCut();
    const more = nextEdgeBudget(state.budget);
    const edgesText = s.dropped
      ? `the ${fmt(s.edges.length)} best-supported of ${fmt(s.edgesBefore)} edges · <a href="#" id="g-more">${more > 0 ? `show ${fmt(more)}` : "show every edge"}</a>`
      : `${fmt(s.edges.length)} edges`;
    if (focused) {
      count.innerHTML = `focused on <strong>${esc(isModuleNode(state.focus) ? labelOf(state.focus) : state.focus)}</strong> · ${fmt(Math.max(0, s.nodes.length - 1))} neighbours${s.truncated ? " (top by degree)" : ""}${s.dropped ? ` · ${edgesText}` : ""} · <a href="#" id="g-clear">back to overview</a>`;
    } else {
      const scope = cut > 1
        ? `${fmt(s.nodes.length)} of ${fmt(graph.nodes.length)} nodes · ${edgesText} · degree ≥ ${cut} · <a href="#" id="g-all">show all</a>`
        : `${fmt(s.nodes.length)} nodes · ${edgesText}`;
      count.innerHTML = `${scope} · click a node to focus`;
    }
    if (state.modules && modAll) {
      const mv = curMod();
      count.insertAdjacentHTML("beforeend", ` · gene modules on: ${fmt(mv.hidden)} expression edges folded into ${fmt(mv.nodes.length)} module${mv.nodes.length === 1 ? "" : "s"}`);
    }
    const availW = Math.max(820, (canvas.clientWidth || 1000) - 12);
    canvas.innerHTML = s.nodes.length ? renderSVG(s, availW) : `<div class="empty">No relations match these filters.</div>`;
    if (focused) showPanel(() => nodePanel(state.focus, s));
    else { panelToken++; panel.innerHTML = panelHint(); }
    if (s.nodes.length) wire(s);
    const clr = root.querySelector("#g-clear");
    if (clr) clr.addEventListener("click", (ev) => { ev.preventDefault(); state.focus = ""; syncHash(); draw(); });
    const all = root.querySelector("#g-all");
    if (all) all.addEventListener("click", (ev) => { ev.preventDefault(); setDeg(1); });
    const moreLink = root.querySelector("#g-more");
    if (moreLink) moreLink.addEventListener("click", (ev) => { ev.preventDefault(); setBudget(nextEdgeBudget(state.budget)); });
  }

  function setDeg(k) {
    state.deg = k;
    root.querySelector("#gf-deg").value = String(k);
    syncHash();
    draw();
  }

  function setBudget(b) {
    state.budget = b;
    const sel = root.querySelector("#gf-edges");
    if (![...sel.options].some((o) => o.value === String(b))) sel.insertAdjacentHTML("beforeend", opts([String(b)], "", (v) => budgetLabel(+v)));
    sel.value = String(b);
    syncHash();
    draw();
  }

  // The legend chips call this; wire() points it at the current canvas.
  let setHover = () => {};

  function wire(s) {
    const svg = canvas.querySelector(".graph-svg");
    const hotEdges = svg.querySelector(".g-hot-edges");
    const hotNodes = svg.querySelector(".g-hot-nodes");
    // Index the drawn elements once per draw, so a hover touches only the
    // hovered node's own edges and neighbours: O(degree), never a scan of
    // every element (that scan cost 54 ms of script per hover on 34k edges).
    const nodeEl = new Map();
    for (const g of svg.querySelectorAll(".g-nodes > .g-node")) nodeEl.set(g.getAttribute("data-id"), g);
    const edgeEl = [...svg.querySelectorAll(".g-edges > .g-edge")];
    const incident = new Map();
    const byRel = new Map();
    s.edges.forEach((e, i) => {
      push(incident, e.subject, i);
      if (e.object !== e.subject) push(incident, e.object, i);
      push(byRel, e.relation, i);
    });
    // Draw copies of edges `idx` and of the nodes they touch (plus `also`).
    function light(idx, also) {
      const ends = new Set(also);
      const ef = document.createDocumentFragment();
      for (const i of idx) {
        const el = edgeEl[i];
        if (!el) continue;
        const c = el.cloneNode(true);
        c.classList.add("hot");
        ef.appendChild(c);
        ends.add(s.edges[i].subject);
        ends.add(s.edges[i].object);
      }
      const nf = document.createDocumentFragment();
      for (const id of ends) {
        const g = nodeEl.get(id);
        if (!g) continue;
        const c = g.cloneNode(true);
        c.classList.add("hot");
        c.removeAttribute("tabindex");
        c.removeAttribute("role");
        nf.appendChild(c);
      }
      hotEdges.replaceChildren(ef);
      hotNodes.replaceChildren(nf);
      svg.classList.add("has-hover");
    }
    function clear() {
      svg.classList.remove("has-hover");
      hotEdges.replaceChildren();
      hotNodes.replaceChildren();
    }
    // A hover key: "n:<id>" (a node), "r:<relation>" (a legend chip), or "".
    // Mouse moves arrive faster than frames; only the last key of a frame is drawn.
    let shown = "", want = "", frame = 0;
    const apply = () => {
      frame = 0;
      if (want === shown || !svg.isConnected) return;
      shown = want;
      if (!want) clear();
      else if (want.startsWith("n:")) { const id = want.slice(2); light(incident.get(id) || [], [id]); }
      else light(byRel.get(want.slice(2)) || [], []);
    };
    setHover = (key) => {
      want = key;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    const nodeOf = (ev) => {
      const g = ev.target.closest && ev.target.closest(".g-node");
      return g && g.parentNode && g.parentNode.classList.contains("g-nodes") ? g : null;
    };
    // One set of listeners on the canvas, not three per node and edge.
    svg.addEventListener("mouseover", (ev) => {
      const g = nodeOf(ev);
      setHover(g ? `n:${g.getAttribute("data-id")}` : "");
    });
    svg.addEventListener("mouseleave", () => setHover(""));
    svg.addEventListener("click", (ev) => {
      const g = nodeOf(ev);
      if (g) { state.focus = g.getAttribute("data-id"); syncHash(); draw(); return; }
      const ln = ev.target.closest(".g-edge");
      if (ln) { const e = s.edges[+ln.getAttribute("data-i")]; showPanel(() => edgePanel(e)); }
    });
    svg.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const g = nodeOf(ev);
      if (g) { ev.preventDefault(); state.focus = g.getAttribute("data-id"); syncHash(); draw(); }
    });
    panel.onclick = (ev) => {
      const btn = ev.target.closest(".g-rel-btn");
      if (btn) { const e = s.edges[+btn.getAttribute("data-i")]; showPanel(() => edgePanel(e)); return; }
      const gene = ev.target.closest(".g-gene-btn");
      if (gene && nodeById.has(gene.getAttribute("data-focus"))) { state.focus = gene.getAttribute("data-focus"); syncHash(); draw(); }
    };
  }

  function syncHash() {
    const p = new URLSearchParams();
    for (const k of ["focus", "type", "rel", "layer", "q"]) if (state[k]) p.set(k, state[k]);
    if (state.deg !== autoDeg) p.set("deg", String(state.deg)); // the auto cut is the default, so only a chosen one is a link
    if (state.budget !== DEFAULT_EDGE_BUDGET) p.set("edges", String(state.budget));
    if (state.modules) p.set("modules", state.module === IMMUNE_PICK ? "1" : state.module || "all");
    const q = p.toString();
    history.replaceState(null, "", `#/graph${q ? "?" + q : ""}`);
  }

  root.querySelector("#gf-deg").addEventListener("change", (e) => setDeg(parseInt(e.target.value, 10) || 1));
  root.querySelector("#gf-type").addEventListener("change", (e) => { state.type = e.target.value; syncHash(); draw(); });
  root.querySelector("#gf-rel").addEventListener("change", (e) => { state.rel = e.target.value; syncHash(); draw(); });
  root.querySelector("#gf-layer").addEventListener("change", (e) => { state.layer = e.target.value; syncHash(); draw(); });
  root.querySelector("#gf-edges").addEventListener("change", (e) => setBudget(parseInt(e.target.value, 10) || 0));
  const modToggle = root.querySelector("#gf-modules");
  if (modToggle) {
    const modPick = root.querySelector("#gf-module");
    modPick.addEventListener("change", (e) => {
      state.module = e.target.value;
      // A focused module that the new pick leaves out loses the focus.
      const inPick = (id) =>
        !state.module || (state.module === IMMUNE_PICK ? IMMUNE_MODULES.includes(id) : id === state.module);
      if (isModuleNode(state.focus) && !inPick(state.focus.slice("module:".length))) state.focus = "";
      syncHash();
      draw();
    });
    modToggle.addEventListener("change", (e) => {
      state.modules = e.target.checked;
      modPick.style.display = state.modules ? "" : "none";
      // A focused module node has no place in the plain graph.
      if (!state.modules && isModuleNode(state.focus)) state.focus = "";
      syncHash();
      draw();
    });
  }
  // A search redraws after a short pause, not on every key: one letter can
  // match thousands of edges, and each draw rebuilds the SVG.
  let qTimer = 0;
  root.querySelector("#gf-q").addEventListener("input", (e) => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { state.q = e.target.value; syncHash(); draw(); }, 250);
  });
  root.querySelector("#gf-reset").addEventListener("click", () => {
    clearTimeout(qTimer);
    Object.assign(state, { focus: "", type: "", rel: "", layer: "", q: "", deg: autoDeg, budget: DEFAULT_EDGE_BUDGET, modules: false });
    state.module = IMMUNE_PICK;
    if (modToggle) {
      modToggle.checked = false;
      root.querySelector("#gf-module").style.display = "none";
    }
    for (const el of root.querySelectorAll(".toolbar select")) el.value = "";
    if (modToggle) root.querySelector("#gf-module").value = IMMUNE_PICK;
    root.querySelector("#gf-deg").value = String(autoDeg);
    root.querySelector("#gf-edges").value = String(DEFAULT_EDGE_BUDGET);
    root.querySelector("#gf-q").value = "";
    syncHash();
    draw();
  });

  draw();
  // Fetch the claims when the browser is idle, so the first click on an edge
  // seldom waits; the drawing above did not need them.
  const prefetch = () => claimStore(getDomain());
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(prefetch, { timeout: 3000 });
  else setTimeout(prefetch, 1500);
}
