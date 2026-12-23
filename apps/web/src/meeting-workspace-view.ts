import type { MeetingDetail, MeetingPolicy, MeetingPerson, MeetingSpeaker, WorkspacePolicy } from "@imbra/client-contracts";
import { MeetingGateway } from "./meeting-gateway.js";
import { meetingFilename, type MeetingDraft } from "./meeting-capture.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import { dateIn, t } from "./i18n.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
const clock = (ms: number) => `${Math.floor(ms / 60_000).toString().padStart(2, "0")}:${Math.floor(ms / 1000 % 60).toString().padStart(2, "0")}`;
const speakerLabel = (speaker: MeetingSpeaker | undefined) => speaker?.name ?? (speaker ? t("library.speaker", { replace: speaker.id.replace(/^speaker[:_-]?/i, "") }) : t("library.speakerNotIdentified"));
const button = (text: string, action: () => void, cls = "secondary") => {
  const node = el("button", text, cls); node.type = "button"; node.addEventListener("click", action); return node;
};
export const meetingTranscript = (meeting: MeetingDetail) => meeting.segments.map(segment => {
  const speaker = meeting.speakers.find(speaker => speaker.id === segment.speaker);
  return `${clock(segment.start_ms)} · ${speakerLabel(speaker)}\n${segment.text}`;
}).join("\n\n");

