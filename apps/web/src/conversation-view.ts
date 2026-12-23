import {
  filterConversations,
  orderConversations,
  unreadSummary,
  type Conversation,
  type Filter,
  type Project,
} from "./conversations.js";
import { count } from "./presentation.js";
import { dateIn, t } from "./i18n.js";

/**
 * The list of chat histories beside the conversation.
 *
 * Two counts are shown separately and never added together. Unread is news. Waiting is a run that has
 * stopped and will not move until somebody answers it. A single badge covering both would let a
 * blocked run hide inside a pile of chatter, which is the failure the whole ordering exists to prevent.
 */

export class ConversationViewError extends Error {}

export interface ListOptions {
  /**
   * Conversations whose messages the app can still show.
   *
   * Two thirds of a seeded list opened onto nothing, and every row looked equally promising until it
   * was clicked. A row that cannot show anything should say so before it is opened, not after.
   */
  readable?: ReadonlySet<string>;
  filter: Filter;
  projects: readonly Project[];
  /** The one being read, so it can be marked without a second render pass. */
  activeId: string | null;
  /** Which rows are expanded to show what they're carrying — see the disclosure toggle below. */
  expanded?: ReadonlySet<string>;
  /**
   * A conversation's attached local projects, resolved to a name.
   *
   * Passed in rather than read here: the records themselves live in `project-store.ts`'s own,
   * conversation-scoped storage, not in `Conversation` — only the ids do (`attachedProjectIds`) — and
   * this module stays free of that dependency the way it already is of every other data store.
   */
  attachedProjects?: ReadonlyMap<string, readonly { id: string; name: string }[]>;
}

/**
 * Initials for a participant, so a row shows who is in it without spelling out three names.
 *
 * Two at most. Beyond that the row becomes a list of avatars and stops being scannable, and the count
 * carries the rest.
 */
function participantMark(conversation: Conversation): string {
  const names = conversation.participants.filter((p) => p.kind === "agent").map((p) => p.displayName);
  if (names.length === 0) return "·";
  return names
    .slice(0, 2)
    .map((n) => n.replace(/^@/, "").charAt(0).toUpperCase())
    .join("");
}

/**
 * A timestamp as a list wants it: today by clock, this week by day, older by date.
 *
 * Days counted by the calendar where the reader is, not by twenty-four-hour spans: at 08:30 on a
 * Sunday, 09:00 the day before was "under a day ago" and showed as a bare time, as if it were this
 * morning, and the Sunday before showed as "Sun" — which reads as today.
 */
export function listTime(updatedAt: string, now: Date = new Date()): string {
  const at = new Date(updatedAt);
  if (Number.isNaN(at.getTime())) return "";
  const midnight = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  // Rounded, because a day that crosses a clock change is twenty-three or twenty-five hours long.
  const days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
  // In the language the app is read in, as its dates are (`dateIn`): the browser's own wrote "07:28 AM"
  // beside "2026年10月1日" in a Chinese Library (2026-10-01).
  if (days <= 0) return dateIn(at, { hour: "2-digit", minute: "2-digit" });
  if (days < 7) return dateIn(at, { weekday: "short" });
  return dateIn(at, { month: "short", day: "numeric" });
}

