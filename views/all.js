// All-domains page: a search over entity names that occur in two or more
// papers (matched by name over every domain), and a claim search over the
// domains' search.json files. Every string that comes from data goes through
// esc() before it enters HTML, and every string in a link goes through
// encodeURIComponent.
import { load, loadFrom, fmt } from "../data.js";

const ENTITY_HITS = 50; // entity names shown per query
const CLAIM_HITS = 200; // the claim search stops at this many hits
const DOMAIN_STEP = 10; // domains searched per "load more" click
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const enc = encodeURIComponent;
const domainHref = (name, hash = "") => `../${enc(name)}/${hash}`;

export async function render(root, params = {}) {
  const [domains, entities, meta] = await Promise.all([
    load("domains"),
    load("entities"),
    load("meta").catch(() => ({})),
  ]);
  const byName = new Map(domains.map((s) => [s.name, s]));
  const domainTitle = (n) => (byName.get(n) || {}).title || n;

  root.innerHTML = `
    <h1>All domains</h1>
    <p class="lead">One search over the entities and claims of every domain.
      ${fmt(domains.length)} domains · ${fmt(meta.papers)} papers · ${fmt(meta.claims)} claims.</p>
    <p><a href="../">List of domains</a></p>
    <h2>Search</h2>
    <p class="muted">Type a name or a phrase. Entities are names in two or more papers.
      Claims come from the supported claims of each domain.</p>
    <input type="search" id="fam-q" placeholder="Search entities and claims…" value="${esc(params.q || "")}" style="min-width:320px"/>
    <h3>Entities</h3>
    <div id="fam-entities" class="muted"></div>
    <h3>Claims</h3>
    <div id="fam-claims" class="muted"></div>
    <div id="fam-more"></div>`;

  const qEl = root.querySelector("#fam-q");
  const entEl = root.querySelector("#fam-entities");
  const claimEl = root.querySelector("#fam-claims");
  const moreEl = root.querySelector("#fam-more");
  let run = 0; // a newer query supersedes an older one that is still loading

  const matchEntities = (q) => {
    const needle = q.toLowerCase();
    return entities.filter((e) => e.name.toLowerCase().includes(needle));
  };

  function renderEntities(hits, total) {
    if (!hits.length) {
      entEl.innerHTML = `<div class="empty">No entity matches.</div>`;
      return;
    }
    entEl.innerHTML =
      hits
        .map((e) => {
          const links = Object.keys(e.domains || {})
            .sort()
            .map(
              (m) =>
                `<a href="${domainHref(m, `#/graph?focus=${enc(e.name)}`)}">${esc(domainTitle(m))}</a> <span class="muted">(${fmt(e.domains[m].papers)})</span>`,
            )
            .join(" · ");
          return `<div class="fam-entity"><strong>${esc(e.name)}</strong> <span class="chip">${esc(e.type)}</span>
            <span class="muted mono">${fmt(e.papers)} papers</span><div>${links}</div></div>`;
        })
        .join("") +
      (total > hits.length ? `<div class="muted">First ${hits.length} of ${fmt(total)} matches.</div>` : "");
  }

  // Domains to search: all of them when there are at most DOMAIN_STEP, else
  // the domains of the matched entities. "Load more" adds the next DOMAIN_STEP.
  async function searchClaims(q, order, mine) {
    const needle = q.toLowerCase();
    const hits = [];
    let searched = 0;
    let missing = 0;
    for (const name of order) {
      const rows = await loadFrom(name, "search").catch(() => null);
      if (mine !== run) return null;
      if (!rows) {
        missing += 1;
        continue;
      }
      searched += 1;
      for (const r of rows) {
        if ((r.text || "").toLowerCase().includes(needle)) {
          hits.push({ domain: name, ...r });
          if (hits.length >= CLAIM_HITS) return { hits, searched, missing, capped: true };
        }
      }
    }
    return { hits, searched, missing, capped: false };
  }

  async function update() {
    const q = qEl.value.trim();
    const mine = ++run;
    if (q.length < 2) {
      entEl.innerHTML = "";
      claimEl.innerHTML = `<div class="empty">Type at least two characters.</div>`;
      moreEl.innerHTML = "";
      return;
    }
    const matched = matchEntities(q);
    renderEntities(matched.slice(0, ENTITY_HITS), matched.length);

    const all = domains.map((s) => s.name);
    const picked =
      all.length <= DOMAIN_STEP
        ? all
        : all.filter((n) => matched.some((e) => e.domains && n in e.domains));
    const rest = all.filter((n) => !picked.includes(n));
    claimEl.innerHTML = `<div class="empty">Searching ${picked.length} domain(s)…</div>`;
    moreEl.innerHTML = "";
    let order = picked;
    let pending = rest;

    const show = async () => {
      const res = await searchClaims(q, order, mine);
      if (!res) return;
      const note = `${fmt(res.hits.length)} claim(s)${res.capped ? ` (stopped at ${CLAIM_HITS})` : ""} in ${fmt(res.searched)} domain(s)${res.missing ? `, ${fmt(res.missing)} without a search file` : ""}`;
      claimEl.innerHTML = res.hits.length
        ? `<div class="muted">${note}</div>` +
          res.hits
            .map(
              (h) => `<div class="fam-claim"><a href="${domainHref(h.domain, `#/claims?claim=${enc(h.id)}`)}">${esc(domainTitle(h.domain))} · ${esc(h.key)}</a>
                <div>${esc(h.text)}</div></div>`,
            )
            .join("")
        : `<div class="empty">No claim matches. ${note}.</div>`;
      moreEl.innerHTML =
        pending.length && !res.capped
          ? `<button id="fam-more-btn" class="btn">Load more (${fmt(pending.length)} domain(s) not searched)</button>`
          : "";
      const btn = moreEl.querySelector("#fam-more-btn");
      if (btn)
        btn.addEventListener("click", () => {
          order = [...order, ...pending.slice(0, DOMAIN_STEP)];
          pending = pending.slice(DOMAIN_STEP);
          claimEl.innerHTML = `<div class="empty">Searching ${order.length} domain(s)…</div>`;
          show();
        });
    };
    await show();
  }

  let timer = 0;
  qEl.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(update, 200);
  });
  if (qEl.value) update();
  else claimEl.innerHTML = `<div class="empty">Type at least two characters.</div>`;
}
