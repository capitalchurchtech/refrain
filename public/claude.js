import { escapeHtml } from "./slide-tools.js";
import { showFailure } from "./notice.js";
import { addFontCss, paintSlide, unwatch } from "./slide-drawing.js";
import { showClaudeConnect } from "./claude-connect.js";
import { drawnIcon } from "./icons.js";

/**
 * The MCP screen: watch the slides Claude is changing through Refrain's MCP server
 * (server/claude-slides.js). Connecting Claude is in Settings (claude-connect.js).
 * Nothing here changes a presentation.
 *
 * The slides are the work, so they get the dark full-width view: a ribbon, a grid of tiles, and the
 * selected slide large on the right. It follows whatever Claude changed last until a draft is picked,
 * keeps the selected slide through a redraw, marks what changed, and steps with the arrow keys.
 */

const POLL_MS = 1500;
const PER_ROW = { min: 2, max: 6, default: 4 };
const prefs = {
  get(k, d) { try { return localStorage.getItem(`cl-${k}`) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(`cl-${k}`, v); } catch { /* private window: not kept */ } },
};

export function initClaude() {
  const container = document.getElementById("view-claude");
  const state = {
    drafts: [],
    pinned: null, // a draft the person chose; null follows the latest change
    deck: null,
    selected: null, // tile key: the group's place and the cue id, so an inserted slide doesn't move the selection
    item: null, // a playlist item picked in the Item menu; null is the draft itself
    playlist: null,
    listed: "", // the drafts when the playlist was last read
    picks: [], // { slide, box } pointed at for Claude (server/selection.js)
    conventions: "", // which conventions are saved, so a change redraws
    order: null, // null follows the deck's own order; "" is every slide; else an arrangement id
    perRow: Math.min(PER_ROW.max, Math.max(PER_ROW.min, Number(prefs.get("per-row", PER_ROW.default)) || PER_ROW.default)),
    message: "",
    loading: false,
    failed: null,
  };
  let built = false;
  let timer = null;

  const get = async (url) => {
    const r = await fetch(url);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(body.error ?? r.statusText), { busy: body.busy, status: r.status });
    return body;
  };
  const post = async (url, data) => {
    const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data ?? {}) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? r.statusText);
    return body;
  };
  const $ = (sel) => container.querySelector(sel);
  const visible = () => container.isConnected && !container.classList.contains("hidden") && !document.hidden;

  function frame() {
    container.innerHTML = `
      <div class="cl">
        <div class="cl-head">
          <h2 class="rf-page-sub">MCP</h2>
          <p class="text-sm opacity-70">ProPresenter Preview</p>
          <a id="cl-connect-link" class="link text-sm" href="#settings/features" hidden>Connect Claude in Settings</a>
          <span class="cl-grow"></span>
          <span class="cl-file">
            <label class="cl-pick">File <select id="cl-draft" class="select select-bordered select-sm"></select></label>
            <button type="button" id="cl-reveal" class="btn btn-chip cl-reveal" aria-label="Show file in Finder" title="Show file in Finder">${drawnIcon("reveal")}</button>
          </span>
        </div>
        <section class="cl-well" aria-label="Slide preview">
          <div class="cl-ribbon">
            <label class="cl-pick">Item <select id="cl-item" class="cl-field"></select></label>
            <span id="cl-note" class="cl-note" role="status"></span>
            <label class="cl-pick">Arrangement <select id="cl-order" class="cl-field"></select></label>
            <span class="cl-grow"></span>
            <input id="cl-size" class="cl-size" type="range" min="${PER_ROW.min}" max="${PER_ROW.max}" step="1" value="${state.perRow}" aria-label="Slide size" aria-valuetext="${state.perRow} per row">
          </div>
          <p id="cl-message" class="cl-message" hidden></p>
          <div id="cl-picked" class="cl-picked" role="status" hidden></div>
          <div class="cl-columns">
            <div id="cl-grid" class="cl-grid" style="--cl-per-row:${state.perRow}"></div>
            <aside id="cl-rail" class="cl-rail" aria-label="Selected slide"></aside>
          </div>
        </section>
      </div>`;
    $("#cl-size").addEventListener("input", (e) => {
      state.perRow = Number(e.target.value);
      prefs.set("per-row", state.perRow);
      e.target.setAttribute("aria-valuetext", `${state.perRow} per row`);
      $("#cl-grid").style.setProperty("--cl-per-row", state.perRow);
    });
    $("#cl-draft").addEventListener("change", (e) => {
      state.pinned = e.target.value || null;
      state.selected = null;
      state.item = null;
      tick();
    });
    $("#cl-reveal").addEventListener("click", async () => {
      try { await post("/api/claude/reveal", { id: state.deck.id }); } catch (err) { showFailure(err.message); }
    });
    $("#cl-grid").addEventListener("click", (e) => {
      const tile = e.target.closest(".cl-tile");
      if (!tile) return;
      const id = tile.dataset.key.slice(tile.dataset.key.indexOf(":") + 1);
      if (e.metaKey || e.ctrlKey) return togglePick(id, null);
      select(tile.dataset.key);
      setPicks([{ slide: id, box: null }]);
    });
    $("#cl-order").addEventListener("change", (e) => {
      state.order = e.target.value;
      paintDeck();
      paintRibbon();
    });
    $("#cl-item").addEventListener("change", (e) => pickItem(Number(e.target.value)));
    $("#cl-connect-link").addEventListener("click", showClaudeConnect);
    $("#cl-picked").addEventListener("click", (e) => {
      if (e.target.closest("button")) setPicks([]);
    });
    // A reload starts with nothing picked, so nothing unseen is left recorded.
    fetch("/api/claude/selection", { method: "DELETE" }).catch(() => {});
    built = true;
  }

  // --- Pointing things out to Claude -----------------------------------------
  const pickName = ({ slide, box }) => {
    const s = slides().find((x) => x.id === slide);
    if (!s) return "";
    const b = box ? s.boxes.find((x) => x.id === box) : null;
    const group = state.deck.groups.find((g) => g.slides.includes(slide));
    return [`Slide ${s.n}`, s.label || group?.name, b ? `box "${b.name || b.words.slice(0, 30)}"` : null, s.overflow.length && (!b || s.overflow.includes(b.name)) ? "cut off" : null].filter(Boolean).join(" · ");
  };
  // The readable line, then the ids Claude's tools take.
  const reference = () => state.picks.map((p) => `${state.deck.name} · ${pickName(p)} [slide ${p.slide}${p.box ? `, box ${p.box}` : ""}]`).join("\n");

  function paintPicks() {
    state.picks = state.picks.filter((p) => pickName(p) && (!p.box || slides().find((x) => x.id === p.slide).boxes.some((b) => b.id === p.box)));
    const el = $("#cl-picked");
    el.hidden = !state.picks.length;
    el.innerHTML = state.picks.length ? `<span>Selected for Claude: ${state.picks.map((p) => escapeHtml(pickName(p))).join("; ")}</span><button type="button" class="cl-button">Clear</button>` : "";
    for (const b of container.querySelectorAll(".cl-boxmark")) b.remove();
    for (const p of state.picks.filter((x) => x.box)) {
      const s = slides().find((x) => x.id === p.slide);
      const b = s.boxes.find((x) => x.id === p.box);
      for (const frame of container.querySelectorAll(`.cl-well-slide[data-slide="${CSS.escape(p.slide)}"] .cl-frame`)) {
        const mark = document.createElement("span");
        mark.className = "cl-boxmark";
        Object.assign(mark.style, { left: `${(100 * b.x) / s.width}%`, top: `${(100 * b.y) / s.height}%`, width: `${(100 * b.w) / s.width}%`, height: `${(100 * b.h) / s.height}%` });
        frame.append(mark);
      }
    }
  }

  function record() {
    if (!state.deck) return;
    fetch("/api/claude/selection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: state.deck.id, item: state.deck.item, picks: state.picks }) })
      .then(async (r) => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText); })
      .catch((err) => showFailure(`Claude wasn't told: ${err.message}`));
  }

  function setPicks(picks) {
    state.picks = picks;
    paintPicks();
    record();
  }

  /** Cmd-click adds or takes away. A box stands in for its slide picked alone. */
  function togglePick(slide, box) {
    const same = (p) => p.slide === slide && p.box === box;
    const rest = state.picks.filter((p) => !(box && p.slide === slide && !p.box));
    setPicks(rest.some(same) ? rest.filter((p) => !same(p)) : [...rest, { slide, box }]);
  }

  /** A Cmd-click on a large picture: the smallest box under the pointer, else the slide. */
  function pointAt(e, id) {
    const s = slides().find((x) => x.id === id);
    const frame = e.target.closest(".cl-well-slide")?.querySelector(".cl-frame");
    if (!s || !frame) return;
    const r = frame.getBoundingClientRect();
    const scale = Math.min(r.width / s.width, r.height / s.height);
    const x = (e.clientX - r.left - (r.width - s.width * scale) / 2) / scale;
    const y = (e.clientY - r.top - (r.height - s.height * scale) / 2) / scale;
    const hit = s.boxes.filter((b) => x >= b.x && y >= b.y && x <= b.x + b.w && y <= b.y + b.h).sort((a, b) => a.w * a.h - b.w * b.h)[0];
    togglePick(id, hit?.id ?? null);
    navigator.clipboard.writeText(reference()).catch(() => showFailure("Couldn't copy the reference. Claude can still read the selection."));
  }

  // --- Slides ---------------------------------------------------------------
  /** A playlist item, picked from the Item menu. */
  function pickItem(n) {
    const it = state.playlist.items[n];
    const draft = it.draft ?? state.deck.id;
    // The latest draft keeps following; anything else is held until "Follow" is picked again.
    state.pinned = draft === state.drafts[0]?.id && it.draft ? null : draft;
    state.item = it.n;
    state.selected = null;
    tick();
  }
  const openItem = () => state.deck?.item ?? state.playlist?.current;

  /** The Item menu: the playlist's items in order, under its headers. */
  function paintItem() {
    const pick = $("#cl-item");
    const p = state.playlist;
    let grouped = false;
    const options = (p?.items ?? []).map((it) => {
      if (it.kind === "header") {
        const open = `${grouped ? "</optgroup>" : ""}<optgroup label="${escapeHtml(it.name)}">`;
        grouped = true;
        return open;
      }
      const why = it.kind !== "presentation" ? "not a presentation" : !it.available ? "not in the playlist file" : null;
      // A file on its own is its own working copy, so saying so would add nothing.
      const mark = why ?? (it.draft && p.items.length > 1 ? "working copy" : null);
      return `<option value="${it.n}"${why ? " disabled" : ""}>${escapeHtml(it.name)}${mark ? ` (${mark})` : ""}</option>`;
    }).join("") + (grouped ? "</optgroup>" : "");
    if (pick.clOptions !== options) { pick.innerHTML = options; pick.clOptions = options; }
    pick.value = String(openItem() ?? "");
    pick.disabled = !options;
    pick.title = p?.name ?? "";
    $("#cl-note").textContent = p?.note ?? "";
  }

  const slides = () => state.deck?.slides ?? [];
  const arrangement = () => state.deck?.arrangements.find((a) => a.id === (state.order ?? state.deck.order)) ?? null;

  /** The groups as they play: the arrangement's, repeats and all, or the file's own. */
  function sections() {
    const d = state.deck;
    if (!d) return [];
    const byId = new Map(d.slides.map((s) => [s.id, s]));
    const a = arrangement();
    const groups = a ? a.groups.map((id) => d.groups.find((g) => g.id === id)).filter(Boolean) : d.groups;
    return groups.map((g, i) => ({ ...g, key: `${i}:${g.id}`, tiles: g.slides.map((id) => ({ key: `${i}:${id}`, slide: byId.get(id) })).filter((t) => t.slide) }));
  }
  const tiles = () => sections().flatMap((g) => g.tiles);
  const current = () => tiles().find((t) => t.key === state.selected)?.slide ?? null;
  const rgb = (v) => (v ? `rgb(${v.map((x) => Math.round(x * 255)).join(",")})` : "transparent");
  /** A slide's label, on its ProPresenter label colour when it has one. */
  const chip = (s) => {
    if (!s.label) return "";
    const c = s.labelColor;
    const ink = c && 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2] > 0.6 ? "#000" : "#fff";
    return `<span class="cl-chip"${c ? ` style="background:${rgb(c)};color:${ink}"` : ""}>${escapeHtml(s.label)}</span>`;
  };
  const warnings = (s) => [
    ...s.overflow.map((n) => `Words are cut off${n ? ` in ${n}` : ""}.`),
    ...s.missingFonts.map((f) => `Font not on this Mac: ${f}.`),
    ...s.missingMedia.map((f) => `Missing: ${f}.`),
    ...(s.layout ?? []),
  ];
  const picture = (s, src) => (src ? `<img src="${escapeHtml(src)}" alt="" draggable="false">` : `<span class="cl-host" data-id="${escapeHtml(s.id)}"></span>`);

  /** A gold triangle at a picture's top left when the slide has a problem, the words on hover. */
  const alertMark = (s) => {
    const words = warnings(s).join(" ");
    if (!words) return "";
    return `<span class="cl-alert" role="img" aria-label="${escapeHtml(words)}" title="${escapeHtml(words)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path class="cl-alert-shape" d="M12 3 22.5 21h-21z"/><path class="cl-alert-mark" d="M12 10v5M12 18v.01"/></svg></span>`;
  };

  function tileMarkup(s, key, group) {
    const flags = [s.changed ? `<span class="cl-changed">${s.added ? "New" : "Changed"}</span>` : ""].join("");
    const name = `Slide ${s.n}${s.label ? `, ${s.label}` : ""}${s.enabled ? "" : ", turned off"}${s.changed ? ", changed" : ""}${warnings(s).length ? `, ${warnings(s).join(" ")}` : ""}`;
    return `<button type="button" class="cl-tile${s.enabled ? "" : " cl-off"}${s.changed ? " cl-is-changed" : ""}" data-key="${escapeHtml(key)}" aria-label="${escapeHtml(`${name}${group.name ? `, ${group.name}` : ""}`)}">
      <span class="cl-frame">${picture(s, s.image)}${alertMark(s)}</span>
      <span class="cl-strip" style="border-top-color:${rgb(group.color)}"><span>${s.n}</span><span class="cl-label">${chip(s)}</span>${flags}</span>
    </button>`;
  }

  let seen = null;
  // Without the Swift tool a slide is HTML, painted as it scrolls into view.
  function paintHosts(root) {
    seen ??= new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        seen.unobserve(e.target);
        const s = slides().find((x) => x.id === e.target.dataset.id);
        if (s) paintSlide(e.target, s, state.deck.css);
      }
    }, { rootMargin: "400px 0px" });
    for (const host of root.querySelectorAll(".cl-host:not([data-drawn])")) seen.observe(host);
  }

  /** Only what differs is replaced, so a redraw doesn't flash or lose the scroll. */
  function paintGrid() {
    const grid = $("#cl-grid");
    const have = new Map([...grid.children].map((el) => [el.dataset.key, el]));
    const reuse = (key, markup, mark = markup) => {
      const old = have.get(key);
      if (old && old.clMarkup === mark) return old;
      const box = document.createElement("div");
      box.innerHTML = markup;
      const el = box.firstElementChild;
      el.dataset.key = key;
      el.clMarkup = mark;
      return el;
    };
    const next = sections().flatMap((g) => [
      reuse(`group ${g.key}`, `<h4 class="cl-group" style="border-color:${rgb(g.color)}">${escapeHtml(g.name || "No name")}</h4>`),
      ...g.tiles.map(({ key, slide }) => {
        const markup = tileMarkup(slide, key, g);
        return reuse(key, markup, state.deck.engine === "browser" ? `${state.deck.version}${state.deck.item}${markup}` : markup);
      }),
    ]);
    for (const old of grid.querySelectorAll(".cl-host")) if (!next.some((n) => n.contains(old))) unwatch(old);
    next.forEach((el, i) => { if (grid.children[i] !== el) grid.insertBefore(el, grid.children[i] ?? null); });
    while (grid.children.length > next.length) grid.lastElementChild.remove();
    paintHosts(grid);
  }

  /** The grid, the selection and the large picture, keeping the selected slide where it can. */
  function paintDeck() {
    const all = tiles();
    if (!all.some((t) => t.key === state.selected)) {
      const id = state.selected?.slice(state.selected.indexOf(":") + 1);
      state.selected = (all.find((t) => t.slide.id === id) ?? all[0])?.key ?? null;
    }
    paintGrid();
    mark();
    paintRail();
  }


  /** One large preview: the selected slide in gold, or a twin in blue that a click selects. */
  function preview({ name, slide }, selected) {
    const group = state.deck.groups.find((g) => g.slides.includes(slide.id));
    const on = slide === selected;
    const tag = on ? "div" : "button";
    return `<${tag} data-slide="${escapeHtml(slide.id)}" title="Click to select for Claude. Cmd-click a box to point at it." class="cl-well-slide ${on ? "cl-selected" : "cl-twin"}"${on ? "" : ` type="button" data-twin="${escapeHtml(slide.id)}" aria-label="${escapeHtml(`Select the ${name} slide`)}"`}>
      ${name ? `<span class="cl-look-name">${escapeHtml(name)}</span>` : ""}
      <span class="cl-frame" style="aspect-ratio:${slide.width}/${slide.height}">${picture(slide, slide.image)}${alertMark(slide)}</span>
      <span class="cl-bar"><span class="cl-bar-group" style="border-color:${rgb(group?.color)}">${escapeHtml(group?.name ?? "")}</span>${chip(slide)}</span>
    </${tag}>`;
  }

  function paintRail() {
    const rail = $("#cl-rail");
    const s = current();
    // Every look of this slide, in the file's order of looks; a slide with no twin is alone.
    const looks = s.twins ? state.deck.lanes.map((name, i) => ({ name: name || "No name", slide: i === s.lane ? s : slides().find((x) => x.id === s.twins[i]) })).filter((l) => l.slide) : [{ name: "", slide: s }];
    for (const host of rail.querySelectorAll(".cl-host")) unwatch(host);
    if (!s) { rail.innerHTML = ""; return; }
    const list = warnings(s);
    const original = s.changed && !s.added;
    rail.innerHTML = `
      <div class="cl-rail-top">
        <span>Slide ${s.n} of ${slides().length}</span>
        <span class="cl-grow"></span>
        <button type="button" class="cl-button" data-step="-1" aria-label="Previous slide">↑</button>
        <button type="button" class="cl-button" data-step="1" aria-label="Next slide">↓</button>
      </div>
      <div class="cl-stack" style="--cl-looks:${looks.length}">${looks.map((l) => preview(l, s)).join("")}</div>
      ${list.length ? `<ul class="cl-notes cl-problems">${list.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>` : ""}
      ${s.added ? `<p class="cl-notes">New since the copy was made.</p>` : ""}
      ${original ? `<div class="cl-rail-sub">As it was</div>${s.original ? `<div class="cl-frame cl-large cl-twin"><img src="${escapeHtml(s.original)}" alt="The slide before it was changed"></div>` : `<p class="cl-notes">The earlier picture needs Refrain.app built on this Mac.</p>`}` : ""}
      ${s.notes ? `<div class="cl-rail-sub">Notes</div><p class="cl-notes">${escapeHtml(s.notes)}</p>` : ""}`;
    paintHosts(rail);
    for (const el of rail.querySelectorAll(".cl-well-slide")) {
      el.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey) return pointAt(e, el.dataset.slide);
        if (el.dataset.twin) showTwin(el.dataset.twin);
        setPicks([{ slide: el.dataset.slide, box: null }]);
      });
    }
    paintPicks();
    for (const b of rail.querySelectorAll("[data-step]")) b.addEventListener("click", () => step(Number(b.dataset.step)));
  }

  /** To the same slide in another look, showing every slide if this order leaves it out. */
  function showTwin(id) {
    if (!id) return;
    let to = tiles().find((t) => t.slide.id === id);
    if (!to) {
      state.order = "";
      paintDeck();
      paintRibbon();
      to = tiles().find((t) => t.slide.id === id);
    }
    if (to) select(to.key, { scroll: true });
  }

  function mark() {
    const twins = new Set(Object.values(current()?.twins ?? {}));
    for (const el of $("#cl-grid").querySelectorAll(".cl-tile")) {
      const on = el.dataset.key === state.selected;
      el.classList.toggle("cl-twin", !on && twins.has(el.dataset.key.slice(el.dataset.key.indexOf(":") + 1)));
      el.classList.toggle("cl-selected", on);
      el.setAttribute("aria-current", on ? "true" : "false");
    }
  }

  function select(key, { scroll = false } = {}) {
    state.selected = key;
    mark();
    paintRail();
    if (scroll) [...$("#cl-grid").children].find((el) => el.dataset.key === key)?.scrollIntoView({ block: "nearest" });
  }

  /** Back or forward one slide; with `row`, to the nearest slide in the row above or below. */
  function step(by, row = false) {
    const all = [...$("#cl-grid").querySelectorAll(".cl-tile")];
    if (!all.length) return;
    const at = Math.max(0, all.findIndex((el) => el.dataset.key === state.selected));
    let to = all[Math.min(all.length - 1, Math.max(0, at + by))];
    if (row) {
      const from = all[at];
      const beyond = all.filter((el) => (el.offsetTop - from.offsetTop) * by > 0);
      const top = beyond.length ? (by > 0 ? Math.min : Math.max)(...beyond.map((el) => el.offsetTop)) : null;
      to = beyond.filter((el) => el.offsetTop === top).sort((a, b) => Math.abs(a.offsetLeft - from.offsetLeft) - Math.abs(b.offsetLeft - from.offsetLeft))[0] ?? from;
    }
    select(to.dataset.key, { scroll: true });
    setPicks([{ slide: to.dataset.key.slice(to.dataset.key.indexOf(":") + 1), box: null }]);
  }

  document.addEventListener("keydown", (e) => {
    if (!built || !visible() || !slides().length || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Escape" && state.picks.length) return setPicks([]);
    if (e.target instanceof Element && e.target.closest("input, textarea, select, summary, [contenteditable]")) return;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    step(by, e.key === "ArrowUp" || e.key === "ArrowDown");
  });

  function paintRibbon() {
    const d = state.deck;
    const pick = $("#cl-draft");
    const options = `<option value="">Follow Claude's latest change</option>${state.drafts.map((x) => `<option value="${escapeHtml(x.id)}">${escapeHtml(x.name)}${x.from === "Built by Claude" ? " (built)" : ""}</option>`).join("")}`;
    if (pick.clOptions !== options) { pick.innerHTML = options; pick.clOptions = options; }
    pick.value = state.pinned ?? "";
    const order = $("#cl-order");
    order.disabled = !d;
    if (d) {
      const opts = `<option value="">Master</option>${d.arrangements.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name || "No name")}</option>`).join("")}`;
      if (order.clOptions !== opts) { order.innerHTML = opts; order.clOptions = opts; }
      order.value = state.order ?? d.order;
    }
    $("#cl-reveal").hidden = !d || d.readOnly;
    const message = $("#cl-message");
    const empty = !state.drafts.length && !state.message ? "Nothing to show yet. When Claude makes a working copy of a presentation, its slides appear here." : "";
    message.textContent = state.message || empty || (state.loading ? "Drawing…" : "");
    message.hidden = !message.textContent;
  }

  async function loadList(id) {
    state.listed = state.drafts.map((d) => d.id).join();
    state.playlist = await get(`/api/claude/playlist?id=${encodeURIComponent(id)}`).catch(() => state.playlist);
    paintItem();
  }

  async function load(id, version) {
    state.loading = true;
    paintRibbon();
    try {
      const deck = await get(`/api/claude/deck?id=${encodeURIComponent(id)}${state.item === null ? "" : `&item=${state.item}`}`);
      // Another presentation starts at its top, in its own order.
      if (state.deck?.id !== deck.id || state.deck.item !== deck.item) {
        state.selected = null;
        state.order = null;
        $("#cl-grid").replaceChildren();
        if (state.picks.length) { state.picks = []; fetch("/api/claude/selection", { method: "DELETE" }).catch(() => {}); }
      }
      state.deck = deck;
      state.message = "";
      if (deck.css) { addFontCss(deck.fontCss); }
      paintDeck();
      // The same presentation changed: record what is still shown, with its new words.
      if (state.picks.length) record();
      await loadList(id);
    } catch (err) {
      // Kept on screen: a drawing that waits (something live) or fails doesn't blank the last one.
      state.message = err.message;
      state.offline = err instanceof TypeError; // Refrain didn't answer (restarting, say)
      // Waiting is tried again; a draft that can't be drawn waits for its next change.
      if (!err.busy && !state.offline) state.failed = `${id} ${state.item} ${version}`;
    }
    state.loading = false;
    paintRibbon();
  }

  let running = false;
  async function tick() {
    if (running || !built) return;
    running = true;
    try {
      const found = await get("/api/claude/drafts");
      state.drafts = found.drafts;
      state.conventions = found.conventions ?? "";
      if (state.offline) { state.message = ""; state.offline = false; }
      const want = state.drafts.find((d) => d.id === state.pinned) ?? state.drafts[0];
      // Following moved on to another draft: the picked item belonged to the last one.
      if (!state.pinned && state.item !== null && state.playlist?.items[state.item]?.draft !== want?.id) state.item = null;
      if (!want) {
        state.deck = null;
        state.playlist = null;
        paintItem();
        $("#cl-grid").replaceChildren();
        $("#cl-rail").replaceChildren();
        paintRibbon();
      } else if ((state.deck?.id !== want.id || state.deck.version !== want.version || state.deck.conventions !== state.conventions || (state.item !== null && state.deck.item !== state.item)) && state.failed !== `${want.id} ${state.item} ${want.version}`) {
        await load(want.id, want.version);
      } else {
        if (state.deck && state.listed !== state.drafts.map((d) => d.id).join()) await loadList(state.deck.id);
        paintRibbon();
      }
    } catch (err) {
      state.message = err.message;
      state.offline = err instanceof TypeError;
      paintRibbon();
    }
    running = false;
  }

  async function watch() {
    clearTimeout(timer);
    if (visible()) await tick();
    if (container.isConnected) timer = setTimeout(watch, POLL_MS);
  }

  return {
    async render() {
      if (!built) frame();
      paintRibbon();
      watch();
      // Only the link: connecting lives in Settings (claude-connect.js).
      try {
        const { clients } = await get("/api/claude/connections");
        $("#cl-connect-link").hidden = Object.values(clients).some((x) => x.state === "connected");
      } catch {
        $("#cl-connect-link").hidden = true;
      }
    },
  };
}
