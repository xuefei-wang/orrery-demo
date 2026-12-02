// Overview: one domain at a glance.
//   header          what the map is and how many papers it reads
//   main entities   the entities with the most arrows
//   built from      the funnel from papers to kept arrows
//   details         entity types, relations, layers (closed)
// It reads meta.json and graph.json, never claims.json: that file is up to
// ~70 MB on the big domains.
import { load, loadDomains, getDomain, fmt, makeTypeColor, humanize } from "../data.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const q = (s) => encodeURIComponent(s);
const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

// One row per entry. `colorFn` gives the bar the colour that the graph uses
// for the same key; without it the bar is the neutral accent.
const bars = (obj, colorFn) => {
  const max = Math.max(1, ...Object.values(obj));
  return Object.entries(obj)
    .map(
      ([k, v]) => `
      <div class="bar-row">
        <div class="lbl" title="${esc(k)}">${esc(humanize(k))}</div>
        <div><div class="bar" style="width:${(v / max) * 100}%;${
          colorFn ? `background:${colorFn(k)}` : ""
        }"></div></div>
        <div class="val">${fmt(v)}</div>
      </div>`,
    )
    .join("");
};

// Section heading with an optional lead paragraph.
const head = (id, text, sub = "") => `
  <h2 id="${id}">${esc(text)}</h2>${sub ? `<p class="ov-sub">${sub}</p>` : ""}`;

