import { load, loadDomains, getDomain, fmt, makeTypeColor, humanize } from "../data.js";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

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

export async function render(root) {
  const m = await load("meta");
  const e = m.edges;
  const domains = await loadDomains();
  const title = (domains.find((d) => d.name === getDomain()) || {}).title || "Knowledge Base";
  const typeColor = makeTypeColor(Object.keys(m.nodes.by_type || {}));
  const axisColor = makeTypeColor(m.lenses.kept); // matches Claims + Lenses
  const grounded = m.identity !== "none";
  const corpus = m.corpus_papers && m.corpus_papers > m.papers
    ? ` of ${fmt(m.corpus_papers)} selected (${fmt(m.corpus_papers - m.papers)} without a readable full text yield no claims)`
    : "";
  const keptLabel = grounded ? "grounded edges (kept)" : "resolved edges (kept)";
  const funnel = {
    "papers": m.papers,
    "claims extracted": m.claims,
    "candidate edges": e.input,
    [keptLabel]: e.kept,
  };
  // The candidate-edge bar is split into its three outcomes, so the losses
  // are visible in the bar itself.
  const input = Math.max(1, e.input || 0);
  const maxF = Math.max(1, ...Object.values(funnel));
  const seg = (n, cls, label) =>
    n ? `<div class="bar ${cls}" style="width:${(n / input) * 100}%" title="${esc(label)}: ${fmt(n)}"></div>` : "";
  const funnelHtml = Object.entries(funnel)
    .map(([k, v]) => {
      const bar =
        k === "candidate edges"
          ? `<div class="bar-stack" style="width:${(v / maxF) * 100}%">${seg(e.kept, "ok", "kept")}${seg(
              e.unresolved,
              "warn",
              "unresolved",
            )}${seg(e.rejected, "bad", "rejected")}</div>`
          : `<div class="bar${k === keptLabel ? " ok" : ""}" style="width:${(v / maxF) * 100}%"></div>`;
      return `<div class="bar-row"><div class="lbl" title="${esc(k)}">${esc(k)}</div><div>${bar}</div><div class="val">${fmt(v)}</div></div>`;
    })
    .join("");

  root.innerHTML = `
    <h1>${esc(title)}</h1>
    <p class="lead">A knowledge graph mined from ${fmt(m.papers)} papers${corpus}.
      This is what the corpus currently supports — losses are shown, not hidden.</p>
    <details class="how"><summary>How to read this</summary>
      <p>Every claim is extracted and adjudicated against the source text, every edge
      endpoint ${grounded
        ? "grounded to a reference entity"
        : "resolved to a curated canonical name — no external identifier covers this field, so nothing here is grounded outside the corpus"}.</p>
    </details>

    <div class="grid stat-row">
      <div class="card stat"><div class="n">${fmt(m.papers)}</div><div class="k">papers${m.corpus_papers && m.corpus_papers > m.papers ? ` <span class="dim">/ ${fmt(m.corpus_papers)}</span>` : ""}</div></div>
      <div class="card stat"><div class="n">${fmt(m.claims)}</div><div class="k">adjudicated claims</div></div>
      <div class="card stat"><div class="n">${fmt(e.kept)}</div><div class="k">${grounded ? "grounded" : "resolved"} edges</div></div>
      <div class="card stat"><div class="n">${fmt(m.nodes.total)}</div><div class="k">entities (nodes)</div></div>
      <div class="card stat"><div class="n">${fmt(m.reference_entities)}</div><div class="k">${grounded ? "reference canonicals" : "canonical names (ungrounded)"}</div></div>
    </div>

    <h2>From paper to ${grounded ? "grounded" : "resolved"} edge</h2>
    <div class="card funnel">
      ${funnelHtml}
      <div class="funnel-key">
        <span class="legend-label">Of ${fmt(e.input)} candidate edges</span>
        <span><span class="key ok"></span><b>${fmt(e.kept)}</b> kept<span class="muted"> (both endpoints
          ${grounded ? "grounded" : "resolved to a canonical name"})</span></span>
        <span><span class="key warn"></span><b>${fmt(e.unresolved)}</b> unresolved<span class="muted"> (endpoint not yet mapped to a
          canonical — recoverable)</span></span>
        <span><span class="key bad"></span><b>${fmt(e.rejected)}</b> rejected<span class="muted"> (endpoint absent
          from the claim's evidence)</span></span>
      </div>
      <p class="funnel-note">${fmt(m.nodes.untyped)} of ${fmt(m.nodes.total)} nodes are still untyped.</p>
    </div>

    <div class="grid ov-cols">
      <section><h2>Entities by type</h2><div class="card">${bars(m.nodes.by_type, typeColor)}</div></section>
      <section><h2>Relations</h2><div class="card">${bars(m.relations)}</div></section>
      <section><h2>Layers</h2><div class="card">${bars(m.layers)}</div></section>
    </div>

    <h2>Lenses</h2>
    <p class="ov-sub">An axis earns a lens only if it covers enough of the corpus with a
      non-degenerate spread. ${fmt(m.lenses.kept.length)} earned a lens;
      ${fmt(m.lenses.rejected.length)} did not.</p>
    <div class="card ov-lenses">
      <div class="ov-lens-row"><span class="legend-label">Earned</span>${m.lenses.kept
        .map((x) => `<span class="chip"><span class="dot" style="background:${axisColor(x)}"></span>${esc(x)}</span>`)
        .join(" ")}</div>
      ${m.lenses.rejected.length ? `<div class="ov-lens-row ov-rejected"><span class="legend-label">Rejected</span>
        ${m.lenses.rejected.map((r) => `<span>${esc(r.axis)} <span class="mono">(${esc(r.reason)})</span></span>`).join(" · ")}</div>` : ""}
    </div>
    <p class="ov-next">
      Explore the network in <a href="#/graph">Graph</a>, read the evidence in
      <a href="#/claims">Claims</a>, or see the lens distributions in
      <a href="#/lenses">Lenses</a>.
    </p>`;
}
