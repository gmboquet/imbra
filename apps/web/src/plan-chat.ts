import { count } from "./presentation.js";
import {
  authoredBy,
  emptyProject,
  projectID,
  type Milestone,
  type Project,
  type Task,
} from "./project-store.js";

/**
 * Editing a plan by typing at it.
 *
 * The panel is where a specification is read and arranged; this is where it is written, because
 * writing a plan is a stream of small statements and a form is the wrong shape for a stream. "task:
 * fetch the DEM" is one line and one keystroke away, and reaching for a panel, a tab and an input to
 * add it is three acts for the same thought.
 *
 * **The grammar is understood by the client, not by a model.** A drafting request is a full run and
 * takes minutes; an edit that took minutes would not be interactive, it would be correspondence. So
 * the verbs below are parsed here and applied instantly, and anything the grammar does not recognise
 * is left alone — it stays an ordinary question and runs the way every other message runs.
 *
 * **Nothing is captured that was not addressed.** The conversation is not put into a mode. A line only
 * edits a plan if it opens with one of these verbs *and* a project is open; every other message is a
 * question. The alternative — binding a conversation so that everything typed becomes a task — turns
 * the moment somebody asks a question into a silent edit, and they find out later.
 */

export type PlanEdit =
  | { kind: "start"; name: string }
  | { kind: "task"; title: string; after: string | null }
  | {
      kind: "milestone";
      name: string;
      dueISO: string | null;
      undated: boolean;
      /** What was offered as a date and could not be read, so the reply can name it. */
      unreadDate: string | null;
    }
  | { kind: "input"; name: string; format: string; where: string }
  | { kind: "objective"; text: string }
  | { kind: "schema"; text: string }
  | { kind: "criterion"; text: string }
  | { kind: "accept"; key: string; value: string | number | boolean }
  | { kind: "done"; title: string }
  | {
      kind: "drop";
      title: string;
      /**
       * What was named as being removed, when it was. "remove the milestone survey" must not remove a
       * task that happens to mention the survey, which it did while the noun was parsed and discarded;
       * the shorthand `drop:` names neither, and then a name matching both is asked about.
       */
      noun: "task" | "milestone" | null;
    }
  | { kind: "assign"; title: string; member: string }
  | { kind: "close" };

/**
 * The verbs, and the one rule that keeps them from eating a conversation.
 *
 * Each must be at the very start of the message and followed by a space, so a sentence that merely
 * contains the word does not become an edit. "The objective: to be clear" is prose in the middle of a
 * paragraph and stays prose; a line that *begins* "objective: " is somebody addressing the plan.
 */
const VERBS = [
  "plan",
  "task",
  "milestone",
  "input",
  "objective",
  "schema",
  "criterion",
  "accept",
  "done",
  "drop",
  "assign",
] as const;

const VERB = new RegExp(`^\\s*(?:/)?(${VERBS.join("|")})\\s*:\\s*(.+)$`, "is");
const CLOSE = /^\s*(?:\/)?(?:close|leave|finish)\s+(?:the\s+|this\s+)?(?:plan|project)\s*[.!]?\s*$/i;

/**
 * What people actually type.
 *
 * The colon grammar below is a shorthand, and a shorthand is only any use to somebody who already
 * knows it. Its documentation appears when a plan opens — which is after you have already had to know
 * `plan:` to get there, so a first-time reader cannot discover it at all. Found the only way this sort
 * of thing is found: somebody typed *"Start a new project for downloading fossil data"*, it went to a
 * model as an ordinary question, and a small coder model answered by printing a made-up
 * `create_project` tool call as text. Nothing about that was recoverable by the person reading it.
 *
 * So the natural forms are first-class. Two rules keep them from eating a conversation:
 *
 *   - every pattern is anchored to the start of the message and is **imperative** — an instruction,
 *     not a question;
 *   - every editing pattern names its noun (*task*, *milestone*, *input*, *criterion*), so "add a
 *     task to fetch the DEM" is an edit and "what task should we do first?" is a question.
 *
 * Starting is the exception that needs no noun beyond the word project or plan itself, because that
 * word *is* the noun.
 */
