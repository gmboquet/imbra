/**
 * The people, where somebody looks for them.
 *
 * The Team panel listed six agents under "Workers" and no people at all, because the section it
 * fills comes from the workspace service — which a personal install does not run. Meanwhile the
 * daemon had a person in it and the only place she appeared was the Library's index, which is not
 * where anybody goes looking for a colleague.
 *
 * This is a view, not a second store: everything shown comes from `/v1/people` and the same voice
 * routes the Library uses. Adding a person here and finding her there are the same record.
 */

import { t } from "./i18n.js";
import { iconButton } from "./icons.js";
export class TeamPeopleError extends Error {}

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

export interface TeamPerson {
  revision?: string;
  personId: string;
  displayName: string;
  aliases: string[];
  handles: string[];
  voiceprintId: string | null;
  notes: string | null;
}

export interface VoiceSampleSet {
  verified?: boolean;
  enrolledFrom?: number;
  samples: { index: number; audioPath: string; startMs: number; endMs: number }[];
  because: string;
}

export interface TeamPeopleOptions {
  list: () => Promise<TeamPerson[]>;
  add: (input: { personId?: string; expectedRevision?: string; displayName: string; aliases?: string[]; handles?: string[]; notes?: string }) => Promise<unknown>;
  merge: (fromId: string, intoId: string) => Promise<unknown>;
  forget: (personId: string, expectedRevision?: string) => Promise<unknown>;
  voiceSamples: (personId: string) => Promise<VoiceSampleSet>;
  clipUrl: (audioPath: string, startMs: number, endMs: number) => string | null;
  verifyVoice: (personId: string, isThem: boolean) => Promise<{ because: string }>;
  /** How many things in the index point at this person, so a row is not just a name. */
  mentions?: (personId: string) => number;
  announce: (message: string, isError?: boolean) => void;
}

export interface TeamPeopleHandle {
  refresh(): void;
}