export function renderConversationList(
  container: HTMLElement,
  conversations: readonly Conversation[],
  options: ListOptions,
): void {
  const shown = orderConversations(filterConversations(conversations, options.filter));
  const sections: HTMLElement[] = [renderProjectFilter(options.projects, options.filter, conversations)];

  if (shown.length === 0) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.dataset.empty = "true";
    /*
     * Distinguished on purpose: an empty filter and an empty app want different next actions.
     *
     * And an archived match is named. Searching for the exact title of something archived said
     * "Nothing matches.", which is false, and is the one sentence that makes somebody stop looking for
     * a conversation the archive menu had promised them was not lost.
     */
    const archivedMatches = options.filter.includeArchived
      ? 0
      : filterConversations(conversations, { ...options.filter, includeArchived: true }).length;
    const inArchive = archivedMatches > 0
      ? (archivedMatches === 1 ? (archivedMatches === 1 ? t("chat.matchesPressArchivedToShow", { count: count(archivedMatches, t("chat.archivedConversation")) }) : t("chat.matchesPressArchivedToShow2", { count: count(archivedMatches, t("chat.archivedConversation")) })) : (archivedMatches === 1 ? t("chat.matchPressArchivedToShow", { count: count(archivedMatches, t("chat.archivedConversation")) }) : t("chat.matchPressArchivedToShow2", { count: count(archivedMatches, t("chat.archivedConversation")) })))
      : "";
    empty.textContent = options.filter.projectId
      ? t("chat.nothingInThisTopicYet", { inArchive })
      : options.filter.query
        ? t("chat.nothingMatches", { inArchive })
        : t("chat.yourConversationsWillAppearHere", { inArchive });
    sections.push(empty);
    container.replaceChildren(...sections);
    return;
  }

  const list = document.createElement("ul");
  list.className = "conversation-list";
  list.setAttribute("aria-label", t("chat.conversations"));
  for (const conversation of shown) {
    const row = document.createElement("li");
    row.className = "conversation-row";
    row.dataset.conversationId = conversation.id;
    row.setAttribute("role", "button");
    row.tabIndex = 0;
    if (conversation.id === options.activeId) row.dataset.active = "true";
    if (conversation.waiting > 0) row.dataset.waiting = "true";
    if (conversation.archivedAt !== undefined) row.dataset.archived = "true";
    // Marked before it is opened. Two thirds of a list opened onto nothing, and every row looked
    // equally promising until it was clicked — a history list where most rows lead nowhere.
    if (options.readable && !options.readable.has(conversation.id)) {
      row.dataset.unreadable = "true";
      row.title = t("chat.thisConversationHappenedBeforeThe");
    }

    const mark = document.createElement("span");
    mark.className = "conversation-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = participantMark(conversation);

    const title = document.createElement("span");
    title.className = "conversation-title";
    title.textContent = conversation.title;

    const time = document.createElement("time");
    time.className = "conversation-time";
    time.dateTime = conversation.updatedAt;
    time.textContent = listTime(conversation.updatedAt);

    row.append(mark, title, time);

    // Said on the row, because archived conversations only appear when asked for and a list mixing
    // the two without saying which is which reads as the archive having done nothing.
    if (conversation.archivedAt !== undefined) {
      const archived = document.createElement("span");
      archived.className = "conversation-archived";
      archived.textContent = t("chat.archived2");
      row.append(archived);
    }

    if (conversation.waiting > 0) {
      const waiting = document.createElement("span");
      waiting.className = "conversation-waiting";
      waiting.dataset.waiting = String(conversation.waiting);
      // Worded, not numbered alone. A bare count next to an unread count is two numbers a reader has
      // to learn the difference between; "1 waiting" says which is which on sight.
      waiting.textContent = t("chat.waiting", { waiting: conversation.waiting });
      row.append(waiting);
    } else if (conversation.unread > 0) {
      const unread = document.createElement("span");
      unread.className = "conversation-unread";
      unread.dataset.unread = String(conversation.unread);
      unread.textContent = String(conversation.unread);
      row.append(unread);
    }

    if (conversation.projectIds.length > 0) {
      const tags = document.createElement("span");
      tags.className = "conversation-tags";
      tags.textContent = conversation.projectIds
        .map((id) => options.projects.find((p) => p.id === id)?.name)
        .filter(Boolean)
        .join(" · ");
      row.append(tags);
    }

    /*
     * A visible way into the row's menu.
     *
     * Right-click opens the same menu and is what most people try, but it is invisible to anyone who
     * does not already know it is there and unreachable without a mouse — and these rows already
     * claim `role="button"` and a tab stop, so somebody arrives on each one by keyboard and needs
     * somewhere to go from it. The button is a real tab stop for that reason rather than an
     * `aria-hidden` decoration.
     *
     * Named after the conversation, not "More": a list of fourteen identical "More options" buttons
     * is what a screen reader would otherwise read out.
     */
    const more = document.createElement("button");
    more.type = "button";
    more.className = "conversation-more";
    more.dataset["conversationMenu"] = conversation.id;
    more.setAttribute("aria-haspopup", "menu");
    more.setAttribute("aria-label", t("chat.actionsFor", { title: conversation.title }));
    more.textContent = "⋯";
    row.append(more);

    /*
     * What this conversation is carrying, folded away by default.
     *
     * A separate toggle rather than making the whole row a `<details>`/`<summary>` pair: the row is
     * already the click target that opens the conversation, and `<summary>` owning that same click
     * would mean one gesture doing two different things depending on exactly where on the row it landed.
     */
    const fileCount = conversation.attachmentPaths?.length ?? 0;
    const projects = options.attachedProjects?.get(conversation.id) ?? [];
    if (fileCount > 0 || projects.length > 0) {
      const isOpen = options.expanded?.has(conversation.id) ?? false;
      const expand = document.createElement("button");
      expand.type = "button";
      expand.className = "conversation-expand";
      expand.dataset["conversationExpand"] = conversation.id;
      expand.setAttribute("aria-expanded", String(isOpen));
      expand.setAttribute("aria-label", t("chat.whatThisConversationCarries", { title: conversation.title }));
      expand.textContent = isOpen ? "▾" : "▸";
      row.append(expand);
    }

    list.append(row);

    if (options.expanded?.has(conversation.id) && (fileCount > 0 || projects.length > 0)) {
      const detail = document.createElement("li");
      detail.className = "conversation-row-detail";
      detail.dataset["conversationId"] = conversation.id;
      const carried = document.createElement("ul");
      carried.className = "conversation-carried-list";

      // The live, carried-forward set — what actually reaches a follow-up question (see
      // `conversation-files.ts`'s cap), not a static count of everything ever attached.
      const context = document.createElement("li");
      context.className = "conversation-carried-context";
      context.textContent = [
        fileCount > 0 ? t("chat.filesInContext", { n: fileCount }) : null,
        projects.length > 0 ? t("chat.projectsInContext", { n: projects.length }) : null,
      ].filter((line): line is string => line !== null).join(" · ");
      carried.append(context);

      for (const path of conversation.attachmentPaths ?? []) {
        const item = document.createElement("li");
        const open = document.createElement("button");
        open.type = "button";
        open.className = "conversation-carried-file";
        open.dataset["openFile"] = path;
        open.textContent = path.split("/").pop() ?? path;
        item.append(open);
        carried.append(item);
      }

      for (const project of projects) {
        const item = document.createElement("li");
        const open = document.createElement("button");
        open.type = "button";
        open.className = "conversation-carried-project";
        open.dataset["openProject"] = project.id;
        open.textContent = project.name;
        item.append(open);
        carried.append(item);
      }

      detail.append(carried);
      list.append(detail);
    }
  }
  sections.push(list);
  container.replaceChildren(...sections);
}