// "Curated, quote-anchored knowledge base of the arXiv papers on X" -> "X".
function shortDescription(desc) {
  const s = String(desc || "")
    .replace(/^(curated,\s*)?quote-anchored knowledge base of\s+(the\s+(arxiv\s+)?papers\s+(on|cited in)\s+)?/i, "")
    .trim();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

// ---- Main entities --------------------------------------------------------

// Display label: the node label, else the id without its organism suffix;
// a long organism qualifier at the end becomes its common name.
const ORGANISM_SHORT = {
  "Homo sapiens": "human",
  "Mus musculus": "mouse",
  "Rattus norvegicus": "rat",
  "Danio rerio": "zebrafish",
  "Drosophila melanogaster": "fly",
  "Caenorhabditis elegans": "worm",
  "Saccharomyces cerevisiae": "yeast",
  "ortholog group, organism not stated": "ortholog group",
};
const nodeLabel = (n) =>
  (n.label || String(n.id).split("@")[0]).replace(/\(([^()]+)\)$/, (_, o) => `(${ORGANISM_SHORT[o] || o})`);

const MAX_ENTITIES = 8;

// The MAX_ENTITIES nodes with the most edges, untyped nodes left out.
// Ties break on the id, so the list is stable.
function entitySection(graph, typeColor) {
  const top = (graph?.nodes || [])
    .filter((n) => n.type && n.type !== "untyped")
    .sort((a, b) => (b.degree || 0) - (a.degree || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_ENTITIES);
  if (!top.length) return "";
  return `
    <section class="ov-sec" aria-labelledby="ent-h">
      ${head("ent-h", "Main entities", "The entities with the most arrows. Open one in the graph, or search every claim.")}
      <div class="ov-hubs">${top
        .map(
          (n) => `<a class="chip ov-hub" href="#/graph?focus=${q(n.id)}" title="${esc(humanize(n.type))}">
            <span class="dot" style="background:${typeColor(n.type)}"></span>${esc(nodeLabel(n))}
            <span class="ov-hub-n">${plural(n.degree || 0, "arrow")}</span></a>`,
        )
        .join("")}
        <a class="ov-hub-all" href="#/claims">Search all claims →</a>
      </div>
    </section>`;
}

// ---- What the map is built from -------------------------------------

function builtFromSection(m) {
  const e = m.edges;
  const grounded = m.identity !== "none";
  const keptLabel = grounded ? "kept arrows (grounded)" : "kept arrows (resolved)";
  const funnel = {
    papers: m.papers,
    "claims extracted": m.claims,
    "candidate arrows": e.input,
    [keptLabel]: e.kept,
  };
  // The candidate bar is split into its three outcomes, so the losses are
  // visible in the bar itself.
  const input = Math.max(1, e.input || 0);
  const maxF = Math.max(1, ...Object.values(funnel));
  const seg = (k, cls, label) =>
    k ? `<div class="bar ${cls}" style="width:${(k / input) * 100}%" title="${esc(label)}: ${fmt(k)}"></div>` : "";
  const funnelHtml = Object.entries(funnel)
    .map(([k, v]) => {
      const bar =
        k === "candidate arrows"
          ? `<div class="bar-stack" style="width:${(v / maxF) * 100}%">${seg(e.kept, "ok", "kept")}${seg(
              e.unresolved,
              "warn",
              "unresolved",
            )}${seg(e.rejected, "bad", "rejected")}</div>`
          : `<div class="bar${k === keptLabel ? " ok" : ""}" style="width:${(v / maxF) * 100}%"></div>`;
      return `<div class="bar-row"><div class="lbl" title="${esc(k)}">${esc(k)}</div><div>${bar}</div><div class="val">${fmt(v)}</div></div>`;
    })
    .join("");
  const notRead = m.corpus_papers && m.corpus_papers > m.papers ? m.corpus_papers - m.papers : 0;
  const stat = (v, k) => `<div><div class="n">${fmt(v)}</div><div class="k">${k}</div></div>`;
  return `
    <section class="ov-sec" aria-labelledby="built-h">
      ${head(
        "built-h",
        "What the map is built from",
        `A model extracts claims from each paper and checks each claim against the source text. Each arrow links to the claims it comes from.
         ${grounded
           ? "Both entities of a kept arrow map to a reference entity."
           : "Both entities of a kept arrow map to a curated canonical name. No external identifier covers this field, so no entity is grounded outside the corpus."}
         The losses stay visible.`,
      )}
      <div class="ov-stats">
        ${stat(m.papers, `papers with claims${notRead ? ` <span class="muted">of ${fmt(m.corpus_papers)} selected</span>` : ""}`)}
        ${stat(m.claims, "checked claims")}
        ${stat(e.kept, "kept arrows")}
        ${stat(m.nodes.total, "entities")}
        ${stat(m.reference_entities, grounded ? "reference entities" : "canonical names")}
      </div>
      <div class="card funnel ov-funnel">
        ${funnelHtml}
        <div class="funnel-key">
          <span class="legend-label">Of ${plural(e.input, "candidate arrow")}</span>
          <span><span class="key ok"></span><b>${fmt(e.kept)}</b> kept<span class="muted"> (both entities
            ${grounded ? "grounded" : "map to a canonical name"})</span></span>
          <span><span class="key warn"></span><b>${fmt(e.unresolved)}</b> unresolved<span class="muted"> (an entity
            has no canonical name yet; we can recover these)</span></span>
          <span><span class="key bad"></span><b>${fmt(e.rejected)}</b> rejected<span class="muted"> (an entity is
            not in the claim's evidence)</span></span>
        </div>
        <p class="funnel-note">${notRead ? `${plural(notRead, "selected paper")} gave no claims, because we could not read a full text. ` : ""}${plural(
          m.nodes.untyped || 0,
          "entity",
          "entities",
        )} of ${fmt(m.nodes.total)} have no type yet.</p>
      </div>
    </section>`;
}

// ---- Details -----------------------------------------------------------

function detailsSection(m, typeColor) {
  const cols = [
    ["Entities by type", m.nodes.by_type, typeColor],
    ["Relations", m.relations],
    ["Layers", m.layers],
  ].filter(([, obj]) => obj && Object.keys(obj).length);
  if (!cols.length) return "";
  return `
    <details class="ov-details">
      <summary>Details: entity types, relations${m.layers && Object.keys(m.layers).length ? " and layers" : ""}</summary>
      <div class="grid ov-cols">${cols
        .map(([h, obj, fn]) => `<section><h3>${esc(h)}</h3><div class="card">${bars(obj, fn)}</div></section>`)
        .join("")}</div>
    </details>`;
}

export async function render(root) {
  // graph.json feeds the main entities; when it fails to load, they are left out.
  const [m, graph, domains] = await Promise.all([load("meta"), load("graph").catch(() => null), loadDomains()]);
  const dom = domains.find((d) => d.name === getDomain()) || {};
  const title = dom.title || "Knowledge Base";
  const desc = shortDescription(dom.description);
  const typeColor = makeTypeColor(Object.keys(m.nodes.by_type || {}));

  root.innerHTML = `
    <header class="ov-head">
      <h1>${esc(title)}</h1>
      <p class="ov-lead">A map of experimental evidence from ${plural(m.papers, "paper")}.${desc ? ` <span class="muted">${esc(desc)}</span>` : ""}</p>
    </header>
    ${entitySection(graph, typeColor)}
    ${builtFromSection(m)}
    ${detailsSection(m, typeColor)}`;
}