const NATURAL: Array<{ re: RegExp; read: (m: RegExpExecArray) => PlanEdit | null }> = [
  // Starting. The one that has to work before anybody has learned anything.
  {
    re: /^\s*(?:let'?s\s+|please\s+)?(?:start|create|make|begin|open|set\s+up|spin\s+up)\s+(?:a\s+|an\s+|the\s+)?(?:new\s+)?(?:project|plan)\s*(?:for|to|on|about|called|named|titled|:)?\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "start", name: m[1]!.trim() }),
  },
  {
    re: /^\s*new\s+(?:project|plan)\s*(?:for|to|on|about|called|named|titled|:)?\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "start", name: m[1]!.trim() }),
  },
  {
    re: /^\s*(?:let'?s\s+)?plan\s+(?:for\s+|out\s+)?(.+?)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "start", name: m[1]!.trim() }),
  },
  // Editing. Each names its noun, so a question about the same subject is left alone.
  {
    re: /^\s*(?:please\s+)?(?:add|create)\s+(?:a\s+|an\s+|the\s+)?task\s*(?:to|for|called|named|:)?\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => readTask(m[1]!.trim()),
  },
  {
    re: /^\s*(?:please\s+)?(?:add|create|set)\s+(?:a\s+|an\s+|the\s+)?milestone\s*(?:for|called|named|:)?\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => readMilestone(m[1]!.trim()),
  },
  {
    re: /^\s*(?:please\s+)?(?:add|declare|register)\s+(?:a\s+|an\s+|the\s+)?input\s*(?:called|named|:)?\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => readInput(m[1]!.trim()),
  },
  {
    re: /^\s*(?:please\s+)?(?:add|set)\s+(?:a\s+|the\s+)?criterion\s*(?:that|:)?\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "criterion", text: m[1]!.trim() }),
  },
  {
    re: /^\s*(?:the\s+)?objective\s+(?:is|should\s+be)\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "objective", text: m[1]!.trim() }),
  },
  {
    re: /^\s*(?:please\s+)?mark\s+(.+?)\s+(?:as\s+)?(?:done|finished|complete)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "done", title: m[1]!.trim() }),
  },
  {
    // The noun is required: "remove the DEM" is ambiguous, "remove the task fetch the DEM" is not.
    re: /^\s*(?:please\s+)?(?:remove|delete|drop)\s+(?:the\s+)?(task|milestone)\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "drop", title: m[2]!.trim(), noun: m[1]!.toLowerCase() === "milestone" ? "milestone" : "task" }),
  },
  {
    re: /^\s*(?:please\s+)?assign\s+(.+?)\s+to\s+(.+?)\s*[.!]?\s*$/i,
    read: (m) => ({ kind: "assign", title: m[1]!.trim(), member: m[2]!.trim() }),
  },
];

/* --------------------------------------------------------------- what each verb's argument means */

/** An ISO date, or one of the two other spellings anybody actually types. Anything else is refused. */
export function readDate(raw: string): string | null {
  const text = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    // Checked rather than trusted: 2026-13-40 parses as a string and is not a date.
    const at = Date.parse(`${text}T00:00:00Z`);
    return Number.isFinite(at) && new Date(at).toISOString().startsWith(text) ? text : null;
  }
  const slashed = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (slashed) {
    // Day first, because everything else in this application is written for a reader who writes dates
    // that way, and guessing between the two silently is worse than refusing.
    const [, day, month, year] = slashed;
    return readDate(`${year}-${month!.padStart(2, "0")}-${day!.padStart(2, "0")}`);
  }
  return null;
}

/** Shared by both grammars, so "add a task to X after Y" and "task: X after Y" cannot diverge. */
function readTask(rest: string): PlanEdit {
  const after = /^(.*?)\s+after\s+(.+)$/is.exec(rest);
  return after
    ? { kind: "task", title: after[1]!.trim(), after: after[2]!.trim() }
    : { kind: "task", title: rest, after: null };
}

function readMilestone(rest: string): PlanEdit {
  const by = /^(.*?)\s+by\s+(\S+)\s*$/is.exec(rest);
  if (!by) return { kind: "milestone", name: rest, dueISO: null, undated: true, unreadDate: null };
  const dueISO = readDate(by[2]!);
  // A date nobody could read is not silently dropped and not guessed at: the milestone is made
  // undated and the reply names what could not be read, because a milestone dated wrongly is worse
  // than one undated.
  return dueISO === null
    ? { kind: "milestone", name: rest, dueISO: null, undated: true, unreadDate: by[2]! }
    : { kind: "milestone", name: by[1]!.trim(), dueISO, undated: false, unreadDate: null };
}

function readInput(rest: string): PlanEdit {
  const parts = rest.split(/\s*[·|]\s*/).map((part) => part.trim());
  return {
    kind: "input",
    name: parts[0] ?? rest,
    format: parts[1] ?? "",
    where: parts.slice(2).join(" · "),
  };
}

