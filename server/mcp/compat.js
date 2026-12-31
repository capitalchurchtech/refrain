/**
 * Compatibility, and the plan the person approves before a file is made.
 *
 * Why it exists: a playlist built from a newer ProPresenter's export imported fine on that version and
 * corrupted on the one the church actually runs, and media links held absolute paths into the exporting
 * Mac's folders, so nothing attached on another machine. Neither shows in the file until it fails on import.
 * So the tools that make a new file stop first: the assistant states a plan, the person approves or changes
 * it, and only then do refrain_make_copy, refrain_build_from refrain_workspace_to_presentation and refrain_build_script_bundle run.
 *
 * Nothing here is a ProPresenter version table. It reads what the files themselves say (the application_info
 * each carries), reports it, and makes the person say which ProPresenter will import the result.
 */
import { randomUUID } from "node:crypto";

const lib = () => import("propresenter-bundle");
const ABSOLUTE = /^(file:\/\/|\/Users\/|\/Volumes\/|\/home\/|[A-Za-z]:[\\/])/;
const PATHS_SHOWN = 4;

/** What a file says about itself: the ProPresenter that wrote it, and media pointing at a folder on one computer. */
export async function compatOf(bytes) {
  const p = await lib();
  const docs = [];
  if (p.isZip(bytes)) {
    for (const e of p.readBundle(bytes)) if (/\.pro$/i.test(e.name)) docs.push(p.decodePresentation(e.data).doc);
  } else docs.push(p.decodePresentation(bytes).doc);
  const stamps = new Set();
  const absolute = new Set();
  const walk = (o) => {
    if (typeof o === "string") { if (ABSOLUTE.test(o)) absolute.add(o); return; }
    if (o && typeof o === "object") for (const v of Object.values(o)) walk(v);
  };
  for (const d of docs) {
    if (d.application_info) stamps.add(JSON.stringify(d.application_info, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
    walk(d.cues);
  }
  return { stamp: [...stamps].sort().join(" | ") || null, version: versionLabel([...stamps]), absolute: [...absolute] };
}

/** "21.0.1" from the major, minor and patch numbers a stamp holds, wherever they sit in it. */
function versionLabel(stamps) {
  const out = stamps.map((s) => {
    const n = {};
    JSON.parse(s, (k, v) => { if (/^(major|minor|patch)/.test(k) && Number.isFinite(Number(v))) n[k.slice(0, 3)] = Number(v); return v; });
    return ["maj", "min", "pat"].map((k) => n[k]).filter((x) => x !== undefined).join(".") || "unknown";
  });
  return [...new Set(out)].join(", ") || null;
}

/** The church runs ProPresenter 21 through the end of January 2027, then 22. A plan shows this as its assumption. */
export const defaultTarget = (now = new Date()) => (now <= new Date("2027-02-01T00:00:00") ? "21" : "22");

const plans = new Map();
const MEDIA = ["stay", "travel", "none"];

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
  if (plan.mixed && !plan.answers.mixed_ok) q.push({ id: "mixed_ok", question: `The files come from different ProPresenter versions (${plan.versions.join(" and ")}). Mixing them can import badly on the older one. Go ahead anyway (true) or pick files from one version?`, options: [true, false] });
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
      const c = await compatOf(src.bytes);
      sources.push({ name: src.where.split("/").pop(), stamp: c.stamp, version: c.version, absolute: c.absolute });
    }
    const versions = [...new Set(sources.map((s) => s.stamp).filter(Boolean))];
    plan = { id: randomUUID(), goal: String(args.goal).trim(), sources, absolute: [...new Set(sources.flatMap((s) => s.absolute))], versions: [...new Set(sources.map((s) => s.version).filter(Boolean))], mixed: versions.length > 1, answers: { target_version: defaultTarget() }, assumedTarget: true, approved: false };
    plans.set(plan.id, plan);
  }
  Object.assign(plan.answers, args.answers ?? {});
  if (args.answers && "target_version" in args.answers) { plan.answers.target_version = String(args.answers.target_version); plan.assumedTarget = false; }
  if (plan.answers.media && !MEDIA.includes(plan.answers.media)) { delete plan.answers.media; throw new Error(`media is one of ${MEDIA.join(", ")}.`); }
  const ask = open(plan);
  // A change to the answers sends the plan back for the person's yes.
  if (args.answers) plan.approved = false;
  if (args.approved === true && !ask.length) plan.approved = true;
  const reason = args.approved === true && ask.length ? "Not approved yet: questions are open." : null;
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

/** Stops a tool that makes a file until its plan is approved. */
export function requireApprovedPlan(planId) {
  const plan = planId ? plans.get(planId) : null;
  if (plan?.approved) return plan;
  throw new Error(planId && plan
    ? "That plan is not approved yet. Show the person the plan from refrain_plan_change and wait for their yes."
    : "Plan first. Call refrain_plan_change with a goal and the files involved, show the person the plan, and pass its plan_id here once they approve it. This stops a file being made for the wrong ProPresenter version or with media that will not attach.");
}

/** For tests: forget every plan. */
export const forgetPlans = () => plans.clear();
