/**
 * A presentation as a list of things to draw, for mac/helpers/refrain-slides.swift.
 *
 * Every question about what a slide shows is answered here (the media playing under it, hidden
 * boxes, the label a box is tied to, which pictures), so the Swift tool only draws. The rules are
 * the ones in propresenter-bundle's docs/RENDERING.md and follow its draw.js; change them together.
 *
 * Pure: no files. The caller says where each picture is (`picture(name, rel)`, a path or null).
 */

const VIDEO = /\.(mp4|m4v|mov)$/i;
const text = (bytes) => Buffer.from(bytes).toString("latin1");

const rgba = (c, opacity = 1) => (c ? [c.red ?? 0, c.green ?? 0, c.blue ?? 0, (c.alpha ?? 1) * opacity] : null);
const shadowOf = (s) => (s?.enable ? { angle: s.angle ?? 315, offset: s.offset ?? 0, radius: s.radius ?? 0, color: rgba(s.color ?? {}, s.opacity ?? 1) } : null);

function fileOf(url) {
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const name = url?.local?.path?.split("/").pop() ?? (decode(url?.absolute_string?.split("/").pop() ?? "") || null);
  return { name, rel: url?.local?.path ?? null };
}

/** The fonts an RTF body names. */
export function rtfFonts(rtf) {
  const table = /\{\\fonttbl(.*?)\}/s.exec(rtf)?.[1] ?? "";
  // Only the fonts some words are set in: a table often lists ones nothing uses.
  const used = new Set([...rtf.replace(table, "").matchAll(/\\f(\d+)(?![a-z\d])/g)].map((m) => m[1]));
  return [...table.matchAll(/\\f(\d+)(?:\\[a-z]+-?\d*)*\s+([^;]+);/g)].filter((m) => used.has(m[1])).map((m) => m[2].trim());
}