/**
 * Read a line as a plan edit, or say it is not one.
 *
 * `planIsOpen` is what stops the grammar from hijacking a conversation that has no plan in it: with
 * nothing open only *starting* one means anything, and every other line is a question. A person who
 * types "add a task to X" at a workspace with no project gets their question asked, which is the
 * honest reading of a verb with no object.
 */
export function parsePlanLine(text: string, planIsOpen: boolean): PlanEdit | null {
  if (CLOSE.test(text)) return planIsOpen ? { kind: "close" } : null;

  const found = VERB.exec(text);
  if (found) {
    const verb = found[1]!.toLowerCase();
    const rest = found[2]!.trim();
    if (rest === "") return null;
    if (verb === "plan") return { kind: "start", name: rest };
    if (!planIsOpen) return null;
    switch (verb) {
      case "task":
        return readTask(rest);
      case "milestone":
        return readMilestone(rest);
      case "input":
        return readInput(rest);
      case "objective":
        return { kind: "objective", text: rest };
      case "schema":
        return { kind: "schema", text: rest };
      case "criterion":
        return { kind: "criterion", text: rest };
      case "accept": {
        const at = rest.indexOf("=");
        if (at < 0) return null;
        const key = rest.slice(0, at).trim();
        const raw = rest.slice(at + 1).trim();
        if (key === "") return null;
        const value =
          raw === "true"
            ? true
            : raw === "false"
              ? false
              : raw !== "" && Number.isFinite(Number(raw))
                ? Number(raw)
                : raw;
        return { kind: "accept", key, value };
      }
      case "done":
        return { kind: "done", title: rest };
      case "drop":
        return { kind: "drop", title: rest, noun: null };
      case "assign": {
        const to = /^(.*?)\s+to\s+(.+)$/is.exec(rest);
        return to ? { kind: "assign", title: to[1]!.trim(), member: to[2]!.trim() } : null;
      }
      default:
        return null;
    }
  }

  // The shorthand did not match, so try the way somebody would actually say it.
  for (const pattern of NATURAL) {
    const hit = pattern.re.exec(text);
    if (!hit) continue;
    const edit = pattern.read(hit);
    if (edit === null) continue;
    // Everything but starting needs something to edit; with nothing open those are questions.
    if (edit.kind !== "start" && !planIsOpen) return null;
    return edit;
  }
  return null;
}

/**
 * The one thing a typed name picks out, if it picks out exactly one.
 *
 * Loose, because nobody retypes a task title exactly: "done: elevation" finishes "fetch the elevation
 * model". But not first-come. This was `find` over a two-way `includes`, so a name took whichever
 * title came first that contained it *or that it contained* — "remove the task f" removed "fetch the
 * DEM", and with a task called "a", "mark fetch the data as done" finished "a", because "a" is in
 * "data". A removal made on a guess is not recoverable from the chat, so a guess is not made:
 *
 *   - a title typed exactly is that title, however many others contain it;
 *   - otherwise exactly one title may contain what was typed;
 *   - two or more is a question back, naming them.
 *
 * What was typed containing a title no longer counts. It was the direction that let a one-letter title
 * match nearly any sentence, and typing more than the name is rare where typing less is the norm.
 */
export type Picked<T> = { found: T } | { none: true } | { several: readonly T[] };

export function pick<T>(items: readonly T[], nameOf: (item: T) => string, wanted: string): Picked<T> {
  const want = wanted.trim().toLowerCase();
  if (want === "") return { none: true };
  const exact = items.filter((item) => nameOf(item).trim().toLowerCase() === want);
  const hits = exact.length > 0 ? exact : items.filter((item) => nameOf(item).toLowerCase().includes(want));
  if (hits.length === 0) return { none: true };
  return hits.length === 1 ? { found: hits[0]! } : { several: hits };
}

/** The question back when a name picks out more than one thing. */
function several<T>(hits: readonly T[], nameOf: (item: T) => string, wanted: string, noun: string, plural: string): string {
  const shown = hits.slice(0, 3).map((item) => `"${nameOf(item)}"`).join(", ");
  const more = hits.length > 3 ? `, and ${hits.length - 3} more` : "";
  return `${count(hits.length, noun, plural)} match "${wanted}" — ${shown}${more}. Use more of the name`;
}

export interface EditContext {
  now: string;
  principalID: string;
  /** Team member names, for `assign:`. An unknown name is refused rather than invented. */
  team: ReadonlyArray<{ id: string; name: string }>;
}

