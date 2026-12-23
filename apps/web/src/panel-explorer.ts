import { mountItemRelationships, type RelationshipTransport } from "./item-relationships.js";
import { artifactPicture } from "./artifact-picture.js";
import { mountGantt, type GanttHandle } from "./gantt-view.js";
import type { ScheduledTask } from "./schedule.js";
import { citationInWords } from "./citation-view.js";
import { dataKind } from "./data-kinds.js";
import type { HeardVoices } from "./gateway.js";
import { RECORDER } from "./info-graph.js";
import { mountDataView, type DataViewHandle } from "./data-view.js";
import {
  UNSOURCED, actionsFor, collapse, describeSelection, exportItems, facetsBy, sourceSegments, whenInWords,
  filterItems, humanBytes, treeFor,
  artifactIdOf, attributionCounts, byDay, claimsToItems, linksTo, narrowBy, placeInTime,
  type FacetField,
  type ExplorerItem, type ExportFormat, type TreeNode,
} from "./knowledge-explorer.js";
import { t } from "./i18n.js";
import { createSash } from "./sash.js";
import { topicWords } from "./topic-words.js";

/**
 * One pane over everything a model can read here.
 *
 * A file explorer is the right shape for this and the wrong metaphor for most of what is in it. A
 * folder tree implies things you can rename, move and delete; three quarters of this store is
 * content-addressed and immutable, and one quarter is a chat history living in this browser. So the
 * tree is a *projection* over a flat index rather than the storage layout, and what a row offers is
 * computed per item by `actionsFor` instead of being a fixed toolbar. See `knowledge-explorer.ts`.
 *
 */

