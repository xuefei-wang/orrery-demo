// The evidence fan of the Graph tab: one entity in the centre, the arrows
// into it on the left (upstream), the arrows out of it on the right
// (downstream), grouped by relation and sorted by papers per arrow.
//
// mountFan(el, data, opts) draws one SVG sized to `el` (taller when the rows
// need it; `el` scrolls). data: {id, label {main, sub}, typeName, up, down
// (graph-model.js fanSide), upPapers, downPapers, totalArrows, totalPapers,
// maxN, module}. opts: {labelOf(id), onFocus(id),
// onArrow({s, r, o}), onMore("up" | "down"), highlight: tripleKey | "",
// tripleKey(s, r, o)}.
//
// All connectors have one colour and one width, so no connector is lost
// behind a heavier one. They end spread over the height of the centre card.
// Pointing at a row brings its connector to the front and dims the others.
import { esc, textWidth, clipToWidth, serifFamily } from "./atlas.js";

const relText = (r) => String(r).replace(/_/g, " ");

const BAR = 0; // no bar: the row shows its paper count only
const LAB = 12.5; // row label font size
const SUB = 10; // organism tag font size

export function mountFan(el, data, opts) {
  const serif = serifFamily();
  let lastW = 0;

  function draw() {
    const t0 = performance.now();
    const W = Math.max(560, el.clientWidth || 900);
    const Hview = el.clientHeight || 700;
    lastW = el.clientWidth;
    const cx = W / 2;
    const L = data.label;
    // Focus card: as wide as its name, within bounds.
    const cardFs = L.main.length > 18 ? 15 : 22;
    const cardMain = clipToWidth(L.main, 220, cardFs, 600, { family: serif });
    const stats = `${data.totalArrows.toLocaleString()} arrows · ${data.totalPapers.toLocaleString()} papers`;
    const cardW = Math.max(150, Math.min(260, Math.max(textWidth(cardMain, cardFs, 600, { family: serif }) + 40, textWidth(stats, 11) + 24)));
    const cardH = 92;
    // Row geometry: [label][count] -> connector -> card, mirrored on the right.
    const countW = Math.max(16, textWidth(String(data.maxN.toLocaleString()), 11, 600)) + 2;
    const labOff = 8 + BAR + 6 + countW + 8;
    const half = W / 2 - cardW / 2 - 16;
    const rowsOf = (sd) => sd.groups.flatMap((g) => g.rows);
    const rowText = (oid) => opts.labelOf(oid);
    const widest = (sd) => Math.max(0, ...rowsOf(sd).map((r) => {
      const R = rowText(r._other);
      return textWidth(R.main, LAB) + (R.sub ? 4 + textWidth(R.sub, SUB) : 0);
    }));
    for (const sd of [data.up, data.down]) for (const r of rowsOf(sd)) r._other = sd === data.up ? r.s : r.o;
    const labMax = Math.max(60, Math.min(Math.max(widest(data.up), widest(data.down)), half - labOff - 40));
    const gap = Math.max(40, Math.min(150, half - labOff - labMax));
    const lines = (sd) => sd.groups.reduce((a, g) => a + g.rows.length + 1.3, 0) + (sd.rest ? 1.4 : 0);
    const top = 70, minBottom = Hview - 50;
    const maxLines = Math.max(lines(data.up), lines(data.down), 1);
    const rowH = Math.max(18, Math.min(24, (minBottom - top) / maxLines));
    const H = Math.max(Hview, top + maxLines * rowH + 60);
    const bottom = H - 50;
    // A long list ("Show all") keeps the card at the top, so the card and the
    // strongest rows of both sides stay on the first screen.
    const tall = H > Hview * 1.6;
    const fy = tall ? top + cardH / 2 + 20 : Math.max(top + cardH / 2 + 20, (top + bottom) / 2);
    let s = "", conn = "";
    for (const [sd, dir] of [[data.up, -1], [data.down, 1]]) {
      const colEdge = cx + dir * (cardW / 2 + gap);
      const anchor = dir < 0 ? "end" : "start";
      // Room for text that starts at colEdge and runs outward.
      const room = Math.max(60, dir < 0 ? colEdge - 12 : W - colEdge - 12);
      const total = lines(sd) * rowH;
      let y = Math.max(top + rowH, fy - total / 2 + rowH);
      const nShown = sd.groups.reduce((a, g) => a + g.rows.length, 0);
      let k = 0;
      for (const g of sd.groups) {
        y += rowH * 0.3;
        s += `<text class="gx-rel" x="${colEdge}" y="${y.toFixed(1)}" text-anchor="${anchor}">${esc(relText(g.rel))}<tspan class="gx-reln" dx="6">${g.rows.length} of ${g.total.toLocaleString()}</tspan></text>`;
        y += rowH;
        for (const r of g.rows) {
          const oid = r._other, R = rowText(oid), n = r.n;
          const key = opts.tripleKey(r.s, r.r, r.o);
          const hot = opts.highlight === key;
          const subW = R.sub ? 4 + textWidth(R.sub, SUB) : 0;
          const main = clipToWidth(R.main, Math.max(30, labMax - subW), LAB);
          const labX = colEdge + dir * labOff;
          const labW = textWidth(main, LAB) + subW;
          const arrowTitle = `${opts.labelOf(r.s).main} ${relText(r.r)} ${opts.labelOf(r.o).main}: ${n} paper${n === 1 ? "" : "s"}. Click to open the evidence.`;
          s += `<g class="gx-row${hot ? " gx-row-hot" : ""}" data-k="${esc(key)}">`;
          // The connector side of the row (the count) opens the arrow.
          const ax0 = dir < 0 ? colEdge - labOff + 4 : colEdge;
          s += `<g class="gx-arr" data-a="${esc(key)}" role="button" tabindex="0" aria-label="${esc(arrowTitle)}"><title>${esc(arrowTitle)}</title>`;
          s += `<rect class="gx-rowbg" x="${ax0.toFixed(1)}" y="${(y - rowH + 5).toFixed(1)}" width="${(labOff - 4).toFixed(1)}" height="${(rowH - 2).toFixed(1)}" rx="4"/>`;
          const bx = dir < 0 ? colEdge - 8 - BAR : colEdge + 8;
          const nx = dir < 0 ? bx - 6 : bx + BAR + 6;
          s += `<text class="gx-count${n >= 3 ? " gx-count3" : ""}" x="${nx.toFixed(1)}" y="${(y - 3).toFixed(1)}" text-anchor="${anchor}">${n.toLocaleString()}</text>`;
          s += `</g>`;
          // The entity side of the row moves the focus.
          const ex0 = dir < 0 ? labX - labW - 4 : labX - 4;
          s += `<g class="gx-ent" data-focus="${esc(oid)}" role="button" tabindex="0" aria-label="Focus ${esc(R.full)}"><title>${esc(R.full)}. Click to focus it.</title>`;
          s += `<rect class="gx-rowbg" x="${ex0.toFixed(1)}" y="${(y - rowH + 5).toFixed(1)}" width="${(labW + 8).toFixed(1)}" height="${(rowH - 2).toFixed(1)}" rx="4"/>`;
          const subT = R.sub ? `<tspan class="gx-sub" font-size="${SUB}">${dir < 0 ? "" : " "}${esc(R.sub)}${dir < 0 ? " " : ""}</tspan>` : "";
          s += `<text class="gx-elab" x="${labX.toFixed(1)}" y="${(y - 3).toFixed(1)}" text-anchor="${anchor}" font-size="${LAB}">${dir < 0 ? subT : ""}${esc(main)}${dir > 0 ? subT : ""}</text>`;
          s += `</g></g>`;
          // Connector from the row's inner end to the card.
          const x1 = colEdge + dir * -4, y1 = y - 5;
          const x2 = cx + dir * (cardW / 2), y2 = fy - (cardH / 2 - 10) + (cardH - 20) * ((k + 0.5) / Math.max(1, nShown));
          const mx = (x1 + x2) / 2;
          const d = `M${x1.toFixed(1)},${y1.toFixed(1)}C${mx.toFixed(1)},${y1.toFixed(1)} ${mx.toFixed(1)},${y2.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
          conn += `<path class="gx-conn${hot ? " gx-conn-hot" : ""}" data-k="${esc(key)}" d="${d}"/>`;
          conn += `<path class="gx-hit" data-a="${esc(key)}" d="${d}"><title>${esc(arrowTitle)}</title></path>`;
          y += rowH;
          k++;
        }
      }
      if (sd.rest) {
        y += rowH * 0.4;
        const more = `Show all ${sd.n.toLocaleString()} ${dir < 0 ? "upstream" : "downstream"}`;
        const tail = ` (${sd.restSingle.toLocaleString()} from 1 paper)`;
        const fits = textWidth(more + tail, 11) <= room;
        s += `<g class="gx-morebtn" data-more="${dir < 0 ? "up" : "down"}" role="button" tabindex="0"><title>Show every arrow on this side</title><text class="gx-more" x="${(colEdge + dir * 6).toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}">${esc(clipToWidth(more, room, 11))}${fits ? `<tspan class="gx-sub">${esc(tail)}</tspan>` : ""}</text></g>`;
        if (!fits) s += `<text class="gx-more gx-sub" x="${(colEdge + dir * 6).toFixed(1)}" y="${(y + 15).toFixed(1)}" text-anchor="${anchor}">${esc(clipToWidth(tail.trim(), room, 11))}</text>`;
      }
      if (!sd.n) {
        const note = dir > 0 && data.module ? "A gene module has no arrows out." : dir < 0
          ? `Nothing in this graph acts on ${L.main}.`
          : `${L.main} acts on nothing in this graph.`;
        s += `<text class="gx-empty" x="${colEdge}" y="${fy}" text-anchor="${anchor}">${esc(clipToWidth(note, room, 12))}</text>`;
        if (dir > 0 && data.module) s += moduleNote(data.module, colEdge, fy + 24, room);
      }
      // Side titles.
      const head = dir < 0 ? "UPSTREAM · ARROWS IN" : "DOWNSTREAM · ARROWS OUT";
      s += `<text class="gx-side" x="${colEdge}" y="${top - 36}" text-anchor="${anchor}">${esc(clipToWidth(head, room * 0.82, 10.5, 500))}</text>`;
      const papers = dir < 0 ? data.upPapers : data.downPapers;
      s += `<text class="gx-sidesub" x="${colEdge}" y="${top - 20}" text-anchor="${anchor}">${sd.n.toLocaleString()} arrow${sd.n === 1 ? "" : "s"} from ${papers.toLocaleString()} paper${papers === 1 ? "" : "s"}</text>`;
    }
    const card = `<g class="gx-card"><rect x="${(cx - cardW / 2).toFixed(1)}" y="${(fy - cardH / 2).toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH}" rx="10"/>` +
      `<text class="gx-cardname" x="${cx}" y="${(fy - 8).toFixed(1)}" text-anchor="middle" font-size="${cardFs}"><title>${esc(L.full)}</title>${esc(cardMain)}</text>` +
      `<text class="gx-cardsub" x="${cx}" y="${(fy + 12).toFixed(1)}" text-anchor="middle">${esc(clipToWidth(data.typeName + (L.sub ? ` · ${L.sub}` : ""), cardW - 12, 11))}</text>` +
      `<text class="gx-cardsub2" x="${cx}" y="${(fy + 30).toFixed(1)}" text-anchor="middle">${esc(clipToWidth(stats, cardW - 8, 11))}</text></g>`;
    el.innerHTML = `<svg class="gx-svg gx-fan" width="${W}" height="${Math.ceil(H)}" viewBox="0 0 ${W} ${Math.ceil(H)}" role="img" aria-label="Evidence around ${esc(L.main)}">${conn}${s}${card}</svg>`;
    return performance.now() - t0;
  }

  function moduleNote(mod, x, y, room) {
    const lines = [
      `${mod.label || mod.collection || "Gene"} gene set, ${(mod.size || 0).toLocaleString()} genes`,
      `${(mod.inCorpus || 0).toLocaleString()} of its genes are in this graph.`,
    ];
    let out = lines.map((t, i) => `<text class="gx-sidesub" x="${x}" y="${y + i * 17}">${esc(clipToWidth(t, room, 11))}</text>`).join("");
    if (mod.url) out += `<a href="${esc(mod.url)}" target="_blank" rel="noopener"><text class="gx-link-text" x="${x}" y="${y + 2 * 17}">${esc(clipToWidth(`${mod.id || "Gene set"} ↗`, room, 11))}</text></a>`;
    return out;
  }

  const ms = draw();
  const pick = (ev) => {
    const more = ev.target.closest && ev.target.closest("[data-more]");
    if (more) { if (opts.onMore) opts.onMore(more.getAttribute("data-more")); return true; }
    const ent = ev.target.closest && ev.target.closest("[data-focus]");
    if (ent) { opts.onFocus(ent.getAttribute("data-focus")); return true; }
    const arr = ev.target.closest && ev.target.closest("[data-a]");
    if (arr) {
      const [s, r, o] = arr.getAttribute("data-a").split("\t");
      opts.onArrow({ s, r, o });
      return true;
    }
    return false;
  };
  el.onclick = (ev) => pick(ev);
  // Hover: the row's connector comes to the front, the others dim.
  let hoverK = "";
  const setHover = (k) => {
    if (k === hoverK) return;
    hoverK = k;
    const svg = el.querySelector("svg");
    if (!svg) return;
    svg.classList.toggle("gx-hovering", !!k);
    for (const c of svg.querySelectorAll(".gx-conn.on")) c.classList.remove("on");
    if (!k) return;
    for (const c of svg.querySelectorAll(".gx-conn")) {
      if (c.getAttribute("data-k") === k) { c.classList.add("on"); c.parentNode.appendChild(c); }
    }
  };
  const rowKey = (ev) => {
    const r = ev.target.closest && ev.target.closest("[data-k]");
    return r ? r.getAttribute("data-k") : "";
  };
  el.onmouseover = (ev) => setHover(rowKey(ev));
  el.onmouseleave = () => setHover("");
  el.onfocusin = (ev) => setHover(rowKey(ev));
  el.onkeydown = (ev) => {
    if ((ev.key === "Enter" || ev.key === " ") && pick(ev)) ev.preventDefault();
  };
  const ro = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
        if (!el.isConnected) { ro.disconnect(); return; }
        if (el.clientWidth !== lastW) draw();
      })
    : null;
  if (ro) ro.observe(el);
  return { ms, redraw: draw, destroy() { if (ro) ro.disconnect(); el.onclick = null; el.onkeydown = null; el.onmouseover = null; el.onmouseleave = null; el.onfocusin = null; } };
}