/**
 * The project filter.
 *
 * "All" is always present and always first, because a filter you cannot leave is a trap — and a person
 * who has filtered to a project and forgotten needs one obvious way back to everything.
 */
function renderProjectFilter(
  projects: readonly Project[],
  filter: Filter,
  conversations: readonly Conversation[],
): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "project-filter";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", t("chat.filterByTopic"));

  const summary = unreadSummary(conversations, filter.includeArchived === true);
  const all = document.createElement("button");
  all.type = "button";
  all.dataset.project = "";
  all.setAttribute("aria-pressed", String(filter.projectId === undefined));
  /*
   * Unread as well as waiting, on the one control that is always there.
   *
   * Only waiting was counted here, so with the list filtered to a topic a reply to a conversation
   * outside it left no mark anywhere a reader could see: the badge was on a row the filter hid.
   */
  const marks = [
    ...(summary.conversationsUnread > 0 ? [`${summary.conversationsUnread} unread`] : []),
    ...(summary.conversationsWaiting > 0 ? [`${summary.conversationsWaiting} waiting`] : []),
  ];
  all.textContent = marks.length > 0 ? t("chat.all2", { join: marks.join(" · ") }) : t("chat.all");
  bar.append(all);

  for (const project of projects) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.project = project.id;
    button.setAttribute("aria-pressed", String(filter.projectId === project.id));
    // Counting the rows the list shows under it: archived ones too, when the archive is shown.
    const inTopic = conversations.filter(
      (c) => c.projectIds.includes(project.id) && (filter.includeArchived === true || c.archivedAt === undefined),
    ).length;
    button.textContent = `${project.name} ${inTopic}`;
    bar.append(button);
  }
  /*
   * The only way to make a topic, which until now did not exist anywhere.
   *
   * Last rather than first: "All" is the way back and belongs at the front, and a create button in
   * that position reads as another filter.
   */
  const make = document.createElement("button");
  make.type = "button";
  make.className = "project-new";
  make.dataset.newProject = "true";
  make.textContent = projects.length === 0 ? t("chat.groupIntoATopic2") : t("chat.topic");
  make.title = t("chat.groupConversationsUnderAName");
  bar.append(make);

  /*
   * The way back to what was archived.
   *
   * The archive menu says "Hidden from the list; nothing is lost", and `includeArchived` existed on the
   * filter with nothing that set it — so an archived conversation could not be found by browsing or by
   * searching its exact title, and "Unarchive", which is in the same menu, could never be reached.
   * Shown only when there is something archived, because a toggle over nothing is a control to learn
   * that does nothing.
   */
  const archived = conversations.filter((c) => c.archivedAt !== undefined).length;
  if (archived > 0 || filter.includeArchived) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "project-archived";
    toggle.dataset.showArchived = "true";
    toggle.setAttribute("aria-pressed", String(filter.includeArchived === true));
    toggle.textContent = t("chat.archived", { archived });
    toggle.title = filter.includeArchived ? t("chat.hideArchivedConversations") : t("chat.showArchivedConversations");
    bar.append(toggle);
  }

  /*
   * Deleting the topic being looked at.
   *
   * `deleteProject` has existed, and been tested, with no caller: a topic made by mistake stayed in
   * this bar for good. Offered only while filtered to one, so the control names exactly what it
   * removes, and it opens a confirmation that says what happens to the conversations in it.
   */
  const current = projects.find((project) => project.id === filter.projectId);
  if (current) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "project-delete";
    remove.dataset.deleteProject = current.id;
    remove.textContent = t("chat.deleteTopic");
    remove.setAttribute("aria-label", t("chat.deleteTheTopic", { name: current.name }));
    bar.append(remove);
  }
  return bar;
}