/** Whether an RTF body shows any letters once its groups and control words are gone. */
export function rtfHasWords(rtf) {
  const plain = rtf
    .replace(/\{\\(?:fonttbl|colortbl)[^{}]*\}/g, "")
    .replace(/\{\\\*(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, "")
    .replace(/\\uc0|\\u-?\d+ ?/g, (m) => (m === "\\uc0" ? "" : "x"))
    .replace(/\\'[0-9a-f]{2}/gi, "x")
    .replace(/\\([\\{}])/g, "x")
    .replace(/\\[a-zA-Z]+-?\d* ?/g, "")
    .replace(/[{}\\\s]/g, "");
  return plain.length > 0;
}

function placed(media, drawing, picture) {
  const { name, rel } = fileOf(media);
  const d = drawing ?? {};
  return {
    name: name ?? "picture",
    path: name ? picture(name, rel) : null,
    video: VIDEO.test(name ?? ""),
    naturalWidth: d.natural_size?.width ?? 0,
    naturalHeight: d.natural_size?.height ?? 0,
    crop: d.crop_enable ? d.crop_insets ?? {} : null,
    scale: d.scale_behavior ?? 0,
    custom: d.custom_image_bounds ? { x: d.custom_image_bounds.origin?.x ?? 0, y: d.custom_image_bounds.origin?.y ?? 0, w: d.custom_image_bounds.size?.width ?? 0, h: d.custom_image_bounds.size?.height ?? 0 } : null,
  };
}

function textOf(x, label) {
  const t = x.text;
  const a = t.attributes ?? {};
  const ps = a.paragraph_style ?? {};
  const rtf = text(t.rtf_data);
  return {
    rtf: Buffer.from(t.rtf_data).toString("base64"),
    fonts: rtfFonts(rtf),
    label,
    color: rgba(a.text_solid_fill),
    caps: a.capitalization === 1,
    capsRanges: (a.custom_attributes ?? []).filter((c) => c.capitalization === 1).map((c) => [c.range?.start ?? 0, c.range?.end ?? 1e9]),
    rtfSpacing: /\\sl-?\d/.test(rtf),
    lineMultiple: ps.line_height_multiple ?? 0,
    lineSpacing: ps.line_spacing ?? 0,
    tabInterval: ps.default_tab_interval || 84,
    valign: t.vertical_alignment ?? 0,
    margins: { left: t.margins?.left ?? 0, right: t.margins?.right ?? 0, top: t.margins?.top ?? 0, bottom: t.margins?.bottom ?? 0 },
    fit: [2, 3, 4].includes(t.scale_behavior) ? t.scale_behavior : 0,
    grows: t.scale_behavior === 1,
    shadow: shadowOf(t.shadow),
  };
}

/** One element as a box layer, or null when it draws nothing. */
export function boxLayer(el, { picture, label }) {
  const x = el.element ?? {};
  if (x.hidden) return null;
  const tied = Boolean(el.data_links?.some?.((l) => l.slide_Label_Text)) && label != null;
  const hasWords = Boolean(x.text?.rtf_data) && rtfHasWords(text(x.text.rtf_data));
  // A text box with no words draws nothing, its fill included.
  if (((el.info ?? 0) & 2) && !x.fill?.media && !hasWords) return null;
  const b = x.bounds ?? {};
  const shapeType = x.path?.shape?.type;
  const points = x.path?.points ?? [];
  const xy = (p) => [p?.x ?? 0, p?.y ?? 0];
  const shape = shapeType === 2 ? { kind: "ellipse" }
    : ![undefined, 0, 1].includes(shapeType) && points.length > 2 ? { kind: "path", closed: x.path.closed !== false, points: points.map((p) => [xy(p.point), xy(p.q0 ?? p.point), xy(p.q1 ?? p.point)]) }
      : { kind: "rect" };
  const fill = x.fill?.enable && !x.fill.media ? rgba(x.fill.color) : null;
  const mask = x.text_line_mask?.enabled && fill && hasWords
    ? { color: fill, style: x.text_line_mask.mask_style ?? 0, w: x.text_line_mask.width_offset ?? 0, h: x.text_line_mask.height_offset ?? 0, dy: x.text_line_mask.vertical_offset ?? 0 }
    : null;
  const stroke = x.stroke?.enable && x.stroke.width ? { width: x.stroke.width, color: rgba(x.stroke.color ?? {}), dash: { 1: [1, 1], 2: [2, 2], 3: [4, 2] }[x.stroke.style ?? 0] ?? null } : null;
  return {
    type: "box",
    id: x.uuid?.string ?? "",
    name: x.name ?? "",
    rect: { x: b.origin?.x ?? 0, y: b.origin?.y ?? 0, w: b.size?.width ?? 0, h: b.size?.height ?? 0 },
    rotation: x.rotation ?? 0,
    opacity: x.opacity != null && x.opacity < 1 ? x.opacity : 1,
    shape,
    fill,
    feather: x.feather?.enable ? x.feather.radius ?? 0 : 0,
    picture: x.fill?.enable && x.fill.media ? placed(x.fill.media.url, x.fill.media.image?.drawing ?? x.fill.media.video?.drawing, picture) : null,
    mask,
    stroke,
    shadow: shadowOf(x.shadow),
    text: hasWords || (tied && x.text?.rtf_data) ? textOf(x, tied ? String(label).trim() : null) : null,
  };
}

const mediaDrawing = (a) => a.media?.element?.image?.drawing ?? a.media?.element?.video?.drawing;

/**
 * One slide: the media playing under it, then its boxes back to front.
 * @param {any} base the slide's base_slide
 * @param {any[]} actions the cue's actions with the media playing under it
 */
export function slideScene(base, actions, { picture = () => null, label = "" } = {}) {
  const layers = [];
  if (base?.draws_background_color && base.background_color) layers.push({ type: "color", color: rgba(base.background_color) });
  const media = (actions ?? []).filter((a) => a.media && a.isEnabled !== false);
  for (const a of media) layers.push({ type: "picture", ...placed(a.media.element?.url, mediaDrawing(a), picture), blur: Boolean(mediaDrawing(a)?.is_blurred) });
  for (const el of [...(base?.elements ?? [])].reverse()) {
    const layer = boxLayer(el, { picture, label });
    if (layer) layers.push(layer);
  }
  const opaque = (base?.draws_background_color && (base.background_color?.alpha ?? 1) >= 1) || media.some((a) => !/\.png$/i.test(fileOf(a.media.element?.url).name ?? ""));
  return { width: base?.size?.width ?? 1920, height: base?.size?.height ?? 1080, clear: !opaque, layers };
}

// The one media layer: new media replaces what plays; background media carries to later slides,
// foreground media ends at the next; a clear of all layers or the background empties it.
function runLayer(acts, layer) {
  const list = (acts ?? []).filter((a) => a.isEnabled !== false);
  for (const a of [...list.filter((x) => !x.media), ...list.filter((x) => x.media)]) {
    if (a.media && (a.media.element?.image || a.media.element?.video || a.media.element?.url)) layer = { action: a, fg: (a.media.layer_type ?? 0) === 1 };
    else if (a.clear && [0, 2].includes(a.clear.target_layer ?? 0)) layer = null;
  }
  return layer;
}

/** Every slide of a decoded presentation, in the order and with the ids drawPresentation gives. */
export function presentationScenes(doc, { picture } = {}) {
  const cues = new Map((doc.cues ?? []).map((c) => [c.uuid?.string, c]));
  const order = [];
  const seen = new Set();
  for (const g of doc.cue_groups ?? []) {
    for (const id of g.cue_identifiers ?? []) {
      const cue = cues.get(id.string);
      if (cue) { order.push(cue); seen.add(cue); }
    }
  }
  for (const c of doc.cues ?? []) if (!seen.has(c)) order.push(c);
  let layer = null;
  return order.map((cue) => {
    if (layer?.fg) layer = null;
    layer = runLayer(cue.actions, layer);
    const slide = (cue.actions ?? []).find((a) => a.slide);
    const label = slide?.label?.text ?? "";
    const actions = [...(layer ? [layer.action] : []), ...(cue.actions ?? []).filter((a) => !a.media)];
    return { id: cue.uuid?.string ?? null, scene: slideScene(slide?.slide?.presentation?.base_slide, actions, { picture, label }) };
  });
}