export interface EditResult {
  project: Project;
  /** What to say back, in the transcript. Always a fact about what changed, never "ok". */
  said: string;
}

/**
 * Apply an edit, or say why it could not be.
 *
 * Every success returns a sentence naming the new state — "added · 3 tasks" — rather than an
 * acknowledgement. A confirmation that says only "done" leaves somebody to open the panel to find out
 * whether it did what they meant, which is the trip this whole route exists to save.
 */
export function applyPlanEdit(
  project: Project,
  edit: PlanEdit,
  context: EditContext,
): EditResult | { error: string } {
  const by = { kind: "person" as const, id: context.principalID };

  switch (edit.kind) {
    case "start":
    case "close":
      // Handled by the caller: both change which project is open, which is not a property of one.
      return { error: "that is not an edit to a project" };

    case "task": {
      const dependsOn: string[] = [];
      if (edit.after !== null) {
        const on = pick(project.tasks, (task) => task.title, edit.after);
        if ("none" in on) return { error: `no task here is called "${edit.after}", so nothing was added` };
        if ("several" in on) return { error: several(on.several, (task) => task.title, edit.after, "task", "tasks") };
        dependsOn.push(on.found.taskID);
      }
      const task: Task = {
        taskID: projectID("task"),
        title: edit.title,
        dependsOn,
        assignedTo: [],
        estimate: { hours: null, tokens: null },
        milestoneID: null,
        state: "planned",
        carriedOutBy: [],
        note: null,
      };
      const tasks = [...project.tasks, task];
      return {
        project: { ...project, tasks },
        said:
          edit.after === null
            ? `Added "${edit.title}" — ${count(tasks.length, "task")}.`
            : `Added "${edit.title}", waiting on "${edit.after}" — ${count(tasks.length, "task")}.`,
      };
    }

    case "milestone": {
      const milestone: Milestone = {
        milestoneID: projectID("milestone"),
        name: edit.name,
        dueISO: edit.dueISO,
        state: "open",
        note: null,
      };
      const milestones = [...project.milestones, milestone];
      return {
        project: { ...project, milestones },
        said: edit.undated
          ? `Added "${edit.name}". ${edit.unreadDate === null ? "It has no date" : `I could not read "${edit.unreadDate}" as a date, so it has none`}` +
          ` — say "by 2026-10-15" to give it one. ${count(milestones.length, "milestone")}.`
          : `Added "${edit.name}", due ${edit.dueISO}. ${count(milestones.length, "milestone")}.`,
      };
    }

    case "input": {
      const inputs = [
        ...project.inputs,
        {
          inputID: projectID("input"),
          name: edit.name,
          modality: "",
          format: edit.format,
          where: edit.where,
          approximateBytes: null,
          note: null,
        },
      ];
      return {
        project: { ...project, inputs },
        said: `Added "${edit.name}" — ${count(inputs.length, "input")}. The data tab says whether this machine can read it.`,
      };
    }

    case "objective":
      return {
        project: { ...project, spec: { ...project.spec, objective: authoredBy(edit.text, by, context.now) } },
        said: `Objective set.`,
      };

    case "schema":
      return {
        project: { ...project, spec: { ...project.spec, outputSchema: authoredBy(edit.text, by, context.now) } },
        said: `Output schema set — nothing checks it until submission.`,
      };

    case "criterion": {
      const criteria = [
        ...project.spec.criteria,
        { id: projectID("criterion"), text: authoredBy(edit.text, by, context.now), measurable: false },
      ];
      return {
        project: { ...project, spec: { ...project.spec, criteria } },
        said:
          `Added — ${count(criteria.length, "criterion", "criteria")}. These are prose and do not travel; ` +
          `use "accept: key=value" for a setting the runtime checks.`,
      };
    }

    case "accept": {
      const acceptance = [
        ...project.spec.acceptance.filter((pair) => pair.key !== edit.key),
        { key: edit.key, value: edit.value },
      ];
      return {
        project: { ...project, spec: { ...project.spec, acceptance } },
        said: `Set ${edit.key} = ${String(edit.value)} — this one travels with the submission.`,
      };
    }

    case "done": {
      const picked = pick(project.tasks, (held) => held.title, edit.title);
      if ("none" in picked) return { error: `no task here is called "${edit.title}"` };
      if ("several" in picked) return { error: several(picked.several, (held) => held.title, edit.title, "task", "tasks") };
      const task = picked.found;
      const tasks = project.tasks.map((held) =>
        held.taskID === task.taskID ? { ...held, state: "done" as const } : held,
      );
      const left = tasks.filter((held) => held.state === "planned" || held.state === "running").length;
      return {
        project: { ...project, tasks },
        said: `Marked "${task.title}" done — ${count(left, "task")} still open.`,
      };
    }

    case "drop": {
      const tasks = edit.noun === "milestone" ? { none: true as const } : pick(project.tasks, (held) => held.title, edit.title);
      const milestones = edit.noun === "task" ? { none: true as const } : pick(project.milestones, (held) => held.name, edit.title);
      if ("several" in tasks) return { error: several(tasks.several, (held) => held.title, edit.title, "task", "tasks") };
      if ("several" in milestones) {
        return { error: several(milestones.several, (held) => held.name, edit.title, "milestone", "milestones") };
      }
      // Named nothing and matches one of each: which one goes is the reader's to say, not the order the
      // checks happen to run in.
      if ("found" in tasks && "found" in milestones) {
        return {
          error:
            `"${edit.title}" is both the task "${tasks.found.title}" and the milestone "${milestones.found.name}" — ` +
            `say "remove the task …" or "remove the milestone …"`,
        };
      }
      const task = "found" in tasks ? tasks.found : null;
      if (task) {
        return {
          project: {
            ...project,
            tasks: project.tasks
              .filter((held) => held.taskID !== task.taskID)
              // A dependency on something that no longer exists is a task waiting forever.
              .map((held) => ({ ...held, dependsOn: held.dependsOn.filter((d) => d !== task.taskID) })),
          },
          said: `Removed "${task.title}".`,
        };
      }
      const milestone = "found" in milestones ? milestones.found : null;
      if (milestone) {
        return {
          project: {
            ...project,
            milestones: project.milestones.filter((held) => held.milestoneID !== milestone.milestoneID),
            tasks: project.tasks.map((held) =>
              held.milestoneID === milestone.milestoneID ? { ...held, milestoneID: null } : held,
            ),
          },
          said: `Removed the milestone "${milestone.name}".`,
        };
      }
      return {
        error: edit.noun === null ? `nothing here is called "${edit.title}"` : `no ${edit.noun} here is called "${edit.title}"`,
      };
    }

    case "assign": {
      const picked = pick(project.tasks, (held) => held.title, edit.title);
      if ("none" in picked) return { error: `no task here is called "${edit.title}"` };
      if ("several" in picked) return { error: several(picked.several, (held) => held.title, edit.title, "task", "tasks") };
      const task = picked.found;
      const reachable = pick(context.team, (held) => held.name, edit.member);
      if ("several" in reachable) {
        return { error: several(reachable.several, (held) => held.name, edit.member, "person", "people") };
      }
      const member = "found" in reachable ? reachable.found : null;
      // Refused rather than invented: an assignment to a name nothing can reach is a task nobody is
      // doing, dressed as one somebody is.
      if (!member) {
        return {
          error:
            `nobody reachable here is called "${edit.member}" — the team tab lists who is, ` +
            `and an assignment to somebody absent would read as work being done`,
        };
      }
      return {
        project: {
          ...project,
          tasks: project.tasks.map((held) =>
            held.taskID === task.taskID
              ? {
                  ...held,
                  assignedTo: [{ memberID: member.id, nameAtAssignment: member.name, at: context.now }],
                }
              : held,
          ),
        },
        said: `"${task.title}" is ${member.name}'s.`,
      };
    }
  }
}

/** A project started from a line of chat, named by whatever followed the verb. */
export function startProject(name: string, at: string): Project {
  return emptyProject(name, at);
}

/**
 * What the chat says when a plan opens, which is also the only place the grammar is documented.
 *
 * A grammar nobody is told about is a grammar nobody uses. This is short on purpose: six verbs a
 * person can hold in their head, and the panel for everything else.
 */
export const PLAN_HELP =
  'Say what you want: "add a task to fetch the DEM" · "add a task to fuse after fetch the DEM" · ' +
  '"add a milestone for draft findings by 2026-10-15" · "add an input dem · GeoTIFF · /data" · ' +
  '"the objective is …" · "mark fetch the DEM as done" · "remove the task …" · ' +
  '"assign fetch the DEM to base3" · "close the plan". ' +
  'The short forms work too — "task: …", "milestone: … by …", "accept: requires_evidence=true". ' +
  "Anything else is an ordinary question and runs as one.";