/** Durable meeting review shares the workspace connection; local microphone capture stays independent. */
export function mountMeetingWorkspace(root: HTMLElement, onChange: () => void, onTranscript: (draft: string, text: string) => void) {
  let gateway: MeetingGateway | null = null, policy: MeetingPolicy | null = null, access: WorkspacePolicy | null = null;
  let generation = 0, inspection = 0, busy = false, selected: MeetingDetail | null = null, localDraft: string | null = null, people: MeetingPerson[] = [];
  let request: AbortController | null = null, poll: ReturnType<typeof setTimeout> | null = null, audioURL: string | null = null;
  let pollFailures = 0;
  const status = el("p", "", "meeting-status"); status.setAttribute("role", "status");
  const error = el("p", "", "meeting-error"); error.setAttribute("role", "alert");
  const history = el("details"); history.append(el("summary", t("library.workspaceMeetings")));
  const historyList = el("div", "", "meeting-history");
  const refresh = button(t("library.refreshSavedMeetings"), () => void loadHistory());
  history.append(refresh, historyList);
  const detail = el("section", "", "meeting-workspace-detail"); detail.setAttribute("aria-label", t("library.savedMeetingTranscriptAndPeople"));
  const profiles = el("details"); profiles.append(el("summary", t("library.peopleAcrossMeetings")));
  const profileList = el("div", "", "meeting-history"), profileDetail = el("section", "", "meeting-person-profile"); profileDetail.hidden = true;
  profiles.append(profileList, profileDetail);
  root.className = "meeting-workspace"; root.hidden = true; root.append(status, error, history, profiles, detail);
  const report = (failure: unknown) => { error.textContent = failure instanceof Error ? failure.message : t("library.thisMeetingRequestCouldNot"); };
  const clearAudio = () => { if (audioURL) URL.revokeObjectURL(audioURL); audioURL = null; };
  const canEdit = () => !!access?.can_manage;

  async function mutate(action: (client: MeetingGateway, meeting: MeetingDetail, signal: AbortSignal) => Promise<MeetingDetail>) {
    if (!gateway || !selected || busy) return;
    busy = true; inspection++; error.textContent = ""; const current = generation, client = gateway, meeting = selected;
    request = new AbortController(); renderDetail();
    try { const result = await action(client, meeting, request.signal); if (generation === current) { selected = result; renderDetail(); } }
    catch (failure) { if (generation === current) report(failure); }
    finally { if (generation === current) { busy = false; renderDetail(); } }
  }
  function schedulePoll() {
    if (poll) clearTimeout(poll); poll = null;
    if (selected?.state !== "processing" || !gateway) return;
    poll = setTimeout(() => { void inspect(selected!.id, false); }, Math.min(30_000, 3000 * 2 ** pollFailures));
  }
  async function inspect(id: string, focus = true) {
    if (!gateway || busy) return;
    const current = generation, client = gateway, ticket = ++inspection;
    try {
      const result = await client.read(id);
      if (generation !== current || inspection !== ticket || (!focus && selected?.id !== id)) return;
      if (focus && selected?.id !== id) { localDraft = null; clearAudio(); }
      selected = result; pollFailures = 0; error.textContent = "";
      status.textContent = result.state === "transcribed" ? t("library.transcriptReadyOriginalAudioSaved") : result.state === "processing" ? t("library.transcribingInTheWorkspaceYou3") : t("library.originalAudioSavedInThe");
      renderDetail(); schedulePoll();
      if (result.state === "transcribed" && localDraft) onTranscript(localDraft, meetingTranscript(result));
      if (focus) detail.scrollIntoView({ block: "nearest" });
    } catch (failure) { if (generation === current && inspection === ticket) { report(failure); if (!focus) { pollFailures++; schedulePoll(); } } }
  }
  async function loadHistory(after: string | null = null) {
    if (!gateway) return; const current = generation, client = gateway; refresh.disabled = true;
    try {
      const result = await client.list(after); if (generation !== current) return;
      if (!after) historyList.replaceChildren();
      historyList.querySelector(".meeting-more")?.remove();
      for (const meeting of result.items) historyList.append(button(`${meeting.title} · ${dateIn(meeting.started_at)} · ${meeting.state}`, () => { if (!busy) void inspect(meeting.id); }, "meeting-history-row"));
      if (!result.items.length && !after) historyList.append(el("p", t("library.meetingsSavedToThisWorkspace"), "muted"));
      if (result.next) historyList.append(button(t("library.moreMeetings"), () => void loadHistory(result.next), "secondary meeting-more"));
    } catch (failure) { if (generation === current) report(failure); }
    finally { if (generation === current) refresh.disabled = false; }
  }
  async function loadPeople(after: string | null = null) {
    if (!gateway) return; const current = generation, client = gateway;
    try {
      const page = await client.people(after); if (generation !== current) return;
      if (!after) { people = []; profileList.replaceChildren(); }
      people.push(...page.items); profileList.querySelector(".meeting-more")?.remove();
      for (const person of page.items) profileList.append(button(person.name, () => void openPerson(person.id), "meeting-history-row"));
      if (!people.length) profileList.append(el("p", t("library.confirmAPersonSName"), "muted"));
      if (page.next) profileList.append(button(t("library.morePeople"), () => void loadPeople(page.next), "secondary meeting-more"));
    } catch (failure) { if (generation === current) report(failure); }
  }
  let personTicket = 0;
  async function openPerson(id: string, after = "", snapshot: string | null = null) {
    if (!gateway) return; const current = generation, client = gateway, ticket = ++personTicket;
    try {
      const page = await client.person(id, after, snapshot); if (generation !== current || personTicket !== ticket) return;
      profileDetail.hidden = false;
      if (!after) profileDetail.replaceChildren(el("h4", page.person.name), el("p", t("library.meetingsAndActivitiesLinkedThrough"), "muted"));
      profileDetail.querySelector(".meeting-more")?.remove();
      for (const item of page.items) {
        const row = el("div", "", "meeting-activity"); row.append(button(item.meeting.title, () => void inspect(item.meeting.id)), el("span", dateIn(item.meeting.started_at), "muted"));
        for (const activity of item.activities) row.append(el("p", `${activity.kind} · ${activity.status} · ${activity.text}`));
        if (!item.activities.length) row.append(el("p", t("library.participationRecordedNoAttributedActivities"), "muted"));
        profileDetail.append(row);
      }
      if (page.next) profileDetail.append(button(t("library.moreMeetingsForThisPerson"), () => void openPerson(id, page.next!, page.snapshot), "secondary meeting-more"));
    } catch (failure) { if (generation === current) report(failure); }
  }
  function renderDetail() {
    const expanded = new Map([...detail.querySelectorAll<HTMLDetailsElement>("details")].map(node => [node.dataset["meetingSection"], node.open]));
    const section = (name: string, title: string, initial = false) => {
      const node = el("details"); node.dataset["meetingSection"] = name; node.open = expanded.get(name) ?? initial; node.append(el("summary", title)); return node;
    };
    detail.replaceChildren(); const meeting = selected;
    if (!meeting) return;
    detail.append(el("h4", meeting.title), el("p", `${clock(meeting.duration_ms)} · ${meeting.state === "processing" ? t("library.transcribingInTheWorkspaceYou2") : meeting.state}`, "meeting-status"));
    if (meeting.error) detail.append(el("p", meeting.error, "meeting-error"));
    if (meeting.state === "processing") {
      const cancel = button(t("library.cancelTranscription"), () => void mutate((client, current, signal) => client.cancel(current.id, {
        request: crypto.randomUUID(), expectedRevision: current.revision,
      }, signal)).then(schedulePoll)); cancel.disabled = busy || !canEdit(); detail.append(cancel);
    }
    if (["saved", "failed", "unavailable"].includes(meeting.state)) {
      const retry = button(meeting.state === "saved" ? t("library.createTranscript") : t("library.retryTranscription"), () => {
        void mutate((client, current, signal) => client.transcribe(current.id, { request: crypto.randomUUID(), expectedRevision: current.revision }, signal)).then(schedulePoll);
      }); retry.disabled = busy || !policy?.available || !canEdit() || !access?.can_dispatch; detail.append(retry);
    }
    const audio = el("audio"); audio.controls = true; audio.hidden = !audioURL; if (audioURL) audio.src = audioURL;
    const loadAudio = button(audioURL ? t("library.originalAudioLoaded") : t("library.loadOriginalAudio"), () => {
      if (!gateway || busy) return;
      const current = generation, client = gateway; loadAudio.disabled = true;
      void client.audio(meeting).then(blob => {
        if (generation !== current || selected?.id !== meeting.id) return;
        clearAudio(); audioURL = URL.createObjectURL(blob); renderDetail();
      }).catch(failure => { if (generation === current) report(failure); }).finally(() => { loadAudio.disabled = false; });
    }); loadAudio.disabled = busy || !!audioURL || meeting.audio.received_bytes !== meeting.audio.size_bytes;
    detail.append(loadAudio, audio);
    if (audioURL) { const download = el("a", t("library.downloadOriginalAudio")); download.href = audioURL; download.download = `${meeting.title.replaceAll("/", "_")}.${meeting.audio.media_type.includes("mp4") ? "m4a" : meeting.audio.media_type.includes("wav") ? "wav" : meeting.audio.media_type.includes("mpeg") ? "mp3" : meeting.audio.media_type.includes("flac") ? "flac" : meeting.audio.media_type.includes("ogg") ? "ogg" : "webm"}`; detail.append(download); }
    if (meeting.segments.length) {
      const speakers = section("people", t("library.people", { value: meeting.speakers.length || t("library.notIdentified") }));
      speakers.append(el("p", meeting.speakers.length ? t("library.similarVoicesAreSuggestedAcross") : t("library.thisTranscriptHasNoUsable"), "muted"));
      const readerDetails = section("reader", t("library.speechReaderDetails")); readerDetails.append(el("p", t("library.transcript", { value: meeting.model ?? t("library.notReported") })), el("p", t("library.voiceModel", { value: meeting.embedding_model ?? t("library.notReported") }))); speakers.append(readerDetails);
      for (const speaker of meeting.speakers) {
        const row = el("div", "", "meeting-speaker"); row.append(el("strong", speakerLabel(speaker)), el("span", speaker.match_state, "muted"));
        const choice = el("select"); choice.setAttribute("aria-label", t("library.personForSpeaker", { id: speaker.id }));
        const placeholder = el("option", t("library.chooseAPersonOrAdd")); placeholder.value = ""; choice.append(placeholder);
        const options = new Map(people.map(person => [person.id, person.name]));
        for (const known of meeting.speakers) if (known.person_id && known.name) options.set(known.person_id, known.name);
        for (const candidate of speaker.candidates) options.set(candidate.person_id, `${candidate.name} · possible voice match`);
        for (const [id, name] of options) { const option = el("option", name); option.value = id; choice.append(option); }
        choice.value = speaker.person_id ?? "";
        const name = el("input"); name.placeholder = t("library.newPersonSName"); name.maxLength = 256; name.setAttribute("aria-label", t("library.newNameForSpeaker", { id: speaker.id }));
        name.addEventListener("input", () => { if (name.value.trim()) choice.value = ""; });
        choice.addEventListener("change", () => { if (choice.value) name.value = ""; });
        const confirm = button(t("library.savePerson"), () => {
          if (!choice.value && !name.value.trim()) { error.textContent = t("library.chooseAnExistingPersonOr"); return; }
          void mutate((client, current, signal) => client.confirmSpeaker(current.id, { request: crypto.randomUUID(), expectedRevision: current.revision,
            speaker: speaker.id, personId: choice.value || null, name: choice.value ? null : name.value.trim() }, signal)).then(() => loadPeople());
        }); confirm.disabled = choice.disabled = name.disabled = busy || !canEdit(); row.append(choice, name, confirm);
        if (speaker.person_id) { const unlink = button(t("library.clearPerson"), () => void mutate((client, current, signal) => client.confirmSpeaker(current.id, {
          request: crypto.randomUUID(), expectedRevision: current.revision, speaker: speaker.id, personId: null, name: null,
        }, signal))); unlink.disabled = busy || !canEdit(); row.append(unlink); }
        speakers.append(row);
      }
      detail.append(speakers);
      const activities = section("activities", t("library.actionsAndDecisions", { length: meeting.activities.length }), meeting.activities.length > 0);
      if (!meeting.activities.length) activities.append(el("p", t("library.noActionsOrDecisionsWere"), "muted"));
      for (const activity of meeting.activities) {
        const card = el("div", "", "meeting-activity"); card.append(el("strong", activity.text), el("span", `${activity.kind} · ${activity.status}`, "muted"));
        const person = meeting.speakers.find(speaker => speaker.id === activity.speaker);
        if (person) card.append(el("p", t("library.spokenBy", { speakerLabel: speakerLabel(person) })));
        for (const id of activity.segment_ids) { const segment = meeting.segments.find(segment => segment.id === id); if (segment) card.append(button(t("library.sourceAt", { clock: clock(segment.start_ms) }), () => {
          const target = detail.querySelector<HTMLElement>(`[data-segment-id="${CSS.escape(id)}"]`); target?.scrollIntoView({ block: "nearest" }); target?.focus();
        }, "meeting-source")); }
        for (const [state, text] of [["confirmed", "Confirm"], ["dismissed", "Dismiss"]] as const) {
          if (activity.status === state) continue;
          const action = button(text, () => void mutate((client, current, signal) => client.confirmActivity(current.id, { request: crypto.randomUUID(), expectedRevision: current.revision, activity: activity.id, status: state }, signal)));
          action.disabled = busy || !canEdit(); card.append(action);
        }
        activities.append(card);
      }
      detail.append(activities);
      const transcript = section("transcript", (meeting.segments.length === 1 ? t("library.transcriptSegment", { length: meeting.segments.length }) : t("library.transcriptSegments", { length: meeting.segments.length })), true);
      for (const segment of meeting.segments) {
        const row = el("div", "", "meeting-segment"); row.tabIndex = -1; row.dataset["segmentId"] = segment.id;
        const speaker = meeting.speakers.find(speaker => speaker.id === segment.speaker);
        const seek = button(clock(segment.start_ms), () => { if (audioURL) { audio.currentTime = segment.start_ms / 1000; void audio.play().catch(report); } }); seek.disabled = !audioURL;
        row.append(seek, el("strong", speakerLabel(speaker)), el("p", segment.text)); transcript.append(row);
      }
      const exportText = button(t("library.downloadTranscript"), () => {
        const url = URL.createObjectURL(new Blob([`${meeting.title}\n\n${meetingTranscript(meeting)}`], { type: "text/plain" }));
        const link = el("a"); link.href = url; link.download = `${meeting.title.replaceAll("/", "_")}-transcript.txt`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }); transcript.append(exportText); detail.append(transcript);
    }
  }
  history.addEventListener("toggle", () => { if (history.open) void loadHistory(); });
  profiles.addEventListener("toggle", () => { if (profiles.open) void loadPeople(); });
  return {
    openMeeting: (id: string) => inspect(id),
    openPerson: (id: string) => { profiles.open = true; void openPerson(id).then(() => profileDetail.scrollIntoView({ block: "nearest" })); },
    connected: () => !!gateway,
    canSave: () => !!gateway && canEdit(),
    transcriber: () => ({ available: policy?.available === true && canEdit() && access?.can_dispatch === true,
      detail: policy && (!canEdit() || !access?.can_dispatch) ? "This workspace connection can review meetings but cannot start transcription." : policy?.detail ?? "Checking the workspace speech reader…" }),
    async save(draft: MeetingDraft) {
      if (!gateway || busy) throw new Error("Wait for the current meeting request to finish.");
      const current = generation, client = gateway; busy = true; inspection++; request = new AbortController(); error.textContent = ""; localDraft = draft.id;
      try {
        const saved = await client.saveFile(new File(draft.chunks, meetingFilename(draft), { type: draft.mimeType }), {
          request: draft.id, title: draft.title, startedAt: draft.startedAt, durationMs: Math.max(1, Math.round(draft.durationMs)), signal: request.signal,
          progress: progress => { if (generation === current) status.textContent = `${progress.phase === "saved" ? t("library.savedInWorkspace") : t("library.savingRecording")} · ${Math.round(progress.bytes / progress.total * 100)}%`; },
        });
        if (generation !== current) return;
        clearAudio(); selected = saved;
        if (policy?.available && access?.can_dispatch && selected.state !== "transcribed" && selected.state !== "processing") {
          const queued = await client.transcribe(selected.id, { request: `transcribe:${draft.id}`, expectedRevision: selected.revision }, request.signal);
          if (generation !== current) return; selected = queued;
        }
        if (generation !== current) return;
        status.textContent = selected.state === "processing" ? t("library.transcribingInTheWorkspaceYou") : t("library.recordingSavedInTheWorkspace");
        renderDetail(); schedulePoll(); void loadHistory();
      } finally { if (generation === current) { busy = false; renderDetail(); } }
    },
    setConnection(connection: WorkspaceGateway | null, nextAccess: WorkspacePolicy | null) {
      generation++; inspection++; request?.abort(); if (poll) clearTimeout(poll); pollFailures = 0; clearAudio(); selected = null; localDraft = null; people = []; policy = null; busy = false; access = nextAccess;
      const capabilities = nextAccess?.extensions["imbra.workspace:capabilities"];
      gateway = connection && Array.isArray(capabilities) && capabilities.includes("durable-meetings") ? new MeetingGateway(connection) : null;
      root.hidden = !gateway; detail.replaceChildren(); historyList.replaceChildren(); profileList.replaceChildren(); profileDetail.replaceChildren(); profileDetail.hidden = true; status.textContent = ""; error.textContent = "";
      if (gateway) {
        const current = generation, client = gateway;
        void client.policy().then(nextPolicy => {
          if (generation !== current) return; policy = nextPolicy; onChange(); void loadHistory(); void loadPeople();
        }).catch(failure => { if (generation === current) report(failure); });
      }
      onChange();
    },
  };
}
