import { escapeHtml } from "./slide-tools.js";
import { showFailure } from "./notice.js";

/**
 * "Connect Claude", the part of Settings › Features under the MCP switch
 * (server/claude-connect.js). The MCP screen itself is only about the file.
 */

const EXAMPLES = [
  "Open the sermon bundle in my Downloads folder, make a working copy, and show me any slide where words are cut off.",
  "On slide 12 of the copy, shorten the verse so it fits, and check the picture of it.",
  "Make every speaker name slide match slide 1.",
  "Compare this week's announcements with last week's and tell me what changed.",
];

const STATE = {
  connected: ["on", "Connected"],
  elsewhere: ["warn", "Pointing at another copy of Refrain"],
  off: ["", "Not connected"],
  unreadable: ["warn", "Its settings file couldn't be read"],
  missing: ["", "Not installed for this account"],
};

// Kept across Settings redraws, which happen on every save.
let open = false;
let reveal = false;
let pasted = ""; // not yet saved, kept across redraws

/** The MCP screen's link: the next Settings draw opens the section and shows it. */
export function showClaudeConnect() {
  open = true;
  reveal = true;
}

async function request(url, data) {
  const r = await fetch(url, data === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? r.statusText);
  return body;
}

/** The church's conventions: paste, save, see what is loaded, remove. */
function mountConventions(el) {
  el.innerHTML = `
    <label class="rf-subhead" for="cl-paste">Paste conventions</label>
    <p class="text-xs opacity-70">How your church names and builds its files, exported as JSON. Saved on this computer, and Claude can read it.</p>
    <textarea id="cl-paste" class="textarea textarea-bordered text-xs font-mono" rows="3" spellcheck="false"></textarea>
    <div class="cl-actions"><button type="button" class="btn btn-outline btn-sm" id="cl-conv-save">Save</button><button type="button" class="btn btn-chip" id="cl-conv-remove" hidden>Remove</button><span id="cl-conv-state" class="text-xs" role="status"></span></div>`;
  const box = el.querySelector("#cl-paste");
  const say = el.querySelector("#cl-conv-state");
  const remove = el.querySelector("#cl-conv-remove");
  box.value = pasted;
  box.addEventListener("input", () => (pasted = box.value));
  const show = ({ loaded, error }) => {
    remove.hidden = !loaded && !error;
    say.textContent = loaded
      ? `Loaded${loaded.source ? ` from ${loaded.source}` : ""}: ${loaded.rules} rule${loaded.rules === 1 ? "" : "s"}${loaded.types.length ? `, ${loaded.types.join(", ")}` : ""}.`
      : error ?? "None loaded.";
  };
  const call = async (init) => {
    const r = await fetch("/api/claude/conventions", init);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? (r.status === 413 ? "That is too big to be a conventions file." : r.statusText));
    return body;
  };
  el.querySelector("#cl-conv-save").addEventListener("click", async () => {
    try {
      show(await call({ method: "POST", headers: { "Content-Type": "application/x-refrain-conventions" }, body: box.value }));
      box.value = pasted = "";
    } catch (err) {
      say.textContent = err.message;
    }
  });
  remove.addEventListener("click", async () => {
    try {
      show(await call({ method: "DELETE" }));
      say.textContent = "Removed. A copy is kept as conventions.removed.json.";
    } catch (err) {
      say.textContent = err.message;
    }
  });
  call().then(show, (err) => (say.textContent = err.message));
}

const list = (items) => (items.length ? `<ul class="cl-pack-list">${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>` : "");

/** One zip that sets this computer up: what arrived, and what it still lacks. */
function mountPack(el, imported) {
  el.innerHTML = `
    <label class="rf-subhead" for="cl-pack-file">Import church pack</label>
    <p class="text-xs opacity-70">A zip with your church's conventions, skills and example files. Anything it replaces is kept in a .history folder.</p>
    <input id="cl-pack-file" type="file" accept=".zip,application/zip" class="file-input file-input-bordered file-input-sm">
    <div id="cl-pack-result" class="text-xs" role="status"></div>`;
  const out = el.querySelector("#cl-pack-result");
  const lacking = (label, { required, missing }) => {
    if (!required) return "";
    if (missing === null) return `<p>Couldn't check the ${required} required ${label}s here: ${label === "macro" ? "no ProPresenter workspace to read" : "this needs a Mac"}.</p>`;
    return missing.length ? `<p class="cl-note">Missing ${label}s on this computer:</p>${list(missing)}` : `<p>All ${required} required ${label}s are here.</p>`;
  };
  const show = ({ arrived, skills, fonts, macros }) => {
    const count = (what) => arrived?.files.filter((f) => f.what === what).length;
    out.innerHTML = `${arrived ? `<p><b>Imported${arrived.source ? ` from ${escapeHtml(arrived.source)}` : ""}:</b> ${count("new")} new, ${count("replaced")} replaced, ${count("unchanged")} unchanged.</p>${list(arrived.files.filter((f) => f.what !== "unchanged").map((f) => `${f.name} (${f.what})`))}` : ""}
      ${skills.length ? `<p>Skills: ${escapeHtml(skills.map((s) => `${s.skill} (${s.examples} example${s.examples === 1 ? "" : "s"})`).join(", "))}.</p>` : ""}
      ${lacking("font", fonts)}${lacking("macro", macros)}`;
  };
  const call = async (init) => {
    const r = await fetch("/api/claude/pack", init);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error ?? (r.status === 413 ? "That file is too big to be a church pack." : r.statusText));
    return body;
  };
  el.querySelector("#cl-pack-file").addEventListener("change", async (e) => {
    const [file] = e.target.files;
    if (!file) return;
    out.textContent = "Importing…";
    try {
      show(await call({ method: "POST", headers: { "Content-Type": "application/x-refrain-pack" }, body: file }));
      imported();
    } catch (err) {
      out.textContent = err.message;
    }
    e.target.value = "";
  });
  call().then((s) => (s.skills.length || s.fonts.required || s.macros.required) && show(s), () => {});
}