export function mountTeamPeople(root: HTMLElement, options: TeamPeopleOptions): TeamPeopleHandle {
  root.classList.add("team-people");
  let people: TeamPerson[] = [];
  let expanded: string | null = null;
  let voices = new Map<string, VoiceSampleSet>();
  let loaded = false;
  let failed = false;
  let loadGeneration = 0;
  let editingId: string | null = null, editingRevision: string | undefined;
  let saving = false;

  const list = el("div", "team-people-list");
  const adder = el("form", "team-people-add"); adder.hidden = true;
  const name = el("input", "team-people-name");
  name.type = "text";
  name.placeholder = t("team.somebodySName");
  name.setAttribute("aria-label", t("team.nameOfThePersonTo"));
  const submit = el("button", "", t("team.addPerson")) as HTMLButtonElement;
  submit.type = "submit";
  name.required = true;
  const details = el("details", "team-person-fields"); details.append(el("summary", "", t("team.aliasesHandlesAndNotes")));
  const fields = el("div", "team-person-field-grid"); details.append(fields);
  const field = (label: string, rows: number): HTMLTextAreaElement => {
    const wrapper = el("label", "", label), input = el("textarea"); input.rows = rows; input.setAttribute("aria-label", label); wrapper.append(input); fields.append(wrapper); return input;
  };
  const aliases = field(t("team.aliasesOnePerLine"), 1), handles = field(t("team.handlesOnePerLine"), 1), notes = field(t("team.notes"), 2);
  const fitFields = () => { for (const input of [aliases, handles, notes]) input.rows = Math.min(4, Math.max(input === notes ? 2 : 1, input.value.split("\n").length)); };
  for (const input of [aliases, handles, notes]) input.addEventListener("input", fitFields);
  const editorSignature=()=>JSON.stringify([name.value,aliases.value,handles.value,notes.value]);let editorBaseline=editorSignature();
  const status = el("p", "muted"); status.setAttribute("role", "status");
  const resetEditor = () => { editingId = null; editingRevision = undefined; name.value = ""; aliases.value = ""; handles.value = ""; notes.value = ""; submit.textContent = t("team.addPerson"); cancel.hidden = true; status.textContent = ""; name.setAttribute("aria-label", t("team.nameOfThePersonTo")); editorBaseline=editorSignature(); fitFields(); adder.hidden = true; details.open = false; };
  const cancel = button(t("team.cancel"), () => { if (!saving) { resetEditor(); add.focus(); } }, "secondary"); cancel.hidden = true;
  adder.addEventListener("input", () => { cancel.hidden = false; });
  const nameLabel = el("label", "", t("team.personName")); nameLabel.append(name);
  const actions = el("div", "entity-actions"); actions.append(submit, cancel);
  adder.append(nameLabel, details, status, actions);
  const lines = (value: string) => [...new Set(value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
  adder.addEventListener("submit", event => {
    event.preventDefault();
    const given = name.value.trim(), personId = editingId;
    if (saving) return;
    if (!given) { status.textContent = t("team.enterANameForThis"); name.focus(); options.announce(status.textContent, true); return; }
    saving = true; submit.disabled = true; cancel.disabled = true; status.textContent = t("team.savingPerson");
    for (const field of [name, aliases, handles, notes]) field.disabled = true;
    void options.add({ ...(personId ? { personId, expectedRevision: editingRevision! } : {}), displayName: given, aliases: lines(aliases.value), handles: lines(handles.value), notes: notes.value.trim() })
      .then(() => { resetEditor(); add.focus(); options.announce(`${given} ${personId ? "updated" : "added"}.`); return load(); })
      .catch(error => { status.textContent = t("team.yourChangesAreKeptIf", { value: error instanceof Error ? error.message : t("team.thatPersonCouldNotBe") }); options.announce(status.textContent, true); })
      .finally(() => { saving = false; submit.disabled = false; cancel.disabled = false; for (const field of [name, aliases, handles, notes]) field.disabled = false; });
  });

  const refresh = iconButton("refresh", t("team.refreshPeople"), () => { if (!saving) void load(); });
  const add = button(t("team.addPerson"), () => {
    if (saving) return;
    adder.hidden = false;
    if (editingId !== null || editorSignature() !== editorBaseline) { cancel.hidden = false; status.textContent = t("team.yourCurrentEditIsKept"); }
    else { cancel.hidden = false; status.textContent = ""; }
    adder.scrollIntoView({ block: "nearest" }); name.focus({ preventScroll: true });
  });
  const toolbar = el("div", "team-people-toolbar"); toolbar.append(add, refresh);
  root.append(toolbar, adder, list);

  async function load(): Promise<void> {
    const current = ++loadGeneration;
    try {
      const next = await options.list();
      if (current !== loadGeneration) return;
      people = next;
      loaded = true;
      failed = false;
    } catch {
      if (current !== loadGeneration) return;
      failed = true;
      loaded = true;
    }
    render();
    /*
     * Fetch each enrolled voice's state, rather than waiting for somebody to expand the row.
     *
     * The row says whether a voice has been checked, and that line cannot be written without
     * asking — so leaving the fetch until expansion left every row reading "Checking the enrolled
     * voice…" permanently. Cheap: this reads the samples' spans, not the audio, and the clips are
     * only cut when a player is actually played.
     */
    await Promise.all(people
      .filter((person) => person.voiceprintId !== null && !voices.has(person.personId))
      .map((person) => options.voiceSamples(person.personId)
        .then((found) => { voices.set(person.personId, found); })
        .catch(() => { voices.set(person.personId, { samples: [], because: "The enrolled voice could not be read." }); })));
    if (current === loadGeneration) render();
  }

  function voiceLine(person: TeamPerson): HTMLElement | null {
    const held = voices.get(person.personId);
    /*
     * Nothing, for a voice nobody enrolled. Every card said "No voice enrolled. Recognising them across
     * recordings needs one" about a thing nothing in the app offers to do (2026-10-01); most people in a
     * diary are never enrolled, and the system works fine for them.
     */
    if (person.voiceprintId === null) return null;
    if (!held) return el("small", "muted", t("team.checkingTheEnrolledVoice"));
    const line = el("small", held.verified ? "team-voice ok" : "team-voice");
    line.textContent = held.verified
      ? ((held.enrolledFrom ?? 1) === 1 ? t("team.voiceConfirmedByEarFrom", { value: held.enrolledFrom ?? held.samples.length }) : t("team.voiceConfirmedByEarFrom2", { value: held.enrolledFrom ?? held.samples.length }))
      : t("team.voiceEnrolledButNeverChecked");
    return line;
  }

  function verifier(person: TeamPerson): HTMLElement {
    const box = el("div", "team-voice-check");
    const held = voices.get(person.personId);
    if (!held) {
      // Normally already loaded by `load`; this covers a voice enrolled since the panel opened.
      void options.voiceSamples(person.personId)
        .then((found) => { voices.set(person.personId, found); render(); })
        .catch(() => { voices.set(person.personId, { samples: [], because: "The enrolled voice could not be read." }); render(); });
      box.append(el("p", "muted", t("team.loadingTheSamples")));
      return box;
    }
    if (held.samples.length === 0) {
      box.append(el("p", "muted", held.because));
      return box;
    }
    box.append(el("p", "muted", t("team.listenThenSayWhetherThis", { displayName: person.displayName })));
    for (const sample of held.samples) {
      const href = options.clipUrl(sample.audioPath, sample.startMs, sample.endMs);
      if (href === null) continue;
      const row = el("div", "team-voice-sample");
      const player = document.createElement("audio");
      player.controls = true;
      // Cut on demand: opening the Team panel must not slice every clip for everybody.
      player.preload = "none";
      player.src = href;
      row.append(player, el("small", "muted", `${sample.audioPath.split("/").pop() ?? ""} · ${(sample.startMs / 1000).toFixed(1)}–${(sample.endMs / 1000).toFixed(1)}s`));
      box.append(row);
    }
    const answers = el("div", "team-voice-answers");
    const decide = (isThem: boolean): void => {
      void options.verifyVoice(person.personId, isThem)
        .then((result) => {
          voices.delete(person.personId);
          options.announce(result.because);
          return load();
        })
        .catch(() => options.announce("That could not be recorded.", true));
    };
    const no = button(t("team.noSomebodyElse"), () => decide(false), "secondary");
    // Rejecting deletes the enrolment rather than flagging it, and should not look like the other one.
    no.dataset["destructive"] = "true";
    no.title = t("team.theVoiceprintIsDroppedSo");
    answers.append(button(t("team.yesThatIs", { displayName: person.displayName }), () => decide(true), "secondary"), no);
    box.append(answers);
    return box;
  }

  function render(): void {
    list.replaceChildren();
    if (!loaded) {
      list.append(el("p", "muted", t("team.lookingForPeople")));
      return;
    }
    if (failed) {
      list.append(el("p", "muted", t("team.peopleCouldNotBeRefreshed")), button(t("team.retryPeople"), () => void load(), "secondary"));
      if (!people.length) return;
    }
    if (people.length === 0) {
      /*
       * An empty list is the ordinary first state, so it says what fills it rather than reading as a
       * broken panel — and says it truly. It used to promise that people appear "when a name recurs or
       * a voice is recognised"; nothing creates a person on its own. A recording's speakers are
       * anonymous clusters, matched only against voices already enrolled to somebody.
       */
      // Only what the section's own line above does not say: found on 2026-09-29, the rest repeated it.
      list.append(el("p", "muted", t("team.nobodyYetPeopleAppearHere")));
      return;
    }

    for (const person of people) {
      const card = el("article", "team-person");
      const head = el("div", "team-person-head");
      const title = el("div", "team-person-title");
      title.append(el("strong", "", person.displayName));
      const known = [...person.aliases, ...person.handles];
      if (known.length > 0) title.append(el("small", "muted", t("team.also", { join: known.join(", ") })));
      const count = options.mentions?.(person.personId);
      // Only when something actually points at them; "0 mentions" on a new person reads as a failure.
      if (count !== undefined && count > 0) {
        title.append(el("small", "muted", count === 1 ? t("team.text1ThingRefersToThem") : t("team.thingsReferToThem", { count })));
      }
      head.append(title);

      const controls = el("div", "team-person-controls");
      controls.append(button(t("team.edit2"), () => {
        if (saving) return;
        if(!person.revision){status.textContent=t("team.refreshPeopleFromAnUpdated");return;}
        if(editorSignature()!==editorBaseline){adder.hidden=false;cancel.hidden=false;status.textContent=t("team.yourCurrentChangesAreKept2");adder.scrollIntoView({block:"nearest"});name.focus({preventScroll:true});return;}
        adder.hidden = false; editingId = person.personId; editingRevision = person.revision; name.value = person.displayName; aliases.value = person.aliases.join("\n"); handles.value = person.handles.join("\n"); notes.value = person.notes ?? "";
        fitFields(); editorBaseline=editorSignature(); submit.textContent = t("team.savePerson"); cancel.hidden = false; details.open = true; status.textContent = t("team.editing", { displayName: person.displayName }); name.setAttribute("aria-label", t("team.personName")); adder.scrollIntoView({block:"nearest"}); name.focus({preventScroll:true});
      }, "secondary"));
      if (person.voiceprintId !== null) {
        const open = expanded === person.personId;
        controls.append(button(open ? t("team.hideVoice") : t("team.checkVoice"), () => {
          expanded = open ? null : person.personId;
          render();
        }, "secondary"));
      }
      controls.append(button(t("team.forget"), () => {
        if(!person.revision){options.announce("Refresh People from an updated workspace before forgetting this person.",true);return;}
        // Asked first, like removing a connection: one click forgot a person with no way back, and a
        // control that destroys on a single press beside "Edit" is a press waiting to happen.
        const confirmation = el("div", "person-forget-confirm");
        confirmation.append(
          el("p", "", t("team.forgetConfirm", { name: person.displayName })),
          el("p", "muted", t("team.forgetKeeps")),
          button(t("team.forgetPerson"), () => {
            void options.forget(person.personId, person.revision!)
              .then(() => { options.announce(`${person.displayName} forgotten.`); return load(); })
              .catch(() => options.announce("That person could not be forgotten.", true));
          }, "secondary"),
          button(t("team.cancel"), () => render(), "secondary"),
        );
        controls.replaceChildren(confirmation);
      }, "secondary"));
      head.append(controls);
      const voice = voiceLine(person);
      card.append(head, ...(voice ? [voice] : []));
      if (person.notes) { const note = el("details"); note.append(el("summary", "", t("team.notes")), el("p", "", person.notes)); card.append(note); }

      if (expanded === person.personId) card.append(verifier(person));

      /*
       * Merge, offered per person rather than as a separate screen.
       *
       * "Ana", "Ana R." and "@ana" reliably become three people, and collapsing them is the
       * commonest thing anybody does here — so it is one control on the row, not a workflow.
       */
      if (people.length > 1) {
        const mergeRow = el("div", "team-merge");
        const into = el("select", "") as HTMLSelectElement;
        into.setAttribute("aria-label", t("team.mergeIntoSomeoneElse", { displayName: person.displayName }));
        into.append(el("option", "", t("team.mergeInto")));
        for (const other of people) {
          if (other.personId === person.personId) continue;
          const option = el("option", "", other.displayName) as HTMLOptionElement;
          option.value = other.personId;
          into.append(option);
        }
        /*
         * Asked first, as forgetting is. A merge leaves the absorbed person as a pointer to the other and
         * nothing here parts them again, and the list merged on the one choice, which a stray arrow key on
         * a focused list can make (2026-10-01).
         */
        into.addEventListener("change", () => {
          const target = into.value;
          if (target === "") return;
          const names = { from: person.displayName, into: people.find((other) => other.personId === target)?.displayName ?? target };
          const confirmation = el("div", "person-forget-confirm");
          confirmation.append(
            el("p", "", t("team.mergeConfirm", names)),
            el("p", "muted", t("team.mergeKeeps", names)),
            button(t("team.mergePerson"), () => {
              void options.merge(person.personId, target)
                .then(() => { options.announce(`${person.displayName} merged.`); return load(); })
                .catch(() => options.announce("They could not be merged.", true));
            }, "secondary"),
            button(t("team.cancel"), () => render(), "secondary"),
          );
          mergeRow.replaceChildren(confirmation);
        });
        mergeRow.append(into);
        card.append(mergeRow);
      }
      list.append(card);
    }
  }

  render();
  void load();
  return { refresh: () => void load() };
}
