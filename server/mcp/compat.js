/**
 * Compatibility, and the plan the person approves before a file is made.
 *
 * Why it exists: a playlist built from a newer ProPresenter's export imported fine on that version and
 * corrupted on the one the church actually runs, and media links held absolute paths into the exporting
 * Mac's folders, so nothing attached on another machine. Neither shows in the file until it fails on import.
 * So the tools that make a new file stop first: the assistant states a plan, the person approves or changes
 * it, and only then do refrain_make_copy, refrain_build_from, refrain_workspace_to_presentation and
 * refrain_build_script_bundle run.
 *
 * Nothing here is a ProPresenter version table. It reads what the files themselves say (the application_info
 * each carries), reports it, and makes the person say which ProPresenter will import the result.
 */
import { randomUUID } from "node:crypto";

const lib = () => import("propresenter-bundle");
const ABSOLUTE = /^(file:\/\/|\/Users\/|\/Volumes\/|\/home\/|[A-Za-z]:[\\/])/;
// Roots that travel with a file: the importing workspace's own folder (10) and the file's own assets (12).
const PORTABLE_ROOTS = new Set([10, 12, "ROOT_SHOW", "ROOT_CURRENT_RESOURCE"]);
const PATHS_SHOWN = 4;

/** What a file says about itself: the ProPresenter that wrote it, and media pointing at a folder on one computer. */
export async function compatOf(bytes) {
  const p = await lib();
  let docs;
  if (p.isZip(bytes)) {
    const entries = p.readBundle(bytes);
    docs = entries.some((e) => /(^|\/)Theme$/.test(e.name))
      ? [p.readThemeFile(bytes).doc]
      : entries.filter((e) => /\.pro$/i.test(e.name)).map((e) => p.decodePresentation(e.data).doc);
  } else docs = [p.decodePresentation(bytes).doc];
  const versions = new Set();
  const majors = new Set();
  const absolute = new Set();
  // A media URL carries the writer's full path even when it also has a portable one, so the root decides.
  const walk = (o) => {
    if (!o || typeof o !== "object" || o instanceof Uint8Array) return;
    if (typeof o.absolute_string === "string" && !PORTABLE_ROOTS.has(o.local?.root) && ABSOLUTE.test(o.absolute_string)) absolute.add(o.absolute_string);
    for (const v of Object.values(o)) walk(v);
  };
  for (const d of docs) {
    // ProPresenter's own version only: application_info also holds the computer's OS version.
    const v = d.application_info?.application_version;
    if (v?.major_version) {
      majors.add(Number(v.major_version));
      versions.add([v.major_version, v.minor_version ?? 0, v.patch_version ?? 0].join("."));
    }
    walk(d);
  }
  return { version: [...versions].join(", ") || null, majors: [...majors], absolute: [...absolute] };
}

/** The church runs ProPresenter 21 through the end of January 2027, then 22. A plan shows this as its assumption. */
export const defaultTarget = (now = new Date()) => (now <= new Date("2027-02-01T00:00:00") ? "21" : "22");

const plans = new Map();
const MEDIA = ["stay", "travel", "none"];
const majorOf = (version) => Number(String(version).match(/\d+/)?.[0]);
/** One file, however it was named: a working copy, or a path and the presentation inside it. */
const keyOf = (s) => (s?.copy_id ? `copy ${s.copy_id}` : `${s?.path} ${String(s?.inside ?? "").toLowerCase().replace(/\.pro$/, "")}`);

/** The questions still open on a plan. */
function open(plan) {
  const q = [];
  if (!plan.answers.media) {
    q.push({
      id: "media",
      question: plan.absolute.length
        ? `${plan.absolute.length} media link(s) point into one computer's folders (${plan.absolute.slice(0, PATHS_SHOWN).join(", ")}). Will the media be on the importing computer at those paths ("stay"), travel with the file ("travel"), or is none used ("none")?`
        : "Will the slides use media, and does it travel with the file? Answer stay, travel or none.",
      options: MEDIA,
    });
  }
  const newer = plan.majors.filter((m) => m > majorOf(plan.answers.target_version));
  if (newer.length && !plan.answers.newer_ok) q.push({ id: "newer_ok", question: `A file here was written by ProPresenter ${newer.join(" and ")}, newer than the target ${plan.answers.target_version}. It can import corrupted there. Go ahead anyway (true), or use a file written by ${plan.answers.target_version}?`, options: [true, false] });
  if (plan.majors.length > 1 && !plan.answers.mixed_ok) q.push({ id: "mixed_ok", question: `The files come from different ProPresenter versions (${plan.versions.join(" and ")}). Mixing them can import badly on the older one. Go ahead anyway (true) or pick files from one version?`, options: [true, false] });
  return q;
}