export class ExplorerViewError extends Error {}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const button = (text: string, onClick: () => void, className = ""): HTMLButtonElement => {
  const node = el("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
};

export type ExplorerView = "source" | "content" | "time" | "topics" | "links" | "timeline" | "people" | "conversations";

export interface ExplorerOptions {
  relationships?: RelationshipTransport;
  /** The current index. Called on every render so the pane follows the workbench without its own copy. */
  items: () => readonly ExplorerItem[];
  /** Where the bytes of an artifact live, so a picture can be shown. Null when there is no gateway. */
  artifactHref: (artifactRef: string) => string | null;
  /** Files dropped on the pane. Routed to the import path that already exists rather than a second one. */
  onDrop: (files: readonly File[]) => void;
  onOpenConversation: (id: string) => void;
  /** Open the existing immutable-claim correction workflow. */
  onCorrectClaim?: (item: ExplorerItem) => void;
  /**
   * Ask the daemon for things that *mean* the same, across the whole store.
   *
   * Separate from the local filter, and worth having for a reason beyond word-matching: the pane
   * holds one page of the store — 503 items of 14,695 — so filtering what is loaded cannot find
   * anything on the other pages, however plainly it matches. This asks the store itself.
   *
   * Absent when the gateway has no such route, in which case the pane says nothing about meaning
   * rather than pretending the local filter is one.
   */
  searchByMeaning?: (query: string, options: { limit?: number; modality?: string; from?: string; to?: string }) => Promise<{
    claims: readonly Record<string, unknown>[];
    matches: readonly { id: string; score: number }[];
    model: string | null;
    indexed: number;
    pending: number;
    searched: number;
    because: string;
    /** Dropped because they say nothing about when they apply, or fall outside the period asked for. */
    undated?: number;
  }>;
  /**
   * The store as nodes and edges, from the daemon's own graph route.
   *
   * Absent where the gateway has no such route, in which case the view says the graph cannot be read
   * here rather than rendering an empty one — an empty graph and an unreachable one look identical
   * and mean opposite things.
   */
  graphOf?: (options: { limit?: number; cursor?: string | null }) => Promise<{
    nodes: readonly { id: string; kind: string; label: string; modality: string; availability: string; reading: string; detail: string }[];
    edges: readonly { id: string; source: string; target: string; kind: string; basis: string; target_status: string }[];
    counts: { nodes: number; edges: number; files: number; parts: number; unread: number; issues: number };
    complete: boolean;
    /** Where the next page starts; null or absent on the last. */
    next_cursor?: string | null;
  }>;
  /**
   * How well a period is covered by what the store knows about a question.
   *
   * The one reading neither a ranked list nor a filter can give: a list says what there is, this says
   * *when* there is any — and the troughs are the useful part, because a stretch nobody measured is
   * a stretch where every answer is an extrapolation.
   */
  beliefOver?: (query: string, from: string, to: string) => Promise<{
    points: readonly { at: string; estimate: number; low: number; high: number; from: number }[];
    claims: number; undated: number; because: string;
  }>;
  /**
   * Where a picture on the daemon's machine can be fetched, by its path.
   *
   * Folder indexing keeps a picture's description and not its bytes, so every image claim has no
   * artifact and the pane said "The picture itself was never stored" beside a file sitting on disk that
   * the daemon serves. Empty when the gateway serves no pictures.
   */
  pictureHref?: (path: string) => string;
  /** Where a recording on the daemon's machine can be played from, by its path. Empty when it cannot. */
  mediaHref?: (path: string) => string;
  /** Opens a workbook the Library holds as an editable table, saved back to the file. */
  spreadsheet?: import("./spreadsheet-data.js").SpreadsheetAccess;
  /** A well log's curves, read by the platform rather than parsed here. */
  wellLogTracks?: (path: string) => Promise<import("./data-view.js").LogTracks>;
  resourcePreview?: (path: string, band?: number) => Promise<import("./resource-preview-data.js").ResourcePreview>;
  /**
   * Follow a claim's citation to the passage it names.
   *
   * Absent where the gateway cannot follow one, in which case the detail says where the claim came
   * from and stops there — which is what it did for every claim before this existed.
   */
  resolveCitation?: (citation: unknown) => Promise<{
    kind?: string; source?: string; content?: string; covers?: string; needs?: string; because?: string;
  }>;
  /** Summarise a selection with a model on this machine. */
  summarise?: (ids: readonly string[]) => Promise<{
    summary: string | null; model: string | null; used: string[]; missing: string[]; because: string;
  }>;
  /**
   * What the store is about, grouped from the vectors the meaning search built.
   *
   * Absent where there is no such route. The view then says the store cannot be grouped here rather
   * than showing an empty topic list, which would read as a store with no subjects in it.
   */
  topicsOf?: (options: { k?: number; members?: number }) => Promise<{
    topics: readonly { id: string; exemplarId: string; size: number; spread: number }[];
    exemplars: Record<string, readonly Record<string, unknown>[]>;
    clustered: number; available: number; because: string;
  }>;
  /**
   * Checking an enrolled voice by ear.
   *
   * A voiceprint is a vector and a vector cannot be reviewed. Until somebody has listened, "this is
   * Ana" rests on a cosine — and the way you find out it is the wrong person is that it
   * mis-attributes something, by which point the system has been learning from a mistake.
   */
  voice?: {
    samples: (personId: string) => Promise<{
      verified?: boolean; enrolledFrom?: number;
      samples: { index: number; audioPath: string; startMs: number; endMs: number }[];
      because: string;
    }>;
    clipUrl: (audioPath: string, startMs: number, endMs: number) => string | null;
    verify: (personId: string, isThem: boolean) => Promise<{ verified: boolean; because: string }>;
    /** The voices told apart in a recording, so each can be listened to and named. Left out, a recording shows none. */
    heard?: (path: string) => Promise<HeardVoices | null>;
    /** Say whose a voice in a recording is. */
    name?: (personId: string, path: string, label: string) => Promise<{ renaming: number }>;
    /** Hear a recording again so its voices are told apart; resolves once it has been. */
    hearAgain?: (path: string) => Promise<void>;
    /** Add somebody the workspace has not met, by name, for a voice that is theirs; resolves to their id. */
    addPerson?: (name: string) => Promise<string>;
  };
  announce: (message: string, isError?: boolean) => void;
  /**
   * How many claims the store holds, when the daemon says.
   *
   * The index is built from the newest page of them — five hundred — and every count in the pane is a
   * count of that page. Without the total beside it, "claim 500" read as the size of a store holding
   * 14,758, and nothing on the page said otherwise.
   */
  claimsHeld?: () => number | null;
}

export interface ExplorerHandle {
  refresh(): void;
  /**
   * Show one file: the file view, its folders open, and the file selected with its contents beside it.
   * False when nothing held here was read from that path.
   */
  reveal(path: string): boolean;
  destroy(): void;
}

/** Under this much speech a voice is listed behind "brief voices": in a real meeting such clusters were fragments of others. */
const BRIEF_VOICE_MS = 10_000;

/** The picker's value for somebody not yet in People; a person's id is a slug, so it cannot be one. */
const SOMEONE_NEW = "+someone-new";

/**
 * Whether what was typed is worth asking the store about by meaning.
 *
 * Not two letters, which match half the store by meaning as well as by spelling. And not one code or file
 * name -- "standup-k91", "K-12", "k77-note.md": the words find every place it is written, and by meaning it
 * was close to whatever short note held a code, "pump P-9 serviced" offered for "standup-k91" (2026-10-01).
 */
export function askedByMeaning(asked: string): boolean {
  if (asked.length < 3) return false;
  return !(/^\S*\d\S*$/.test(asked) || /^\S+\.[a-z0-9]{1,5}$/i.test(asked));
}

const FACETS: ReadonlyArray<{ field: FacetField; label: string }> = [
  // Type first: it is the one people reach for on an index holding claims, people, tasks and models.
  { field: "kind", label: t("explorer.type") },
  { field: "modality", label: t("explorer.modality") },
  { field: "basis", label: t("explorer.basis") },
];

/**
 * What a basis means, as its chip's tooltip. The filter offered "claimed 12" and nothing said those
 * twelve were sentences kept from earlier replies without being checked, which are what somebody
 * cleaning the store up is looking for; "claimed" is the store's word, not a reader's.
 */
function basisMeans(value: string): string | null {
  switch (value) {
    case "claimed": return t("explorer.basisClaimed");
    case "decoded": return t("explorer.basisDecoded");
    case "described": return t("explorer.basisDescribed");
    case "recognized": return t("explorer.basisRecognized");
    case "checked": return t("explorer.basisChecked");
    case "not recorded": return t("explorer.basisNotRecorded");
    default: return null;
  }
}

export function mountKnowledgeExplorer(root: HTMLElement, options: ExplorerOptions): ExplorerHandle {
  let view: ExplorerView = "source";
  let query = "";
  /**
   * What is being filtered on. Empty means no restriction on that dimension.
   *
   * All three are sets. "Show me people and tasks", "show me images and video", "show me what was
   * decoded or observed and not what a model asserted" are all ordinary requests, and a
   * single-select row answers none of them.
   */
  const chosen: Record<FacetField, Set<string>> = {
    kind: new Set<string>(),
    modality: new Set<string>(),
    basis: new Set<string>(),
  };
  let selected = new Set<string>();
  let focused: string | null = null;
  /*
   * A followed citation, held by item rather than in the DOM.
   *
   * The first version rendered the passage into the element the click came from, and the passage
   * never appeared: `renderDetail` runs on every render, and one arrived between the request and its
   * reply — so the result was written into a node already detached from the document. The request
   * succeeded, the daemon answered, and the screen showed nothing, which is the worst of the three.
   * Keeping the reply in state means a re-render redraws it instead of discarding it.
   */
  let followed: { id: string; state: "following" | "done"; reply?: Record<string, unknown> } | null = null;
  /** Which follow is current. A reply for an earlier one is discarded rather than written over it. */
  let followTurn = 0;
  const open = new Set<string>();

  /** The last answer from the store, and the question it answered, so a stale one is never shown. */
  let meaning: { query: string; items: ExplorerItem[]; because: string; model: string | null } | null = null;
  let meaningPending = false;
  let meaningTimer: ReturnType<typeof setTimeout> | null = null;
  /*
   * Set once at teardown and checked by everything that resolves late.
   *
   * The pane's own comment explains why a detached `dataView` matters — "a video left playing in a
   * detached pane keeps decoding and making sound" — but nothing stopped the reply of an in-flight
   * request from calling `render()` afterwards, which rebuilds the whole tree and mounts a fresh data
   * view and a fresh ResizeObserver into DOM that was already discarded.
   */
  let torn = false;
  let meaningTurn = 0;
  let topics: Awaited<ReturnType<NonNullable<ExplorerOptions["topicsOf"]>>> | null = null;
  let topicsPending = false;
  /*
   * Set once and not cleared, which is deliberate: there is no retry affordance, and clearing it on
   * render would re-request on every frame against a route that is already failing. The cost is that
   * a transient failure lasts until the pane is remounted, which is the lesser of the two.
   */
  let topicsFailed = false;
  /**
   * The period the reader is asking about, which is not the same as when the store learned things.
   *
   * Empty means no period asked for, and that is different from asking for all time: with no
   * period the undated content is still in the answer, and with one it is not, because a claim
   * that never said when it applies cannot honestly answer a question about 1994.
   */
  let periodFrom = "";
  let periodTo = "";
  let curve: Awaited<ReturnType<NonNullable<ExplorerOptions["beliefOver"]>>> | null = null;
  let curveTurn = 0;
  let curveObserver: ResizeObserver | null = null;
  /** The viewer for whatever is selected. Held so the previous one is let go before the next opens. */
  let dataView: DataViewHandle | null = null;
  let links: Awaited<ReturnType<NonNullable<ExplorerOptions["graphOf"]>>> | null = null;
  let linksPending = false;
  let linksFailed = false;
  /** Pages of links read so far, and whether the next is on its way. By link read one and stopped. */
  let linksPages = 0;
  let linksMore = false;
  let summary: { text: string; because: string } | null = null;
  /** The voice samples for whoever is focused, and who they belong to, so a stale set is never shown. */
  let voice: { personId: string; loaded: Awaited<ReturnType<NonNullable<ExplorerOptions["voice"]>["samples"]>> } | null = null;
  let voiceAsking = false;
  /** The voices of the recording focused, by its path, so a stale set is never shown; and the path being asked about. */
  let heard: { path: string; loaded: HeardVoices | null | undefined } | null = null;
  let heardAsking: string | null = null;
  /** Recordings being heard again to tell their voices apart, and the ones that were and still told none. */
  const hearingAgain = new Set<string>();
  const heardAgain = new Set<string>();
  /** The chart, kept so redrawing does not rebuild the SVG machinery on every render. */
  let gantt: GanttHandle | null = null;
  let ganttHost: HTMLElement | null = null;

  root.classList.add("kx");

  const tabs = el("div", "kx-views");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", t("explorer.howToLookAtThis"));

  const search = el("input", "kx-search");
  search.type = "search";
  search.placeholder = t("explorer.searchStatementsPathsAndTitles");
  search.setAttribute("aria-label", t("explorer.searchEverythingInThisWorkspace"));
  search.addEventListener("input", () => {
    query = search.value;
    render();
    askTheStore();
  });

  /**
   * Ask the store what this question means, once the typing stops.
   *
   * Debounced because each call embeds the question and may embed a slice of the store, and one
   * request per keystroke would queue a dozen of those behind the one that matters. Every answer
   * carries the turn it was asked on, so a slow reply to an abandoned question cannot overwrite a
   * fast reply to the current one — which is how a search box comes to show results for a word the
   * reader has already deleted.
   */
  function askTheStore(): void {
    if (!options.searchByMeaning) return;
    if (meaningTimer !== null) clearTimeout(meaningTimer);
    const asked = query.trim();
    if (!askedByMeaning(asked)) {
      // Two letters match half the store by meaning as well as by spelling; the answer would be noise.
      meaning = null;
      meaningPending = false;
      return;
    }
    meaningTimer = setTimeout(() => {
      if (torn) return;
      // Captured with the request, so the reply is stamped with what it actually asked.
      const sentKey = meaningKey(asked);
      const turn = ++meaningTurn;
      meaningPending = true;
      askForCurve(asked);
      renderMeaning();
      void options.searchByMeaning!(asked, {
        limit: 20,
        /*
         * The store's route narrows by one modality, and the pane now allows several.
         *
         * Sent only when exactly one is chosen: passing the first of three would silently answer a
         * different question from the one the chips show. With several selected the store returns
         * everything and the pane's own filter does the narrowing, which is the same answer by a
         * slower road.
         */
        ...(chosen.modality.size === 1 ? { modality: [...chosen.modality][0]! } : {}),
        ...(periodFrom === "" ? {} : { from: periodFrom }),
        ...(periodTo === "" ? {} : { to: periodTo }),
      })
        .then((found) => {
          if (turn !== meaningTurn) return;
          meaning = {
            /*
             * The key this request was sent under, not the one the boxes hold now.
             *
             * `meaningKey` reads the live period inputs, so a reply computed for 1990-2000 could be
             * stamped 1990-2010 if the reader widened the period in the 350 ms before the next
             * request went out — and it then matched the current key and was rendered as the answer
             * to a question it had not been asked.
             */
            query: sentKey,
            items: claimsToItems(found.claims as Record<string, unknown>[]),
            because: found.undated !== undefined && found.undated > 0
              // Said, because a period filter that silently shrinks the answer looks like a store
              // with nothing from that year rather than a question that excluded most of it.
              ? `${found.because} ${found.undated} more matched the words but were left out: they fall ` +
                "outside that period, or never said when they apply."
              : found.because,
            model: found.model,
          };
          meaningPending = false;
          // The whole pane, not just this section: the list below explains its own emptiness in terms
          // of what this found, and rendering only here would leave it saying "nothing matches" over
          // twenty results.
          render();
        })
        .catch(() => {
          if (turn !== meaningTurn) return;
          /*
           * A gateway with no such route is the ordinary case for the fixture host, not a failure to
           * report. The pane simply says nothing about meaning and the word filter stands — which is
           * the honest fallback, and quieter than an error on every keystroke.
           */
          meaning = null;
          meaningPending = false;
          render();
        });
    }, 350);
  }

  const period = el("div", "kx-period");
  {
    const year = (label: string, onChange: (value: string) => void): HTMLInputElement => {
      const wrap = el("label", "kx-period-field");
      wrap.append(el("span", "muted", label));
      const input = el("input");
      input.type = "text";
      input.inputMode = "numeric";
      input.placeholder = t("explorer.yyyy");
      input.size = 6;
      input.setAttribute("aria-label", t("explorer.year", { label }));
      input.addEventListener("input", () => {
        // Only a whole year or nothing. A half-typed "19" would ask the store about the year 19.
        const value = input.value.trim();
        onChange(/^\d{4}$/.test(value) ? value : "");
        askTheStore();
      });
      wrap.append(input);
      period.append(wrap);
      return input;
    };
    period.append(el("span", "kx-facet-label muted", t("explorer.about")));
    year(t("explorer.from"), (v) => { periodFrom = v; });
    year(t("explorer.to2"), (v) => { periodTo = v; });
    period.append(el("span", "kx-period-note muted",
      t("explorer.whenTheContentIsAbout") +
      t("explorer.leavesOutAnythingThatNever")));
  }

  const curveBox = el("figure", "kx-curve");
  curveBox.hidden = true;

  const facets = el("div", "kx-facets");
  const body = el("div", "kx-body");
  const listBox = el("div", "kx-list");
  listBox.setAttribute("aria-label", t("explorer.items"));
  const detail = el("aside", "kx-detail");
  detail.setAttribute("aria-label", t("explorer.selectedItem"));
  body.append(listBox, detail);
  // The list and the item open beside it share the width the way every pair of panes here does.
  const detailSash = createSash({
    pane: detail, edge: "left", min: 260, initial: 420, label: t("explorer.resizeDetail"),
    max: () => (body.clientWidth > 0 ? Math.max(260, body.clientWidth - 320) : Number.POSITIVE_INFINITY), storageKey: "imbra.app:explorer-detail-width",
    apply: (size) => { body.style.setProperty?.("--kx-detail-width", `${size}px`); },
  });

  const selectionBar = el("div", "kx-selection");
  selectionBar.setAttribute("role", "status");

  const meaningBox = el("div", "kx-meaning");
  meaningBox.hidden = true;

  /*
   * The period and the facet rows, folded under one line.
   *
   * Four rows of chips and two year fields stood between the search box and the first file, so the
   * file view opened on its controls rather than on the files. Folded, with the count of what is
   * narrowing it on the line, and opened by itself whenever anything is — a filter that is on and out
   * of sight is how a list comes to look like it is missing things.
   */
  const filters = el("details", "kx-filters");
  const filtersSummary = el("summary", "kx-filters-summary", t("explorer.filters"));
  filters.append(filtersSummary, period, facets);

  root.append(tabs, search, filters, curveBox, meaningBox, body, selectionBar);

  /* ------------------------------------------------------------------------------ drag and drop */

  /*
   * The pane accepts a drop and hands it to the importer that already exists.
   *
   * Deliberately not a second import path. The existing one carries the part that is easy to get
   * wrong and was got wrong once already: it keeps the bytes the browser handed over rather than
   * re-reading by path, because a packaged app is never granted the path a drop came from.
   */
  let depth = 0;
  const onDragEnter = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    depth += 1;
    root.dataset["dropping"] = "true";
  };
  const onDragOver = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  };
  const onDragLeave = (): void => {
    // Counted rather than cleared on the first leave: dragging across a child fires leave on the
    // parent, and clearing there makes the highlight flicker off while the pointer is still inside.
    depth = Math.max(0, depth - 1);
    if (depth === 0) delete root.dataset["dropping"];
  };
  const onDrop = (event: DragEvent): void => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    depth = 0;
    delete root.dataset["dropping"];
    const files = [...event.dataTransfer.files];
    if (files.length === 0) {
      // A folder dragged from some sources arrives with no File entries at all. Saying so beats a
      // pane that flashes and does nothing.
      options.announce("Nothing readable came with that drop. Use “Choose a folder…” below instead.", true);
      return;
    }
    options.onDrop(files);
  };
  root.addEventListener("dragenter", onDragEnter);
  root.addEventListener("dragover", onDragOver);
  root.addEventListener("dragleave", onDragLeave);
  root.addEventListener("drop", onDrop);

  /* ----------------------------------------------------------------------------------- rendering */

  /** The facets, applied. The rule lives in `knowledge-explorer.ts` so it can be checked. */
  const narrow = (items: readonly ExplorerItem[], except?: FacetField): ExplorerItem[] =>
    narrowBy(items, chosen, except);

  function visible(): ExplorerItem[] {
    let items = narrow(filterItems(options.items(), query));
    if (view === "conversations") items = items.filter((i) => i.kind === "conversation");
    /*
     * A filter, not a page.
     *
     * The plan is explicit that the person view is the index restricted to people, with the detail
     * pane doing the work -- not a separate screen with its own layout. Keeping it a filter means
     * the search box, the facets and the selection all keep working on it, which a bespoke page
     * would each have to reimplement and would each drift from.
     */
    if (view === "people") items = items.filter((i) => i.kind === "person");
    /*
     * By source is what was given to the app, by where it came from. The built-in agents are not, and
     * were listed there under "Not from a file" among the run's artifacts; they are the Team's. Nor are
     * the models the runtime lists, which followed them there; they are Resources'.
     */
    // Nor are the people somebody added, who have By person (2026-09-30).
    if (view === "source") items = items.filter((i) => i.kind !== "agent" && i.kind !== "model" && i.kind !== "person");
    return items;
  }

  function renderTabs(): void {
    tabs.replaceChildren();
    /*
     * The task chart only where there are tasks. Found on 2026-09-29: it sat between "Over time" and
     * "By topic" as "Timeline" in every workspace, and tasks come only from projects, which this release
     * withholds — so it always opened on "Nothing is scheduled yet", and beside "Over time" nobody could
     * tell which of the two was the chronology. It is "Schedule" now, and kept while it is the view open.
     */
    const scheduled = view === "timeline" || options.items().some((item) => item.kind === "task");
    const names: [ExplorerView, string, string][] = [
      ["source", t("explorer.bySource"), t("explorer.whereEachThingCameFrom")],
      ["content", t("explorer.byContent"), t("explorer.groupedByModalityWithThe")],
      ["time", t("explorer.overTime"), t("explorer.everythingInOrderNewestFirst")],
      ["timeline", t("explorer.timeline"), t("explorer.tasksAsBarsWithWhat")],
      ["topics", t("explorer.byTopic"), t("explorer.subjectsFoundByClusteringWhat")],
      ["links", t("explorer.byLink"), "What each claim was read from, and what it rests on — including evidence this store does not hold."],
      ["people", t("explorer.byPerson"), "Everyone this workspace has met. Pick one to see everything linked to them."],
      ["conversations", t("explorer.conversations"), t("explorer.chatsInThisBrowserAnd")],
    ];
    for (const [id, label, hint] of names) {
      if (id === "timeline" && !scheduled) continue;
      const tab = button(label, () => { view = id; focused = null; render(); }, "kx-view");
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(view === id));
      tab.title = hint;
      if (view === id) tab.dataset["active"] = "true";
      tabs.append(tab);
    }
  }

  /**
   * What a cached meaning result is keyed by.
   *
   * The question *and* the period, because the same words over a different year is a different
   * answer. Built in one place: it was inlined where the cache was written and compared by hand
   * where the cache was read, and the two drifted the moment a period was added — the reader saw
   * twenty results and a facet row that counted none of them.
   */
  function meaningKey(asked: string = query.trim()): string {
    return `${asked}|${periodFrom}|${periodTo}`;
  }

  function renderFacets(): void {
    facets.replaceChildren();
    const narrowing = Object.values(chosen).reduce((sum, set) => sum + set.size, 0) + (periodFrom ? 1 : 0) + (periodTo ? 1 : 0);
    filtersSummary.textContent = narrowing > 0 ? t("explorer.filtersOn", { count: narrowing }) : t("explorer.filters");
    if (narrowing > 0) filters.open = true;
    const local = filterItems(options.items(), query);
    /*
     * Facets over everything on screen, which is two sources.
     *
     * The pane shows the loaded page filtered by spelling *and* whatever the store found by
     * meaning. Counting only the first made the chips read "all 0" the moment a query matched
     * nothing locally — with twenty results sitting above them and no way to narrow those by type,
     * which is the one moment the filter would have been most useful.
     */
    const fromMeaning = meaning !== null && meaning.query === meaningKey() ? meaning.items : [];
    const seen = new Set(local.map((i) => i.id));
    const onScreen = [...local, ...fromMeaning.filter((i) => !seen.has(i.id))];

    for (const { field, label } of FACETS) {
      // Counted without this dimension's own selection; see `narrow`.
      const against = narrow(onScreen, field);
      const values = facetsBy(against, field);
      const wanted = chosen[field];
      /*
       * Rows stay put.
       *
       * Hiding a dimension that has narrowed to a single value is tidier and worse: selecting a
       * modality made the Type row above it disappear, and everything jumped up under the pointer
       * that had just clicked. A redundant row costs a line; a row that vanishes costs the reader
       * their place. Only a dimension with nothing in it at all is dropped.
       */
      if (values.length === 0) continue;

      const row = el("div", "kx-facet-row");
      row.append(el("span", "kx-facet-label muted", label));
      const all = button(t("explorer.all", { length: against.length }), () => { wanted.clear(); render(); }, "kx-chip");
      if (wanted.size === 0) all.dataset["active"] = "true";
      all.setAttribute("aria-pressed", String(wanted.size === 0));
      row.append(all);

      for (const facet of values) {
        const on = wanted.has(facet.value);
        const chip = button(`${facet.value} ${facet.count}`, () => {
          if (on) wanted.delete(facet.value); else wanted.add(facet.value);
          render();
        }, "kx-chip");
        if (on) chip.dataset["active"] = "true";
        chip.setAttribute("aria-pressed", String(on));
        if (field === "basis") {
          const means = basisMeans(facet.value);
          if (means) chip.title = means;
        }
        // The ones a reader should look hardest at: nothing outside a model produced them.
        if (facet.value === "model_assertion" || (field === "basis" && facet.value === "claimed")) chip.dataset["warn"] = "true";
        row.append(chip);
      }
      facets.append(row);
    }

    /*
     * What is currently being filtered on, and one way out.
     *
     * Three rows of chips with a few lit up is easy to stop seeing, and a reader who has forgotten
     * a filter is set reads an empty pane as an empty store. The summary states it in words and
     * clears everything in one press.
     */
    const active = FACETS
      .filter(({ field }) => chosen[field].size > 0)
      .map(({ field, label }) => `${label.toLowerCase()} ${[...chosen[field]].join(" or ")}`);
    if (active.length > 0) {
      const bar = el("div", "kx-facet-active");
      bar.append(el("span", "", t("explorer.showingOnly", { join: active.join("; ") })));
      bar.append(button(t("explorer.clearFilters"), () => {
        for (const { field } of FACETS) chosen[field].clear();
        render();
      }, "kx-chip"));
      facets.append(bar);
    }
  }

  /** One row, shared by every view, so a thing looks the same wherever it is met. */
  function row(item: ExplorerItem): HTMLElement {
    const line = el("div", "kx-row");
    line.dataset["id"] = item.id;
    if (item.id === focused) line.dataset["focused"] = "true";

    const tick = el("input", "kx-tick");
    tick.type = "checkbox";
    tick.checked = selected.has(item.id);
    tick.setAttribute("aria-label", t("explorer.select", { label: item.label }));
    tick.addEventListener("change", () => {
      if (tick.checked) selected.add(item.id); else selected.delete(item.id);
      renderSelection();
    });

    const openRow = button("", () => { focused = item.id; render(); }, "kx-open");
    openRow.append(
      el("span", "kx-kind", item.kind),
      el("span", "kx-label", item.label),
      /*
       * Only the facts this kind can have.
       *
       * "modality not recorded · basis not recorded" under every person and every task is not a
       * gap being reported, it is two words that do not apply: a person was not read off anything
       * and has no modality. Printing an absence where there is no possible value trains a reader
       * to ignore the line that says a *real* absence, which is the one thing this row exists for.
       *
       * Claims and artifacts genuinely can lack both, and for those the absence is still stated.
       */
      el("span", "kx-meta muted", ((): string => {
        const derived = item.kind === "claim" || item.kind === "artifact" || item.kind === "meeting" || item.kind === "message";
        const parts = derived
          ? [item.modality ?? "modality not recorded", item.basis ?? "basis not recorded"]
          : [item.kind, item.modality, item.basis].filter((v): v is string => v !== null);
        // Deduplicated, because a person item carries `modality: "person"` and printing the kind
        // beside it read "person · person" -- a line that says one thing twice and nothing once.
        return [...new Set(parts)].join(" · ");
      })()),
    );
    line.append(tick, openRow);
    return line;
  }

  /** Where an item's bytes can be fetched, or null when it has none this client can reach. */
  function hrefFor(item: ExplorerItem): string | null {
    const id = artifactIdOf(item.artifactRef);
    return id === null ? null : options.artifactHref(id);
  }

  /**
   * What the store found by meaning, above what the words matched here.
   *
   * Its own section rather than merged into the list, because the two answer different questions and
   * a reader should be able to tell which is which: these came from the whole store and are ranked by
   * how close they are; the rows below are the loaded page filtered by spelling.
   */
  /**
   * Why this list is empty, which is not always "nothing matches".
   *
   * The pane holds one page of the store and filters it by spelling, while the section above
   * searches the whole store by meaning. When the second finds things and the first does not, "Nothing
   * matches. Clear the search" is both wrong and the wrong advice — twenty results are sitting above
   * it, and clearing the search would throw them away.
   */
  function emptyBecause(): string {
    const found = meaning !== null && meaning.query === meaningKey() ? meaning.items.length : 0;
    if (found > 0) {
      return t("explorer.noWordingOnThisPage", { trim: query.trim() }) +
        t("explorer.theAboveWereFoundBy", { found });
    }
    /*
     * Nothing asked for and nothing here is a new store, not a filter that matched nothing. Found on
     * 2026-09-29: the drop hint sat under every view of a full store, while an empty one said "Clear the
     * search or the filters above" with neither set. The hint is said here, where it is the next step.
     */
    if (!narrowed()) return t("explorer.dropFilesOrAFolder");
    return t("explorer.nothingMatchesClearTheSearch");
  }

  /** Whether the reader has narrowed the pane: a search, a facet or a period. */
  function narrowed(): boolean {
    return query.trim() !== "" || Object.values(chosen).some((set) => set.size > 0) || periodFrom !== "" || periodTo !== "";
  }

  /**
   * Ask how well the period is covered, and draw it.
   *
   * Only when a period was actually named. Over an unbounded window the curve would be a picture of
   * when the store happened to be written, which is a different question and a less useful one.
   */
  function askForCurve(question: string): void {
    if (!options.beliefOver || periodFrom === "" || periodTo === "" || periodFrom >= periodTo) {
      curve = null;
      renderCurve();
      return;
    }
    const turn = ++curveTurn;
    void options.beliefOver(question, periodFrom, periodTo)
      .then((found) => { if (turn === curveTurn) { curve = found; renderCurve(); } })
      // Quiet: a daemon without the route is the ordinary case for the fixture host, and the list
      // below is unaffected.
      .catch(() => { if (turn === curveTurn) { curve = null; renderCurve(); } });
  }

  /**
   * The curve, drawn as a band rather than a line.
   *
   * The band is the honest part. These are a stated model, not calibrated probabilities, and a crisp
   * line would claim a precision the model does not have — so the interval is painted and the
   * estimate drawn inside it.
   */
  function renderCurve(): void {
    curveBox.replaceChildren();
    if (curve === null || curve.points.length < 2) {
      curveBox.hidden = true;
      return;
    }
    curveBox.hidden = false;
    const canvas = el("canvas", "kx-curve-canvas");
    const height = 96;
    canvas.style.height = `${height}px`;
    curveBox.append(canvas);

    /*
     * Sized from the canvas's own laid-out width, after it is in the document.
     *
     * Measuring the panel beforehand drew a curve across the left half of the box: the pane had not
     * been laid out yet, so `clientWidth` was the width it would have had somewhere else. The element
     * knows how wide it is once it is in the tree, and nothing else does.
     */
    const draw = (): void => {
      const width = Math.max(240, canvas.clientWidth);
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const ctx = canvas.getContext("2d");
      if (ctx === null || curve === null) return;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const points = curve.points;
      const x = (i: number): number => (i / (points.length - 1)) * (width - 2) + 1;
      const y = (v: number): number => height - 12 - v * (height - 20);

      const band = getComputedStyle(root).getPropertyValue("--accent-soft").trim() || "#e7f3ee";
      const line = getComputedStyle(root).getPropertyValue("--accent").trim() || "#0d7a5a";
      ctx.fillStyle = band;
      ctx.beginPath();
      points.forEach((p, i) => (i === 0 ? ctx.moveTo(x(i), y(p.high)) : ctx.lineTo(x(i), y(p.high))));
      for (let i = points.length - 1; i >= 0; i -= 1) ctx.lineTo(x(i), y(points[i]!.low));
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = line;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      points.forEach((p, i) => (i === 0 ? ctx.moveTo(x(i), y(p.estimate)) : ctx.lineTo(x(i), y(p.estimate))));
      ctx.stroke();
    };

    draw();
    if (typeof ResizeObserver !== "undefined") {
      // A canvas sized once is wrong the moment the pane moves, and this one sits in a resizable split.
      curveObserver?.disconnect();
      curveObserver = new ResizeObserver(() => draw());
      curveObserver.observe(canvas);
    }
    const ends = el("div", "kx-curve-ends muted");
    ends.append(el("span", "", periodFrom), el("span", "", periodTo));
    curveBox.append(ends);
    curveBox.append(el("figcaption", "kx-meaning-note muted", curve.because));
  }

  function renderMeaning(): void {
    meaningBox.replaceChildren();
    if (!options.searchByMeaning || !askedByMeaning(query.trim())) {
      meaningBox.hidden = true;
      return;
    }
    meaningBox.hidden = false;
    if (meaningPending) {
      meaningBox.append(el("p", "kx-meaning-note muted", t("explorer.askingTheStoreWhatThis")));
      return;
    }
    if (meaning === null || meaning.query !== meaningKey()) {
      meaningBox.hidden = true;
      return;
    }
    /*
     * The store's meaning search returns claims, and only claims.
     *
     * So a type filter that excludes claims makes this section contradict the list below it —
     * twenty claims above a pane showing only people. Said rather than silently filtered to
     * nothing, because "no claims match" and "you asked not to see claims" are different answers.
     */
    if (chosen.kind.size > 0 && !chosen.kind.has("claim")) {
      meaningBox.append(el("h4", "kx-group", t("explorer.closestInMeaning")));
      meaningBox.append(el("p", "kx-meaning-note muted",
        t("explorer.searchingByMeaningCoversThe") +
        t("explorer.clearItOrAddClaim", { join: [...chosen.kind].join(", ") })));
      return;
    }

    const head = el("h4", "kx-group");
    head.append(document.createTextNode(t("explorer.closestInMeaning")), el("span", "kx-count muted", String(meaning.items.length)));
    meaningBox.append(head);
    if (meaning.items.length === 0) {
      // Said, not left blank. An empty section with no sentence reads as a broken search.
      meaningBox.append(el("p", "kx-meaning-note muted",
        meaning.model === null ? meaning.because : t("explorer.nothingInTheStoreIs", { because: meaning.because })));
      return;
    }
    for (const item of meaning.items) meaningBox.append(row(item));
    // The caveats travel with the results: a half-built index, and pictures read through captions.
    meaningBox.append(el("p", "kx-meaning-note muted", meaning.because));
  }

  function renderSource(): void {
    const items = visible();
    const tree = collapse(treeFor(items));
    listBox.replaceChildren();
    if (items.length === 0) {
      listBox.append(el("p", "muted", emptyBecause()));
      return;
    }
    const draw = (node: TreeNode, depthLevel: number): void => {
      for (const child of node.children) {
        const isOpen = open.has(child.path) || depthLevel === 0;
        // A folder deep in the disk is named by its last two segments, the part a person chose; the whole
        // path was a row of "private/tmp/…/scratchpad/bg/big" above every file in it. All of it is the title.
        const segments = child.name.split("/");
        const shown = segments.length > 2 ? `…/${segments.slice(-2).join("/")}` : child.name;
        const head = button(
          `${child.children.length > 0 ? (isOpen ? "▾ " : "▸ ") : ""}${shown || "/"}`,
          () => { if (isOpen) open.delete(child.path); else open.add(child.path); render(); },
          "kx-folder",
        );
        if (shown !== child.name) head.title = child.name;
        head.style.paddingLeft = `${depthLevel * 0.9 + 0.25}rem`;
        // The count is on the folder so a collapsed branch still says how much is inside it.
        head.append(el("span", "kx-count muted", String(child.total)));
        if (child.name === UNSOURCED) head.dataset["unsourced"] = "true";
        listBox.append(head);
        if (!isOpen) continue;
        for (const item of child.items) {
          const line = row(item);
          line.style.paddingLeft = `${(depthLevel + 1) * 0.9 + 0.25}rem`;
          listBox.append(line);
        }
        draw(child, depthLevel + 1);
      }
    };
    draw(tree, 0);
  }

  function renderContent(): void {
    const items = visible();
    listBox.replaceChildren();
    if (items.length === 0) {
      listBox.append(el("p", "muted", emptyBecause()));
      return;
    }
    const groups = new Map<string, ExplorerItem[]>();
    for (const item of items) {
      const key = item.modality ?? "not recorded";
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    for (const [modality, group] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
      const head = el("h4", "kx-group");
      head.append(document.createTextNode(modality), el("span", "kx-count muted", String(group.length)));
      listBox.append(head);

      const looksVisual = (i: ExplorerItem): boolean =>
        i.modality === "image" || (i.mediaType ?? "").startsWith("image/");
      const visual = group.filter(looksVisual);
      const pictures = visual
        .map((item) => ({ item, href: hrefFor(item) }))
        .filter((entry): entry is { item: ExplorerItem; href: string } => entry.href !== null);
      if (pictures.length > 0) {
        const strip = el("div", "kx-pictures");
        for (const { item, href } of pictures.slice(0, 12)) strip.append(artifactPicture(href, item.label));
        listBox.append(strip);
      } else if (visual.length > 0) {
        /*
         * Say why there are no pictures, rather than showing a heading over nothing.
         *
         * In the live store every image-modality claim has a null `artifact_ref`: something described
         * a picture and the bytes were never kept. A reader who sees "image 6" and an empty strip
         * concludes the viewer is broken; the truth is that there is nothing to view, and that is a
         * fact about the store worth knowing.
         */
        listBox.append(el("p", "kx-none muted",
          `${visual.length} ${visual.length === 1 ? t("explorer.itemDescribesAPicture") : t("explorer.itemsDescribePictures")}, ` +
          t("explorer.butNoneHasStoredBytes")));
      }
      for (const item of group.slice(0, 200)) listBox.append(row(item));
      if (group.length > 200) {
        listBox.append(el("p", "muted", t("explorer.moreInNarrowTheSearch", { value: group.length - 200, modality })));
      }
    }
  }

  /**
   * The store's subjects, each shown through real statements from inside it.
   *
   * `spread` is rendered as words rather than a number because the number means nothing to a reader
   * and the distinction does: a tight group is a subject, a loose one is the pile of things that
   * matched nothing else, and believing the second is a subject is the mistake this view invites.
   */
  /**
   * The diary: everything in order, grouped by day.
   *
   * Two things this refuses to do. It does not silently date an item by when the system happened to
   * read it — each row says whether its date is *when it was true* or *when it was recorded*, and
   * today every row says the latter because the store has no field for the former. And it does not
   * drop what it cannot date: undated items are counted at the foot, because a timeline that omits
   * half the store shows a smaller life than the one that happened.
   */
  /**
   * Everyone this workspace has met, and how much about each of them is a guess.
   *
   * The count is the honest part. Almost every attribution here will be `suggested` or `inferred` --
   * a name that recurred, a voice that nearly matched -- and a row showing "412 things" without
   * saying how many are confirmed presents a pile of guesses as a record.
   */
  function renderPeople(): void {
    const people = visible();
    listBox.replaceChildren();
    if (people.length === 0) {
      listBox.append(el("p", "muted",
        query.trim() === "" && Object.values(chosen).every((set) => set.size === 0)
          // Nobody yet is the normal state of a new store, and it is not the same as a filter
          // matching nothing. People are entered; recordings then attach to them by enrolled voice.
          ? t("explorer.nobodyYetPeopleAppearHere")
          : emptyBecause()));
      return;
    }
    const all = options.items();
    for (const person of people) {
      const line = row(person);
      /*
       * Counted over the whole index, not over what the filter left.
       *
       * A reader who has narrowed to one modality still wants to know this person has 412 things
       * against them; recounting inside the filter would report a number that changes as they
       * browse and means nothing on its own.
       */
      let total = 0;
      let confirmed = 0;
      for (const item of all) {
        for (const link of item.links) {
          if (link.targetId !== person.id) continue;
          total += 1;
          if (link.confidence === "confirmed") confirmed += 1;
        }
      }
      line.append(el("span", "kx-when muted",
        total === 0 ? t("explorer.nothingRefersToThemYet") : (total === 1 ? t("explorer.thingConfirmed", { total, confirmed }) : t("explorer.thingsConfirmed", { total, confirmed }))));
      listBox.append(line);
    }
  }

  function renderTime(): void {
    const { placed, undated } = placeInTime(visible());
    listBox.replaceChildren();
    if (placed.length === 0 && undated.length === 0) {
      listBox.append(el("p", "muted", emptyBecause()));
      return;
    }
    const anyValid = placed.some((entry) => entry.basis === "valid_from");
    if (placed.length > 0 && !anyValid) {
      listBox.append(el("p", "kx-meaning-note muted",
        t("explorer.everyDateHereIsWhen") +
        t("explorer.hasNoFieldForThe")));
    }
    for (const { day, entries } of byDay(placed)) {
      const head = el("h4", "kx-group");
      head.append(document.createTextNode(day), el("span", "kx-count muted", String(entries.length)));
      listBox.append(head);
      for (const entry of entries) {
        const line = row(entry.item);
        // The basis on the row, not in a legend. A reader scanning a timeline is reading the dates.
        line.append(el("span", "kx-when muted", entry.basis === "valid_from" ? t("explorer.whenTrue") : t("explorer.whenRecorded")));
        listBox.append(line);
      }
    }
    if (undated.length > 0) {
      listBox.append(el("p", "kx-meaning-note muted",
        (undated.length === 1 ? t("explorer.itemCarriesNoDateAt", { length: undated.length }) : t("explorer.itemsCarryNoDateAt", { length: undated.length })) +
        t("explorer.theyAreStillInThe")));
    }
  }

  /**
   * The timeline: tasks as bars.
   *
   * Reads the same items as every other view — a task is an item — so nothing here fetches. The
   * chart is mounted once and redrawn, because rebuilding an SVG on every keystroke of the search
   * box throws away the reader's scroll position in a chart that is usually wider than the pane.
   */
  function renderTimeline(): void {
    const tasks = listed() ?? [];
    listBox.replaceChildren();
    if (tasks.length === 0) {
      listBox.append(el("p", "muted",
        options.items().some((i) => i.kind === "task")
          ? t("explorer.noTasksMatchTheSearch")
          : t("explorer.nothingIsScheduledYetA")));
      gantt = null;
      ganttHost = null;
      return;
    }
    if (ganttHost === null || !listBox.contains(ganttHost)) {
      ganttHost = el("div");
      gantt = mountGantt(ganttHost, {
        // A lane is an item id — a person or an agent — and both resolve through the same index.
        nameOf: (id) => options.items().find((i) => i.id === id)?.label ?? id,
        onPick: (taskId) => { focused = `task:${taskId}`; render(); },
      });
    }
    listBox.append(ganttHost);
    gantt?.draw(tasks.map(asScheduled));
  }

  /** An item back into the shape the scheduler wants. The fields rode along on the item. */
  function asScheduled(item: ExplorerItem): ScheduledTask {
    const confidence = item.basis === "measured" || item.basis === "estimated" ? item.basis : "guessed";
    return {
      id: item.id.replace(/^task:/, ""),
      title: item.label,
      assignee: item.links.find((l) => l.kind === "assigned")?.targetId ?? null,
      dependencies: item.links.filter((l) => l.kind === "depends_on").map((l) => l.targetId.replace(/^task:/, "")),
      milestone: null,
      startsAfter: item.validFrom,
      estimate: item.taskEstimate ?? null,
      needs: item.taskNeeds ?? [],
      confidence,
      state: "queued",
    };
  }

  /** A claim's `reading` from the graph, said as the basis it stands for. */
  const readingWords = (reading: string): string => ({
    indexed: t("explorer.basisDecoded"), partial: t("explorer.basisRecognized"), native_only: t("explorer.basisDescribed"),
    unread: t("explorer.basisClaimed"), failed: t("explorer.readingFailed"), unknown: t("explorer.basisNotRecorded"),
  } as Record<string, string>)[reading] ?? reading;

  /** The examples shown under each group; the rest only name it. */
  const TOPIC_ROWS = 5;

  function renderTopics(): void {
    listBox.replaceChildren();
    if (!options.topicsOf) {
      listBox.append(el("p", "muted", t("explorer.thisWorkspaceCannotGroupThe")));
      return;
    }
    if (topics === null && !topicsPending && !topicsFailed) {
      topicsPending = true;
      // Twelve examples each, to name a group by what they share; five are shown under it.
      void options.topicsOf({ k: 10, members: 12 })
        .then((found) => { topics = found; topicsPending = false; render(); })
        .catch(() => { topicsFailed = true; topicsPending = false; render(); });
    }
    if (topicsPending) {
      listBox.append(el("p", "muted", t("explorer.groupingTheStoreByWhat")));
      return;
    }
    if (topicsFailed || topics === null) {
      listBox.append(el("p", "muted",
        t("explorer.theStoreCouldNotBe") +
        t("explorer.sameIndexTheMeaningSearch")));
      return;
    }
    if (topics.topics.length === 0) {
      listBox.append(el("p", "muted", topics.because));
      return;
    }
    // Each group named by the words its examples share and the other groups do not (`topicWords`).
    const grouped = topics.topics.map((topic) => claimsToItems((topics!.exemplars[topic.id] ?? []) as Record<string, unknown>[]));
    const named = topicWords(grouped.map((items) => items.map((item) => `${item.label} ${item.body ?? ""}`)));
    for (const [index, topic] of topics.topics.entries()) {
      const exemplars = grouped[index] ?? [];
      const words = named[index] ?? [];
      const head = el("h4", "kx-group");
      head.append(
        document.createTextNode(words.length > 0 ? words.join(" · ") : exemplars[0]?.label ?? t("explorer.aGroupWithNoReadable")),
        el("span", "kx-count muted", String(topic.size)),
      );
      listBox.append(head);
      listBox.append(el("p", "kx-meaning-note muted",
        topic.spread <= 0.2
          ? t("explorer.tightTheseSayCloselyRelated")
          : t("explorer.looseThisIsCloserTo")));
      // Every example under a heading of words; the first stands as the heading where no words were shared.
      for (const item of (words.length > 0 ? exemplars : exemplars.slice(1)).slice(0, TOPIC_ROWS)) listBox.append(row(item));
    }
    listBox.append(el("p", "kx-meaning-note muted", topics.because));
  }

  /**
   * What each claim was read from, and what it rests on.
   *
   * The gaps are the reason this view earns its place. A claim citing evidence the store does not
   * hold is not an error to filter out — it is a claim resting on something nobody here can show you,
   * and it renders identically to a well-supported one in every other view.
   */
  function renderLinks(): void {
    listBox.replaceChildren();
    if (!options.graphOf) {
      listBox.append(el("p", "muted", t("explorer.thisWorkspaceCannotShowThe")));
      return;
    }
    if (links === null && !linksPending && !linksFailed) {
      linksPending = true;
      void options.graphOf({ limit: 200 })
        .then((found) => { links = found; linksPages = 1; linksPending = false; render(); })
        .catch(() => { linksFailed = true; linksPending = false; render(); });
    }
    if (linksPending) { listBox.append(el("p", "muted", t("explorer.readingTheGraph"))); return; }
    if (linksFailed || links === null) {
      listBox.append(el("p", "muted", t("explorer.theGraphCouldNotBe")));
      return;
    }
    const c = links.counts;
    listBox.append(el("p", "kx-meaning-note muted",
      t("explorer.claimsReadFromFilesWith", { parts: c.parts, files: c.files, edges: c.edges }) +
      `${links.complete ? "" : linksPages <= 1 ? t("explorer.firstPage") : t("explorer.pagesSoFar", { pages: linksPages })}.`));
    if (c.issues > 0) {
      const missing = el("p", "kx-meaning-note");
      missing.dataset["warn"] = "true";
      missing.textContent =
        t("explorer.ofThoseLinksPointAt", { issues: c.issues }) +
        t("explorer.somethingNobodyHereCanShow");
      listBox.append(missing);
    }
    const byId = new Map(links.nodes.map((n) => [n.id, n]));
    const outgoing = new Map<string, typeof links.edges[number][]>();
    for (const edge of links.edges) outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge]);

    for (const node of links.nodes.filter((n) => n.kind === "knowledge").slice(0, 120 * Math.max(1, linksPages))) {
      const head = el("div", "kx-row");
      const open = button("", () => { focused = node.id; render(); }, "kx-open");
      open.append(
        el("span", "kx-kind", node.kind),
        el("span", "kx-label", node.label),
        // How it came to be known, in words: the graph's own values ("read as unread", "read as native_only")
        // were printed as they are (2026-09-30).
        el("span", "kx-meta muted", `${node.modality} · ${readingWords(node.reading)}`),
      );
      head.append(open);
      listBox.append(head);
      for (const edge of outgoing.get(node.id) ?? []) {
        const target = byId.get(edge.target);
        const link = el("p", "kx-link muted");
        // The status is said in words: "unavailable" is a fact about the store, and a reader should
        // not have to learn a vocabulary to notice it.
        link.textContent =
          `${edge.kind === "derived_from" ? t("explorer.readFrom2") : edge.kind === "evidenced_by" ? t("explorer.restsOn") : edge.kind} ` +
          `${target?.label ?? edge.target}` +
          `${edge.target_status === "unavailable" ? t("explorer.notHeldHere") : ""}`;
        if (edge.target_status === "unavailable") link.dataset["warn"] = "true";
        listBox.append(link);
      }
    }
    if (!links.complete && links.next_cursor) {
      const next = button(t("explorer.moreLinks"), () => readMoreLinks(), "kx-secondary");
      next.disabled = linksMore;
      listBox.append(next);
    }
  }

  /**
   * The next page of links, added to those already read.
   *
   * By link read the graph's first page and said "(first page)" with no way on. The counts are taken
   * again from what has been read rather than added page to page, because a file appears on every page
   * that holds a fact read from it.
   */
  function readMoreLinks(): void {
    const from = links;
    if (!options.graphOf || !from?.next_cursor || linksMore) return;
    linksMore = true;
    render();
    void options.graphOf({ limit: 200, cursor: from.next_cursor })
      .then((page) => {
        const nodes = new Map(from.nodes.map((n) => [n.id, n]));
        for (const n of page.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
        const edges = new Map(from.edges.map((e) => [e.id, e]));
        for (const e of page.edges) if (!edges.has(e.id)) edges.set(e.id, e);
        const all = [...nodes.values()];
        const lines = [...edges.values()];
        links = {
          nodes: all, edges: lines, complete: page.complete, next_cursor: page.next_cursor ?? null,
          counts: {
            nodes: all.length, edges: lines.length,
            files: all.filter((n) => n.kind === "artifact").length, parts: all.filter((n) => n.kind === "knowledge").length,
            unread: from.counts.unread + page.counts.unread, issues: lines.filter((e) => e.target_status === "unavailable").length,
          },
        };
        linksPages += 1;
      })
      .catch(() => options.announce(t("explorer.theGraphCouldNotBe"), true))
      .finally(() => { linksMore = false; render(); });
  }

  function renderConversations(): void {
    const items = visible();
    listBox.replaceChildren();
    if (items.length === 0) {
      // "Yet" only when there are none: a search or a facet that matches none of them is a different fact.
      const any = options.items().some((item) => item.kind === "conversation");
      listBox.append(el("p", "muted", any ? t("explorer.noConversationMatchesThisSearch") : t("explorer.noConversationsYetStartOne")));
      return;
    }
    for (const item of items) {
      const line = row(item);
      line.append(button(t("explorer.open"), () => options.onOpenConversation(item.id), "kx-secondary"));
      listBox.append(line);
    }
  }

  let relationship: { id: string; host: HTMLElement; view: ReturnType<typeof mountItemRelationships> } | null = null;
  function renderDetail(): void {
    /*
     * The same gate `render` carries, because this is reached without going through it.
     *
     * Gating `render` alone left two doors open: the citation reply's `finally` and the voice
     * reply's `then` both call this directly. After teardown it would run `mountDataView` and a fresh
     * ResizeObserver into DOM that was already discarded — which is exactly the leak the `torn` flag
     * was added to close, arriving by the path that was not checked.
     */
    if (torn) return;
    const relationshipFocus = relationship?.host.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    detail.replaceChildren();
    /*
     * Looked for in the meaning results too, not only in the page the workbench loaded.
     *
     * The pane holds one page of the store — its own comment says 503 items of 14,695 — and the
     * meaning search exists precisely to reach the rest. Those rows set `focused` like any other, and
     * this resolved it against the loaded page alone, so clicking one showed "Choose something to see
     * where it came from" and the facts, the citation and Follow it were unreachable for exactly the
     * items the search was built to surface.
     */
    const item = options.items().find((i) => i.id === focused)
      ?? meaning?.items.find((i) => i.id === focused);
    if (!item) {
      relationship?.view.destroy(); relationship = null;
      /*
       * Nothing chosen, no pane. Found on 2026-09-29: until something was picked, the pane held one
       * sentence ("Choose something to see where it came from…") and 40% of the width, so at 1024px
       * every row was squeezed onto two lines beside it. The list takes the width until a row is chosen.
       */
      body.dataset["detail"] = "none";
      return;
    }
    delete body.dataset["detail"];
    detail.append(el("h4", "kx-detail-title", item.label));
    if (item.body && item.body !== item.label) detail.append(el("p", "kx-detail-body", item.body));

    /*
     * The fields of something read -- how it was obtained, how sure, from where, how big, when it holds --
     * and the viewer that draws it. A person, an agent, a task or a project is none of these: Dana's page
     * read "media type: not recorded … This is a file of unrecorded type, and nothing here recognises
     * it" (2026-09-30). Theirs is their kind, and for a person the other names they go by. The kinds are
     * the ones a row gives these facts to (`row`).
     */
    const read = item.kind === "claim" || item.kind === "artifact" || item.kind === "meeting" || item.kind === "message";
    const facts: [string, string][] = !read ? [
      ["kind", item.kind],
      ...(item.kind === "person" && (item.evidenceIds ?? []).length > 0 ? [["also known as", item.evidenceIds!.join(", ")] as [string, string]] : []),
    ] : [
      ["kind", item.kind],
      ["modality", item.modality ?? "not recorded"],
      // Spelled out because these are the difference between reading something and being told it.
      ["basis", item.basis ?? "not recorded"],
      ["confidence", item.confidence === null ? "not recorded" : item.confidence.toFixed(3)],
      ["source", item.sourcePath ?? "not from a file"],
      ["media type", item.mediaType ?? "not recorded"],
      ["size", item.sizeBytes === null ? "not recorded" : humanBytes(item.sizeBytes)],
      ["about", whenInWords(item)],
      [
        "evidence",
        // The distinction the whole store turns on: nobody looked, versus looked and found none.
        item.evidenceIds === null
          ? "not examined"
          : item.evidenceIds.length === 0
            ? "examined, none recorded"
            : `${item.evidenceIds.length} recorded`,
      ],
    ];
    /*
     * Where inside the source the claim came from.
     *
     * The text export has carried this since locators landed and the detail never did — so the one
     * surface a person actually reads said "source: report.pdf" and stopped, which is the difference
     * between a claim somebody can check and one they have to take. Only for claims, because it is
     * the only kind that has a citation, and always for a claim, because "this reader does not record
     * where" is the finding for most of them.
     */
    if (item.kind === "claim") facts.push(["where in it", citationInWords(item.citation)]);
    const table = el("dl", "kx-facts");
    for (const [term, value] of facts) {
      table.append(el("dt", "", term), el("dd", "", value));
    }
    detail.append(table);

    /*
     * Following the citation, which is the difference between describing a source and checking it.
     *
     * The reply keeps two failures apart and so does this: a citation that cannot be followed *here*
     * — the file is on another machine — is sound and unavailable, while one whose chain lost
     * position cannot be followed anywhere and is a defect in the claim. Collapsing them would tell
     * somebody to go and find a file when the problem is that the locator no longer points at
     * anything. Both arrive as `needs` plus a reason, so the panel prints the reason and says which.
     */
    if (item.kind === "claim" && item.citation !== null && options.resolveCitation !== undefined) {
      const follow = el("div", "kx-follow");
      const here = followed !== null && followed.id === item.id ? followed : null;
      if (here === null) {
        follow.append(button(t("explorer.followIt"), () => {
          /*
           * The slot is one deep, so a stale reply must not be allowed to claim it.
           *
           * Following a slow citation, moving to another claim and following a fast one left the
           * first reply arriving last and overwriting the slot with `{first, done}` — no re-render, so
           * the screen still showed the second one's passage, and the next poll (every workbench
           * refresh calls `renderDetail`) replaced that already-received passage with a fresh button.
           */
          const mine = ++followTurn;
          followed = { id: item.id, state: "following" };
          renderDetail();
          void options.resolveCitation!(item.citation)
            .then((reply) => {
              if (mine !== followTurn) return;
              followed = { id: item.id, state: "done", reply: reply as Record<string, unknown> };
            })
            .catch((error: unknown) => {
              if (mine !== followTurn) return;
              // Why, not only that: "could not be reached" and "no route for" ask for different things.
              const why = error instanceof Error && error.message !== "" ? ` ${error.message}` : "";
              followed = { id: item.id, state: "done",
                reply: { because: `The citation could not be followed from here.${why}` } };
            })
            // Redrawn from state, so a render that arrives in the meantime cannot discard the answer.
            .finally(() => { if (mine === followTurn && focused === item.id) renderDetail(); });
        }, "kx-secondary"));
      } else if (here.state === "following") {
        follow.append(el("p", "muted", t("explorer.following")));
      } else {
        const reply = here.reply ?? {};
        /*
         * A refusal can be retried; a passage does not need to be.
         *
         * "The source file is not on this machine" stops being true the moment the file is put there,
         * and without this the button was gone for the life of the pane.
         */
        if (reply["content"] === undefined || reply["content"] === null) {
          follow.append(button(t("explorer.tryAgain"), () => { followed = null; renderDetail(); }, "kx-secondary"));
        }
        /*
         * `content` present is the verdict, not `content` being a string.
         *
         * The contract types it `unknown` on purpose: a byte range comes back as text and a raster
         * window as a window of numbers. Testing for a string sent every successfully resolved raster
         * down the failure branch, where it printed "Not followed" with no reason — a resolved
         * citation reported as unresolvable, which is the one mistake this surface exists to avoid.
         */
        if (reply["content"] !== undefined && reply["content"] !== null) {
          follow.append(el("p", "kx-follow-head",
            t("explorer.readFrom", { String: String(reply["covers"] ?? "the passage named") }) +
            `${String(reply["source"] ?? item.sourcePath ?? "the source")}`));
          const raw = typeof reply["content"] === "string"
            ? reply["content"]
            : JSON.stringify(reply["content"], null, 1);
          // Capped, and the cap is stated. A 32-by-32 window is a thousand numbers, and a wall of
          // them is not something anybody checks a claim against.
          const shown = raw.length > 4000 ? raw.slice(0, 4000) : raw;
          follow.append(el("pre", "kx-passage", shown));
          if (raw.length > shown.length) {
            follow.append(el("p", "muted",
              t("explorer.moreCharactersNotShown", { toLocaleString: (raw.length - shown.length).toLocaleString("en") })));
          }
          if (typeof reply["because"] === "string") follow.append(el("p", "muted", reply["because"]));
        } else {
          follow.append(el("p", "kx-follow-head", t("explorer.notFollowed")));
          if (typeof reply["needs"] === "string") {
            follow.append(el("p", "muted", t("explorer.needs", { value: reply["needs"] })));
          }
          follow.append(el("p", "muted", typeof reply["because"] === "string"
            ? reply["because"]
            : t("explorer.noReasonWasGivenWhich")));
        }
      }
      detail.append(follow);
    }

    /*
     * The thing itself, drawn by whatever can draw its kind.
     *
     * Replaces a branch that showed a picture and nothing else, which meant that of the fourteen data
     * kinds this platform names, thirteen rendered as a list of facts — including every scientific
     * one. `mountDataView` answers for all of them, and says why where it cannot draw.
     */
    dataView?.destroy();
    dataView = null;
    const viewer = el("div", "kx-viewer");
    if (read) detail.append(viewer);
    const kind = dataKind(item.mediaType, item.modality, item.sourcePath);
    // The stored copy when there is one; otherwise the picture or recording where it was read from.
    const onDisk = !item.sourcePath ? null
      : kind === "image" && options.pictureHref ? options.pictureHref(item.sourcePath) || null
      : (kind === "audio" || kind === "video") && options.mediaHref ? options.mediaHref(item.sourcePath) || null
      : null;
    if (read) dataView = mountDataView(viewer, {
      kind,
      path: item.sourcePath,
      // Reading scientific formats is the platform's job; a second LAS parser here would drift from
      // the one that produced the claim beside it.
      wellLog: options.wellLogTracks,
      ...(item.sourcePath && options.resourcePreview ? { preview: (band?: number) => options.resourcePreview!(item.sourcePath!, band) } : {}),
      spreadsheet: options.spreadsheet,
      label: item.label,
      href: hrefFor(item) ?? onDisk,
      mediaType: item.mediaType,
      sizeBytes: item.sizeBytes,
      text: item.body,
    });
    if (read && kind === "audio" && item.sourcePath && options.voice?.heard) renderHeard(item.sourcePath);

    /*
     * What points at this, and how sure each one is.
     *
     * This is what makes a person page possible without a person table: the page is the item plus
     * everything linking to it. The counts lead, because "412 things, 38 confirmed" is the first
     * thing worth knowing and an average would hide it.
     */
    const incoming = linksTo(options.items(), item.id);
    /*
     * Not the reader that read it. Every passage of a file cites the indexer (`RECORDER`), which is who did the
     * reading, not something to open, and each one's panel ended "derived from → agent://runtime:indexer · not in
     * this store" -- a broken link on every file in the Library (2026-10-01). The graph already reads it so.
     */
    const outgoing = item.links.filter((link) => link.targetId !== RECORDER);
    const all = [...outgoing, ...incoming.map((i) => i.link)];
    if (all.length > 0) {
      const counts = attributionCounts(all);
      // In the reader's words: "3 inferred" read in English in a Chinese panel (2026-10-01).
      const stated = (["confirmed", "suggested", "inferred", "ambiguous"] as const)
        .filter((k) => counts[k] > 0).map((k) => t("explorer.attributionCount", { count: counts[k], kind: k }));
      detail.append(el("h5", "kx-links-head", t("explorer.contextConnections", { length: all.length })));
      detail.append(el("p", "kx-meaning-note muted", stated.join(" · ")));
      if (options.relationships) detail.append(el("p", "kx-meaning-note muted", t("explorer.linksInTheLoadedContext")));
      /*
       * Outgoing first, then incoming. Both, because the count above counts both — and a panel
       * saying "Connected (2)" over an empty list is the same defect as a list saying "nothing
       * matches" above twenty results.
       */
      const known = new Map(options.items().map((i) => [i.id, i] as const));
      for (const link of outgoing.slice(0, 12)) {
        const target = known.get(link.targetId);
        const linkRow = button(
          // An unresolvable target is not a broken row: evidence the store does not hold is a real
          // and useful thing to know about a claim, so it is named rather than hidden.
          `${link.kind.replace(/_/g, " ")} → ${target ? target.label : t("explorer.notInThisStore", { targetId: link.targetId })}`,
          () => { if (target) { focused = target.id; render(); } },
          "kx-link-row",
        );
        linkRow.dataset["confidence"] = link.confidence;
        if (!target) linkRow.dataset["missing"] = "true";
        detail.append(linkRow);
      }
      for (const { from, link } of incoming.slice(0, 12)) {
        const linkRow = button(`${link.kind.replace(/_/g, " ")} ← ${from.label}`, () => { focused = from.id; render(); }, "kx-link-row");
        linkRow.dataset["confidence"] = link.confidence;
        detail.append(linkRow);
      }
      const shown = Math.min(outgoing.length, 12) + Math.min(incoming.length, 12);
      if (all.length > shown) detail.append(el("p", "kx-meaning-note muted", t("explorer.more", { value: all.length - shown })));
    }

    if (options.relationships) {
      if (relationship?.id !== item.id) {
        relationship?.view.destroy(); const host = el("div", "kx-relationships");
        relationship = {id:item.id,host,view:mountItemRelationships(host,item,options.relationships)};
      }
      detail.append(relationship.host); relationshipFocus?.focus();
    }

    if (item.kind === "person" && options.voice) renderVoice(item);

    const actions = actionsFor(item);
    const bar = el("div", "kx-actions");
    bar.append(button(t("explorer.copy"), () => {
      void navigator.clipboard?.writeText(exportItems([item], "markdown"))
        .then(() => options.announce("Copied, with its source and basis."))
        .catch(() => options.announce("The clipboard refused that.", true));
    }, "kx-secondary"));
    if (item.kind === "conversation") {
      bar.append(button(t("explorer.open"), () => options.onOpenConversation(item.id), "kx-secondary"));
    }
    if (item.kind === "claim" && options.onCorrectClaim) {
      bar.append(button(t("explorer.correctClaim"), () => options.onCorrectClaim!(item), "kx-secondary"));
    }
    /*
     * Unavailable actions are shown disabled with the reason, not hidden.
     *
     * Somebody who cannot find Delete assumes the explorer is unfinished. Somebody who reads "results
     * cite this by hash; deleting it leaves them pointing at nothing" has learned what kind of store
     * this is, which is the thing worth knowing.
     */
    for (const [label, allowed, why] of [
      ["Edit", actions.edit, actions.because.edit],
      ["Delete", actions.delete, actions.because.delete],
    ] as const) {
      if (label === "Edit" && item.kind === "claim" && options.onCorrectClaim) continue;
      const control = button(label, () => {
        if (!allowed && why) options.announce(why, true);
      }, "kx-secondary");
      control.disabled = !allowed;
      if (!allowed && why) {
        control.title = why;
        control.disabled = false; // Pressable so it can explain itself; it changes nothing.
        control.dataset["explains"] = "true";
      }
      bar.append(control);
    }
    detail.append(bar);
    if (actions.because.edit || actions.because.delete) {
      detail.append(el("p", "kx-why muted", actions.because.edit ?? actions.because.delete ?? ""));
    }
  }

  /**
   * The voice signature, with the audio it was built from.
   *
   * A real `<audio controls>` per sample rather than a play button of our own: the browser's player
   * can scrub, and scrubbing is how somebody actually decides whether a four-second clip is the
   * person they think it is.
   *
   * The two answers are not symmetric. Confirming is a small step; rejecting **drops the print**,
   * because keeping a voiceprint the user has just said is the wrong person would let it go on
   * matching — and every later match would be a mistake they had already corrected.
   */
  function renderVoice(item: ExplorerItem): void {
    const personId = item.id.replace(/^person:/, "");
    if (!voice || voice.personId !== personId) {
      if (!voiceAsking) {
        voiceAsking = true;
        void options.voice!.samples(personId)
          .then((loaded) => { voice = { personId, loaded }; voiceAsking = false; renderDetail(); })
          .catch(() => { voice = null; voiceAsking = false; });
      }
      detail.append(el("p", "kx-meaning-note muted", t("explorer.lookingForAnEnrolledVoice")));
      return;
    }

    const { loaded } = voice;
    detail.append(el("h5", "kx-links-head", t("explorer.voiceSignature")));
    const state = el("p", "kx-voice-state");
    state.dataset["verified"] = String(loaded.verified === true);
    state.textContent = loaded.samples.length === 0
      ? loaded.because
      : loaded.verified
        // One fallback, used for both the number and its plural: `?? samples.length` for the count
        // and `?? 1` for the plural made an absent `enrolledFrom` with three samples read "from 3
        // recording".
        ? (() => {
            const from = loaded.enrolledFrom ?? loaded.samples.length;
            return `Confirmed by ear, from ${from} recording${from === 1 ? "" : "s"}.`;
          })()
        // Said plainly. An unverified print is the ordinary state and the reader should know it is
        // matching on a number nobody has checked.
        : t("explorer.notYetCheckedMatchesAgainst", { label: item.label });
    detail.append(state);

    for (const sample of loaded.samples) {
      const href = options.voice!.clipUrl(sample.audioPath, sample.startMs, sample.endMs);
      if (href === null) continue;
      const row = el("div", "kx-voice-sample");
      const player = document.createElement("audio");
      player.controls = true;
      player.preload = "none"; // Cut on demand; a person page must not cut every clip on open.
      player.src = href;
      const where = el("small", "muted", `${sample.audioPath.split("/").pop() ?? sample.audioPath} · ${(sample.startMs / 1000).toFixed(1)}–${(sample.endMs / 1000).toFixed(1)}s`);
      row.append(player, where);
      detail.append(row);
    }

    if (loaded.samples.length > 0) {
      const answers = el("div", "kx-actions");
      const decide = (isThem: boolean): void => {
        void options.voice!.verify(personId, isThem)
          .then((result) => {
            voice = null;
            options.announce(result.because);
            render();
          })
          .catch(() => options.announce("That could not be recorded.", true));
      };
      const yes = button(t("explorer.yesThatIs", { label: item.label }), () => decide(true), "kx-secondary");
      const no = button(t("explorer.noThatIsSomebodyElse"), () => decide(false), "kx-secondary");
      // Marked as the destructive one, because it deletes the enrolment rather than flagging it.
      no.dataset["destructive"] = "true";
      no.title = t("explorer.theVoiceprintIsDroppedSo");
      answers.append(yes, no);
      detail.append(answers);
    }
  }

  /**
   * Who is speaking in a recording: each voice told apart, a stretch of it to listen to, and whose it is.
   *
   * The release reads meetings from folders and offers no recording, and recording was the only way a voice
   * was ever enrolled, so a transcript's "Speaker 2" could never become anybody (2026-10-01). Naming one here
   * teaches that person's voice from it; the recordings it is heard in are then read again under their name.
   * Listen first: the player is the evidence, and the name is a claim about it.
   */
  function renderHeard(path: string): void {
    if (heard?.path !== path) {
      if (heardAsking !== path) {
        heardAsking = path;
        void options.voice!.heard!(path)
          .then((loaded) => { if (heardAsking === path) { heard = { path, loaded }; heardAsking = null; renderDetail(); } })
          // A daemon without the route, or one that failed: nothing is said about voices, rather than "not told apart".
          .catch(() => { if (heardAsking === path) { heard = { path, loaded: undefined }; heardAsking = null; } });
      }
      return;
    }
    const { loaded } = heard;
    if (loaded === undefined) return;
    const section = el("section", "kx-heard");
    section.append(el("h5", "kx-links-head", t("explorer.whoIsSpeaking")));
    if (loaded === null || loaded.voices.length === 0) {
      /*
       * Heard before voices were kept, and answered from that hearing ever since: every meeting read before
       * 2026-10-01. Heard again only when asked, since a meeting takes minutes of the machine.
       */
      if (!options.voice!.hearAgain) return;
      const name = path.split("/").pop() ?? path;
      section.append(el("p", "kx-meaning-note muted", hearingAgain.has(path) ? t("explorer.hearingAgainForVoices", { name })
        : heardAgain.has(path) ? t("explorer.voicesStillNotToldApart") : t("explorer.voicesNotToldApart")));
      if (!hearingAgain.has(path) && !heardAgain.has(path)) {
        section.append(button(t("explorer.tellVoicesApart"), () => {
          hearingAgain.add(path);
          options.announce(t("explorer.hearingAgainForVoices", { name }));
          render();
          void options.voice!.hearAgain!(path)
            .then(() => { heardAgain.add(path); })
            .catch(() => options.announce(t("explorer.couldNotHearAgain"), true))
            .finally(() => { hearingAgain.delete(path); if (heard?.path === path) heard = null; render(); });
        }, "kx-secondary"));
      }
      detail.append(section);
      return;
    }
    const people = options.items().filter((entry) => entry.kind === "person");
    const canAdd = options.voice!.addPerson !== undefined;
    if (people.length === 0 && !canAdd) section.append(el("p", "kx-meaning-note muted", t("explorer.addPeopleToNameVoices")));
    /*
     * The voices that spoke for a while, and the rest behind one line.
     *
     * A real stand-up came back told apart as 31 voices, 17 of them for under ten seconds -- fragments of the
     * others, by their voiceprints (2026-10-01). Thirty-one players and pickers was a wall; the brief ones are
     * still there to open, and one recognised as somebody is never hidden.
     */
    const brief = loaded.voices.filter((voice) => voice.speakingMs < BRIEF_VOICE_MS && voice.person === null);
    const shown = loaded.voices.filter((voice) => !brief.includes(voice));
    const briefBox = brief.length > 0 ? document.createElement("details") : null;
    if (briefBox) {
      briefBox.className = "kx-heard-brief";
      briefBox.append(el("summary", "", t("explorer.briefVoices", { count: brief.length })));
    }
    for (const spoken of [...shown, ...brief]) {
      const row = el("div", "kx-heard-voice");
      const who = el("p", "kx-heard-who");
      who.append(el("strong", "", spoken.label));
      // Named by somebody, in this recording, is not the same as recognised by a voiceprint, and says so.
      who.append(document.createTextNode(` · ${spoken.person
        ? t(spoken.person.by === "person" ? "explorer.namedByYou" : "explorer.recognisedByVoice", { name: spoken.person.displayName })
        : t("explorer.notRecognised")}`));
      row.append(who);
      const href = options.voice!.clipUrl(path, spoken.sample.startMs, spoken.sample.endMs);
      if (href !== null) {
        const player = document.createElement("audio");
        player.controls = true;
        player.preload = "none";
        player.src = href;
        player.setAttribute("aria-label", t("explorer.listenToVoice", { label: spoken.label }));
        row.append(player);
      }
      if ((people.length > 0 || canAdd) && options.voice!.name) {
        const choice = el("select", "kx-heard-person");
        choice.setAttribute("aria-label", t("explorer.whoseVoiceIs", { label: spoken.label }));
        const option = (label: string, value: string): HTMLOptionElement => {
          const node = document.createElement("option");
          node.value = value;
          node.textContent = label;
          return node;
        };
        choice.append(option(t("explorer.chooseAPerson"), ""));
        for (const person of people) choice.append(option(person.label, person.id.replace(/^person:/, "")));
        /*
         * Somebody new, named here. A speaker nobody had added to People sent the reader off to Team and back,
         * losing the recording they were listening to; now their name is typed where their voice is.
         */
        if (canAdd) choice.append(option(t("explorer.someoneNew"), SOMEONE_NEW));
        if (spoken.person) choice.value = spoken.person.personId;
        const typed = el("input", "kx-heard-new");
        typed.type = "text";
        typed.placeholder = t("explorer.theirName");
        typed.setAttribute("aria-label", t("explorer.theirNameFor", { label: spoken.label }));
        const naming = button(t("explorer.nameVoice"), () => {
          const chosen = choice.value;
          if (chosen === "") { choice.focus(); return; }
          const newName = typed.value.trim();
          if (chosen === SOMEONE_NEW && newName === "") { typed.focus(); return; }
          const name = chosen === SOMEONE_NEW ? newName : people.find((person) => person.id === `person:${chosen}`)?.label ?? chosen;
          naming.disabled = true;
          void (chosen === SOMEONE_NEW ? options.voice!.addPerson!(newName) : Promise.resolve(chosen))
            .then((personId) => options.voice!.name!(personId, path, spoken.label))
            .then(({ renaming }) => {
              options.announce(renaming > 0
                ? t("explorer.voiceNamedRenaming", { label: spoken.label, name, count: renaming })
                : t("explorer.voiceNamed", { label: spoken.label, name }));
              heard = null;
              render();
            })
            .catch((error: unknown) => {
              naming.disabled = false;
              options.announce(error instanceof Error ? error.message : t("explorer.voiceNotNamed"), true);
            });
        }, "kx-secondary");
        // Offered once the choice would change something: a voice recognised as Lee, with Lee chosen, needs no button.
        const settled = (): void => {
          typed.hidden = choice.value !== SOMEONE_NEW;
          naming.hidden = spoken.person !== null && choice.value === spoken.person.personId;
        };
        choice.addEventListener("change", () => { settled(); if (choice.value === SOMEONE_NEW) typed.focus(); });
        typed.addEventListener("keydown", (event) => { if ((event as KeyboardEvent).key === "Enter") naming.click(); });
        settled();
        const controls = el("div", "kx-heard-controls");
        controls.append(choice, typed, naming);
        row.append(controls);
      }
      (briefBox && brief.includes(spoken) ? briefBox : section).append(row);
    }
    if (briefBox) section.append(briefBox);
    detail.append(section);
  }

  /**
   * Everything a reader can see and pick: the loaded page, and what the store found by meaning.
   *
   * The selection bar looked only in the loaded page, so ticking a result the whole-store search had
   * found left it reading "0 shown", and Export and Summarise could not include what had just been ticked.
   */
  function pickable(): ExplorerItem[] {
    const local = options.items();
    const fromMeaning = meaning !== null && meaning.query === meaningKey() ? meaning.items : [];
    const seen = new Set(local.map((i) => i.id));
    return [...local, ...fromMeaning.filter((i) => !seen.has(i.id))];
  }

  /**
   * The index rows the open view lists, or null where its rows are not the index.
   *
   * Found on 2026-09-29: the bar read "518 shown · Select all shown" under every view, counted over the
   * whole index — under an empty schedule, under By topic's groups and By link's graph page, which list
   * other things, and as "0 shown" beside a button with nothing to select.
   */
  function listed(): ExplorerItem[] | null {
    if (view === "topics" || view === "links") return null;
    const items = visible();
    return view === "timeline" ? items.filter((i) => i.kind === "task") : items;
  }

  function renderSelection(): void {
    selectionBar.replaceChildren();
    const items = pickable().filter((i) => selected.has(i.id));
    selectionBar.hidden = false;
    if (items.length === 0) {
      const shown = listed();
      if (shown === null || shown.length === 0) {
        selectionBar.hidden = true;
        return;
      }
      selectionBar.append(el("span", "muted", t("explorer.shown", { length: shown.length })));
      /*
       * What the list is drawn from, said beside its count. It was said only under Filters, which opens
       * when a filter is on, so "501 shown" read as the whole of a store holding 13,474 (2026-09-30).
       */
      const held = options.claimsHeld?.() ?? null;
      const loaded = options.items().filter((item) => item.kind === "claim").length;
      if (held !== null && held > loaded && query.trim() === "") {
        selectionBar.append(el("span", "kx-held muted",
          t("explorer.theClaimsHereAreThe", { loaded, toLocaleString: held.toLocaleString() }) +
            (options.searchByMeaning ? t("explorer.searchingByMeaningReachesAll") : "")));
      }
      selectionBar.append(button(t("explorer.selectAllShown"), () => {
        for (const item of shown) selected.add(item.id);
        render();
      }, "kx-secondary"));
      return;
    }
    selectionBar.append(el("span", "kx-selected", describeSelection(items)));
    for (const format of ["markdown", "json", "csv"] as ExportFormat[]) {
      selectionBar.append(button(t("explorer.export", { format }), () => download(items, format), "kx-secondary"));
    }
    /*
     * Summarising spends something, so it is a button rather than something that happens on select,
     * and only for claims — an artifact has no statement to summarise and including it would make the
     * count on the summary wrong.
     */
    const claims = items.filter((i) => i.kind === "claim");
    if (options.summarise && claims.length > 1) {
      const ask = button(t("explorer.summarise", { length: claims.length }), () => {
        ask.disabled = true;
        ask.textContent = t("explorer.summarising");
        void options.summarise!(claims.map((i) => i.id))
          .then((found) => {
            summary = found.summary === null
              ? { text: "", because: found.because }
              : { text: found.summary, because: found.because };
            render();
          })
          .catch((error: unknown) => {
            options.announce(error instanceof Error ? error.message : "That could not be summarised.", true);
            ask.disabled = false;
            ask.textContent = t("explorer.summarise", { length: claims.length });
          });
      }, "kx-secondary");
      selectionBar.append(ask);
    }
    selectionBar.append(button(t("explorer.clear"), () => { selected = new Set(); summary = null; render(); }, "kx-secondary"));

    if (summary !== null) {
      const box = el("div", "kx-summary");
      if (summary.text !== "") box.append(el("p", "kx-summary-text", summary.text));
      // The provenance travels with it: which model, over how many, and how many of the asked-for
      // ids were not found. A summary whose author and coverage are unstated is exactly the kind of
      // unsourced claim this product exists to refuse.
      box.append(el("p", "kx-meaning-note muted", summary.because));
      selectionBar.append(box);
    }
  }

  /**
   * Hand the reader a file.
   *
   * A blob and an object URL rather than a data: URL, because an export of a large selection exceeds
   * what a URL can carry. Revoked on the next turn of the event loop so the document does not hold
   * the whole export alive after the click.
   */
  function download(items: readonly ExplorerItem[], format: ExportFormat): void {
    const types: Record<ExportFormat, string> = {
      markdown: "text/markdown", json: "application/json", csv: "text/csv",
    };
    const extension: Record<ExportFormat, string> = { markdown: "md", json: "json", csv: "csv" };
    const blob = new Blob([exportItems(items, format)], { type: `${types[format]};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const link = el("a");
    link.href = url;
    link.download = `imbra-selection-${new Date().toISOString().slice(0, 10)}.${extension[format]}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    options.announce(`${items.length} item${items.length === 1 ? "" : "s"} exported as ${format}.`);
  }

  function render(): void {
    // The one gate every late reply passes through: a promise that resolves after teardown would
    // otherwise rebuild the tree and remount a data view into DOM that has already been discarded.
    if (torn) return;
    renderTabs();
    renderFacets();
    if (view === "source") renderSource();
    else if (view === "content") renderContent();
    else if (view === "time") renderTime();
    else if (view === "timeline") renderTimeline();
    else if (view === "topics") renderTopics();
    else if (view === "links") renderLinks();
    else if (view === "people") renderPeople();
    else renderConversations();
    renderCurve();
    renderMeaning();
    renderDetail();
    renderSelection();
  }

  render();

  return {
    refresh: render,
    reveal(path: string): boolean {
      const name = path.split("/").pop() ?? path;
      const all = options.items();
      // The whole path first; a bare file name only when that is all anybody has, as the graph can be.
      const item = all.find((candidate) => candidate.sourcePath === path) ??
        all.find((candidate) => candidate.sourcePath !== null && (candidate.sourcePath.endsWith(`/${path}`) || (!path.includes("/") && candidate.sourcePath.endsWith(`/${name}`))));
      if (!item || item.sourcePath === null) return false;
      view = "source";
      // A filter that hides it would make the reveal look broken, so it is lifted for this.
      if (!visible().some((candidate) => candidate.id === item.id)) {
        query = "";
        for (const field of Object.keys(chosen) as FacetField[]) chosen[field].clear();
      }
      // Every folder on the way down, which covers the collapsed rows too: a collapsed row carries the
      // path of the deepest folder it stands for, and that is one of these.
      // The tree's own segments, so a chat's file opens under "From chats" where the tree draws it.
      const segments = sourceSegments(item.sourcePath);
      for (let i = 1; i <= segments.length; i += 1) open.add(segments.slice(0, i).join("/"));
      focused = item.id;
      render();
      detail.scrollIntoView?.({ block: "nearest" });
      return true;
    },
    destroy(): void {
      // A video left playing in a detached pane keeps decoding and making sound.
      torn = true;
      detailSash.destroy();
      relationship?.view.destroy(); relationship = null;
      if (meaningTimer !== null) { clearTimeout(meaningTimer); meaningTimer = null; }
      dataView?.destroy();
      dataView = null;
      curveObserver?.disconnect();
      curveObserver = null;
      root.removeEventListener("dragenter", onDragEnter);
      root.removeEventListener("dragover", onDragOver);
      root.removeEventListener("dragleave", onDragLeave);
      root.removeEventListener("drop", onDrop);
      root.replaceChildren();
    },
  };
}
