/**
 * The same slide in another look: full screen and lower thirds in a sermon, or a card as each
 * service shows it in the announcements. Pure.
 *
 * A look (a "lane") is found from the file's own structure, never from particular names:
 *  1. arrangements that share no group (arrangements inside a bigger one are set aside), else
 *  2. groups tagged in brackets, "(A) Message" and "(B) Message".
 * Between two lanes, slides pair by their label; where a label repeats, by the words on them, and by
 * position when both lanes have it the same number of times. Anything else gets no twin.
 */

const norm = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** @param {{ groups: {id:string,name:string}[], arrangements: {name:string,groups:string[]}[] }} structure */
export function lanesOf({ groups, arrangements }) {
  const known = new Set(groups.map((g) => g.id));
  const sets = arrangements.map((a) => ({ name: a.name, groups: [...new Set(a.groups)].filter((g) => known.has(g)) })).filter((a) => a.groups.length);
  const within = (a, b) => a.groups.every((g) => b.groups.includes(g));
  const largest = sets.filter((a, i) => !sets.some((b, j) => j !== i && within(a, b) && (b.groups.length > a.groups.length || j < i)));
  const all = largest.flatMap((a) => a.groups);
  if (largest.length > 1 && all.length === new Set(all).size) return largest;

  const tagged = new Map();
  const names = new Map(); // the name without its tag -> the tags that have it
  for (const g of groups) {
    const m = /^\s*[([]([^)\]]+)[)\]]\s*(.+)$/.exec(g.name);
    if (!m) continue;
    const tag = m[1].trim();
    if (!tagged.has(tag)) tagged.set(tag, []);
    tagged.get(tag).push(g.id);
    const rest = norm(m[2]);
    names.set(rest, (names.get(rest) ?? new Set()).add(tag));
  }
  if (![...names.values()].some((t) => t.size > 1)) return [];
  return [...tagged].map(([name, ids]) => ({ name, groups: ids }));
}

/**
 * The looks a church's own conventions name for this file, or null when they don't cover it. A lane is
 * a group's arrangement, else its look; `section` keeps, say, homework pairing with homework.
 */
export function conventionLanes(conventions, { groups }) {
  let best = null;
  for (const type of conventions?.types ?? []) {
    const lanes = new Map();
    const sections = new Map();
    let found = 0;
    for (const g of groups) {
      const known = (type.groups ?? []).find((k) => k.name && norm(k.name) === norm(g.name));
      const key = known?.arrangement || known?.look;
      if (!key) continue;
      const name = known.arrangement || ({ fs: "Full screen", t: "Lower thirds" }[key] ?? key);
      if (!lanes.has(key)) lanes.set(key, { name, groups: [] });
      lanes.get(key).groups.push(g.id);
      sections.set(g.id, known.section ?? "");
      found += 1;
    }
    if (lanes.size > 1 && found > (best?.found ?? 0)) best = { found, lanes: [...lanes.values()], sections };
  }
  return best;
}

const wordSet = (s) => new Set(norm(s).match(/[\p{L}\p{N}]+/gu) ?? []);
function alike(a, b) {
  const x = wordSet(a);
  const y = wordSet(b);
  if (!x.size || !y.size) return 0;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both);
}

const bucket = (list, key) => {
  const out = new Map();
  for (const s of list) {
    const k = key(s);
    if (!k) continue;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(s);
  }
  return out;
};

/** Pairs [a, b] between two lanes' slides, each slide `{ id, label, words }`. */
export function pairSlides(a, b) {
  const pairs = [];
  const taken = new Set();
  const take = (x, y) => { pairs.push([x, y]); taken.add(x); taken.add(y); };
  const pass = (key) => {
    const left = bucket(a.filter((s) => !taken.has(s)), key);
    const right = bucket(b.filter((s) => !taken.has(s)), key);
    for (const [k, xs] of left) {
      const ys = right.get(k);
      if (!ys) continue;
      if (xs.length === 1 && ys.length === 1) { take(xs[0], ys[0]); continue; }
      const scored = xs.flatMap((x, i) => ys.map((y, j) => ({ x, y, score: alike(x.words, y.words), apart: Math.abs(i - j) })));
      scored.sort((p, q) => q.score - p.score || p.apart - q.apart);
      for (const p of scored) {
        if (taken.has(p.x) || taken.has(p.y)) continue;
        // Uneven repeats: only a match that is clearly this one and no other.
        const clear = p.score >= 0.5 && scored.every((o) => o === p || (o.x !== p.x && o.y !== p.y) || o.score < p.score);
        if (xs.length === ys.length || clear) take(p.x, p.y);
      }
    }
  };
  pass((s) => norm(s.label));
  // A card's picture slide, where one look has it under the card's plain label.
  pass((s) => norm(s.label).replace(/ · image$/, ""));
  // No label: only identical words, once on each side.
  const once = (list) => new Set([...bucket(list, (s) => norm(s.words))].filter(([, v]) => v.length === 1).map(([k]) => k));
  const [inA, inB] = [once(a), once(b)];
  pass((s) => (!norm(s.label) && inA.has(norm(s.words)) && inB.has(norm(s.words)) ? `words ${norm(s.words)}` : ""));
  return pairs;
}

/**
 * @returns {{ lanes: string[], of: Map<string, { lane: number, twins: Record<number, string> }> }}
 * `of` holds only slides that have at least one twin.
 */
export function twinsOf(structure, slides, conventions = null) {
  const known = conventionLanes(conventions, structure);
  const lanes = known?.lanes ?? lanesOf(structure);
  const sectionOf = (g) => known?.sections.get(g) ?? "";
  const byId = new Map(slides.map((s) => [s.id, s]));
  const sections = [...new Set(lanes.flatMap((l) => l.groups.map(sectionOf)))];
  const members = (lane, section) => lane.groups.filter((g) => sectionOf(g) === section).flatMap((g) => structure.groups.find((x) => x.id === g)?.slides ?? []).map((id) => byId.get(id)).filter(Boolean);
  const of = new Map();
  const note = (s, lane, other, twin) => {
    if (!of.has(s.id)) of.set(s.id, { lane, twins: {} });
    of.get(s.id).twins[other] = twin.id;
  };
  for (let i = 0; i < lanes.length; i++) {
    for (let j = i + 1; j < lanes.length; j++) {
      for (const [x, y] of sections.flatMap((s) => pairSlides(members(lanes[i], s), members(lanes[j], s)))) {
        note(x, i, j, y);
        note(y, j, i, x);
      }
    }
  }
  return { lanes: of.size ? lanes.map((l) => l.name) : [], of };
}