const textOf = (plan) => [
  `Plan: ${plan.goal}`,
  plan.sources.length ? `Using: ${plan.sources.map((s) => `${s.name}${s.version ? ` (ProPresenter ${s.version})` : ""}`).join("; ")}` : null,
  "Result: a new file in Refrain's staging folder. Originals are not touched.",
  `Target: ProPresenter ${plan.answers.target_version}${plan.assumedTarget ? " (assumed from the date: 21 until the end of January 2027, then 22; change it if this file is for the other)" : ""}`,
  `Media: ${plan.answers.media ?? "not answered yet"}${plan.absolute.length ? `; ${plan.absolute.length} absolute link(s) found` : ""}`,
].filter(Boolean).join("\n");

/** refrain_plan_change: state, change and approve the plan. Approval is the person's, passed on by the assistant. */
export async function planTool(args, env, sourceBytes) {
  let plan = args.plan_id ? plans.get(args.plan_id) : null;
  if (args.plan_id && !plan) throw new Error(`No plan ${args.plan_id}. Start one by calling refrain_plan_change with a goal.`);
  if (!plan) {
    if (!String(args.goal ?? "").trim()) throw new Error("Say what is being made: goal is a short sentence.");
    const sources = [];
    for (const s of args.sources ?? []) {
      const src = await sourceBytes(s, env);
      sources.push({ key: keyOf(s), name: src.where.split("/").pop(), ...(await compatOf(src.bytes)) });
    }
    plan = { id: randomUUID(), goal: String(args.goal).trim(), sources, absolute: [...new Set(sources.flatMap((s) => s.absolute))], majors: [...new Set(sources.flatMap((s) => s.majors))], versions: [...new Set(sources.map((s) => s.version).filter(Boolean))], answers: { target_version: defaultTarget() }, assumedTarget: true, approved: false };
    plans.set(plan.id, plan);
  }
  if (args.answers) {
    // Checked before anything changes, and any change sends the plan back for the person's yes.
    const a = { ...args.answers };
    if (a.media !== undefined && !MEDIA.includes(a.media)) throw new Error(`media is one of ${MEDIA.join(", ")}.`);
    plan.approved = false;
    if (a.target_version !== undefined) {
      if (!majorOf(a.target_version)) throw new Error("target_version is a ProPresenter version number, such as 21 or 22.");
      a.target_version = String(a.target_version);
      plan.assumedTarget = false;
      // A yes to a newer file was for the old target.
      if (a.target_version !== plan.answers.target_version) delete plan.answers.newer_ok;
    }
    Object.assign(plan.answers, a);
  }
  const ask = open(plan);
  // A yes only counts for a plan the person has seen: an existing one, unchanged by this call.
  const seen = Boolean(args.plan_id) && !args.answers;
  if (args.approved === true && seen && !ask.length) plan.approved = true;
  const reason = args.approved !== true || plan.approved ? null : ask.length ? "Not approved yet: questions are open." : "Not approved yet: show the person this plan, then call with only plan_id and approved: true.";
  return {
    plan_id: plan.id,
    approved: plan.approved,
    script: textOf(plan),
    ask_before_building: ask,
    prompts: plan.approved ? [] : ask.length ? ["Answer the open questions, or modify the plan."] : ["Approve", "Modify"],
    next: plan.approved
      ? "Approved. Pass plan_id to refrain_make_copy, refrain_build_from, refrain_workspace_to_presentation or refrain_build_script_bundle."
      : ask.length ? "Put the open questions to the person, then call again with plan_id and their answers." : "Show the person the plan. On their yes, call again with plan_id and approved: true. If they want a change, call with the changed answers.",
    ...(reason ? { reason } : {}),
  };
}

/** The files a tool is about to read, as its arguments name them. */
const filesOf = (tool, args) => (tool === "refrain_make_copy" ? [{ path: args.path, inside: args.inside }] : tool === "refrain_build_from" ? [args.source] : []);

/** Stops a tool that makes a file until a plan covering its source is approved. */
export function requireApprovedPlan(planId, tool, args = {}) {
  const plan = planId ? plans.get(planId) : null;
  if (!plan) throw new Error("Plan first. Call refrain_plan_change with a goal and the files involved, show the person the plan, and pass its plan_id here once they approve it. This stops a file being made for the wrong ProPresenter version or with media that will not attach.");
  if (!plan.approved) throw new Error("That plan is not approved yet. Show the person the plan from refrain_plan_change and wait for their yes.");
  for (const file of filesOf(tool, args)) {
    if (!plan.sources.some((s) => s.key === keyOf(file))) throw new Error("That plan did not include this file, so its version and media were never checked. Make a new plan with it in sources, named the same way.");
  }
}