export async function mountClaudeConnect(el) {
  if (!el) return;
  let c = null;

  function paint() {
    const any = Object.values(c.clients).some((x) => x.state === "connected");
    const row = ([id, x]) => {
      const [led, words] = STATE[x.state] ?? ["", x.state];
      const button = x.state === "missing" || x.state === "unreadable" ? "" : `<button type="button" class="btn btn-sm ${x.state === "connected" ? "btn-chip" : "btn-brand"}" data-connect="${id}">${x.state === "connected" ? "Connect again" : "Connect"}</button>`;
      return `<li class="cl-client"><span class="rf-led ${led === "on" ? "cl-led-on" : led === "warn" ? "cl-led-warn" : ""}"></span><span class="cl-client-name">${escapeHtml(x.name)}</span><span class="cl-client-state">${escapeHtml(words)}${x.state === "elsewhere" && x.at ? `: ${escapeHtml(x.at)}` : ""}</span><span class="cl-grow"></span>${button}</li>`;
    };
    const copyRow = (label, value) => `<div class="cl-copy"><div class="cl-copy-head"><span class="rf-subhead">${label}</span><button type="button" class="btn btn-chip" data-copy="${escapeHtml(value)}">Copy</button></div><pre>${escapeHtml(value)}</pre></div>`;
    el.innerHTML = `
      <details class="collapse collapse-arrow bg-base-200 rounded cl-connect"${open ? " open" : ""}>
        <summary class="collapse-title min-h-0 py-2"><span class="text-sm font-medium">Connect Claude</span> <span class="cl-client-state">${any ? "Connected" : "Not connected yet"}</span></summary>
        <div class="collapse-content cl-connect-body">
          <ul class="cl-clients">${Object.entries(c.clients).map(row).join("")}</ul>
          <p class="text-xs opacity-70">Connect adds one entry named refrain to that app's settings and keeps the old file beside it. Then quit the app and open it again. What Claude reads from your files is sent to Anthropic.</p>
          <div class="cl-actions"><button type="button" class="btn btn-chip" id="cl-test">Test the server</button><span id="cl-test-result" class="text-xs" role="status"></span></div>
          <div id="cl-pack" class="cl-conventions"></div>
          <div id="cl-conventions" class="cl-conventions"></div>
          <details class="cl-more"><summary>Connect by hand</summary>
            ${copyRow("Claude Code, in a terminal", c.manual.code)}
            ${copyRow("Claude desktop app, claude_desktop_config.json", c.manual.desktop)}
          </details>
          <details class="cl-more"><summary>Things to ask</summary>${EXAMPLES.map((e) => `<div class="cl-example"><span>${escapeHtml(e)}</span><button type="button" class="btn btn-chip" data-copy="${escapeHtml(e)}">Copy</button></div>`).join("")}</details>
        </div>
      </details>`;
    const conventions = el.querySelector("#cl-conventions");
    mountConventions(conventions);
    mountPack(el.querySelector("#cl-pack"), () => mountConventions(conventions));
    const details = el.querySelector("details.cl-connect");
    details.addEventListener("toggle", () => (open = details.open));
    for (const b of el.querySelectorAll("[data-connect]")) {
      b.addEventListener("click", async () => {
        b.disabled = true;
        open = true;
        try {
          c = { ...c, ...(await request("/api/claude/connect", { client: b.dataset.connect })) };
          paint();
        } catch (err) {
          b.disabled = false;
          showFailure(err.message);
        }
      });
    }
    for (const b of el.querySelectorAll("[data-copy]")) {
      b.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(b.dataset.copy);
          b.textContent = "Copied";
          setTimeout(() => (b.textContent = "Copy"), 1500);
        } catch {
          showFailure("Couldn't copy. Select the text and copy it yourself.");
        }
      });
    }
    el.querySelector("#cl-test").addEventListener("click", async (e) => {
      const out = el.querySelector("#cl-test-result");
      e.target.disabled = true;
      out.textContent = "Starting…";
      try {
        const r = await request("/api/claude/test", {});
        out.textContent = `It started and offers ${r.tools} tools.`;
      } catch (err) {
        out.textContent = err.message;
      }
      e.target.disabled = false;
    });
  }

  try {
    c = await request("/api/claude/connections");
    paint();
  } catch (err) {
    el.innerHTML = `<p class="text-sm">${escapeHtml(err.message)}</p>`;
  }
  if (reveal) {
    reveal = false;
    el.scrollIntoView({ block: "center" });
    el.querySelector("summary")?.focus({ preventScroll: true });
  }
}