/**
 * The conversation being read, and what it is filed under.
 *
 * Two absences met here. The transcript had no title of any kind, so somebody with several
 * conversations could not tell which one they were reading — the list highlights a row, and the
 * reading pane said nothing. And R10 asks conversations to belong to projects many-to-many with
 * filtering over real ones, while `newProject` and `deleteProject` had no callers anywhere: the
 * filter bar could only ever offer "All", because nothing could make a project or put anything in
 * one.
 *
 * Filing belongs here rather than on the list rows. Filtering to a project hides every conversation
 * that is not already in it, so a control on the rows can only ever take things out — the one thing
 * nobody needs. The conversation you are reading is the one you want to file.
 */
export function renderConversationHeader(
  container: HTMLElement,
  conversation: Conversation | undefined,
  projects: readonly Project[],
): void {
  container.replaceChildren();
  container.hidden = conversation === undefined;
  if (!conversation) return;
  container.setAttribute("aria-label", t("chat.topicsFor", { title: conversation.title }));

  /*
   * No title here. The heading above the transcript already carries it.
   *
   * This bar was added on the belief that the reading pane never named what it was showing, which was
   * wrong -- there is an `h2` a few pixels above, and on a narrow screen the two sat one under the
   * other saying the same words. What was actually missing was somewhere to file the conversation,
   * which is what remains.
   */
  for (const id of conversation.projectIds) {
    const project = projects.find((p) => p.id === id);
    if (!project) continue;
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "conversation-header-chip";
    chip.dataset.unfile = project.id;
    chip.textContent = project.name;
    chip.title = t("chat.takeOutOf", { title: conversation.title, name: project.name });
    chip.setAttribute("aria-label", t("chat.removeFrom", { title: conversation.title, name: project.name }));
    container.append(chip);
  }

  // A select rather than a menu: membership is many-to-many, the options are short, and a native
  // control is the one thing that behaves the same for a keyboard, a screen reader and a mouse.
  const add = document.createElement("select");
  add.className = "conversation-header-file";
  add.dataset.file = conversation.id;
  add.setAttribute("aria-label", t("chat.fileUnderATopic", { title: conversation.title }));
  const prompt = document.createElement("option");
  prompt.value = "";
  prompt.textContent = projects.length === 0 ? t("chat.groupIntoATopic") : t("chat.fileUnder");
  add.append(prompt);
  for (const project of projects) {
    if (conversation.projectIds.includes(project.id)) continue;
    const option = document.createElement("option");
    option.value = project.id;
    option.textContent = project.name;
    add.append(option);
  }
  const fresh = document.createElement("option");
  fresh.value = "new";
  fresh.textContent = t("chat.newTopic");
  add.append(fresh);
  container.append(add);
}
