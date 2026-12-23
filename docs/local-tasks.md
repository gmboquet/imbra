# Local tasks

Open the local launcher, select **Chat**, then choose **Local tasks** or
send `/workspace`. The same controls are in **Settings**.
The static demo and a text gateway without the workspace service do not
provide these controls.

## Approve a working folder

Choose **Choose and allow** and select a dedicated folder you own. If you
entered a task first, granting access also starts that task. The folder
applies to local task requests across chats in this tab. It stays connected
through page reloads until you disconnect or restart the launcher.
Local tasks use the selected chat model and do not prompt at each step.
Ordinary chat messages do not include the working folder.

**Disconnect** stops new access and cancels remaining steps. Completed
changes stay in place. Reconnect the same folder to view its task history.
Use **Stop** to cancel a particular task. A model call or training process
may finish before cancellation takes effect.

Keep secrets and unrelated files elsewhere. Use relative paths. The host
rejects hidden entries, symbolic links, shared file inodes, executable
files, parent paths and certain sensitive names. Each file is limited to
8 MiB. Use UTF-8 text. Writes support common text, Markdown, JSON, JSONL,
CSV, TSV, HTML, XML, log, reStructuredText, YAML, TeX, TOML and GeoJSON
files. New files never replace existing files. Edit and append update an
existing file. Keep backups of important work.

## Ask for work

Send one line at a time in Chat or the task box. An English request such as
“Write a summary of notes.txt to findings.md” reads a named source, sends
the text to your local model and saves its response. Open **Show details**
for paths, counts, metrics and previews. The task history is separate from
ordinary messages. Model-generated text cannot submit another command.

| Goal | Example |
| --- | --- |
| See files | `/list` |
| Create a note | `/write notes.txt The instrument measures pressure.` |
| Read a note or ask about it | `/read notes.txt What does the instrument measure?` |
| Append text | `/append notes.txt More readings are expected.` |
| Ask the model to revise a file | `/edit notes.txt Fix spelling and use short sentences.` |
| Add an installed model | `/models` then **Add model**, or `Add model local-model:latest` with your installed tag |
| Select a registered model | **Settings** |
| Index documents | `/ingest notes.txt observations.csv` |
| Search the knowledge store | `/search pressure` |
| Rebuild the folder's graph | `Update the knowledge graph` |
| Add an explicit relation | `/graph Sensor A \| measures \| pressure` |
| Train locally | `/train pairs.jsonl model.json` |
| Fine-tune a cached base | `/sft pairs.jsonl SmolLM2-135M tuned.json` |
| Query the tuned model | `/predict tuned.json What color is snow?` |
| Export reviewed training examples | `/export capture traces.jsonl` |
| Operate an isolated HTML form | `/computer form.html Check Ready` |
| Request a separate Agent S session | `/desktop TextEdit Type "Sensor" in the blank document` |

Adding a model registers a locally installed, compatible model from the
local catalog. It does not download weights. Models are loaded as needed
and can occupy memory until the launcher stops. Image support requires
a compatible vision projector. Use a vision model for Agent S.
See [training and SFT](training.md) for data formats, hardware limits and
trace permissions, and [computer control](computer.md) for supported apps
and the one-time desktop approval.

## Run experiments and keep agents working

In the unified app, ask Chat to run an RSI experiment or send `/rsi`.
Review the fresh collection, SFT and held-out evaluation job in **Research**.
This job uses the installed training model and keeps its own private run
directory. A folder agent cannot start it or replace it with a practice run.

A named agent can run up to 20 steps. Separate commands with `&&`.
With a report in your approved folder, ask the selected model to summarize
the results, then index the summary. Choose unused names for new files.

```text
/agent study /write {"path":"findings.md","source":"report.json","prompt":"Summarize the evaluation metrics and limitations."} && /ingest findings.md
```

The launcher runs the queue in the background, including when you close
the tab. The private journal records completed steps. After a stop, error
or launcher restart, reconnect the folder, inspect the last outputs and
choose **Resume** on the named agent. The next unfinished step is retried
from its beginning. An interrupted step may have created files already.
Desktop control and model registration cannot run as agent steps.

## Knowledge and custom tools

Index up to 48 files in `knowledge/store.json`. Search returns matching
passages. The graph in `knowledge/graph.json` connects documents to their
opening passages and includes explicit facts. Reindex a changed source.
These files stay in the working folder.

Create a tool, register its definition, then call it directly or let a
text-only model choose among registered tools.

```text
/create_tool counter word_count
/register_tool counter
/use_tool counter @notes.txt
/create_tool classify Return only the topic of this passage. {input}
/register_tool classify
/list_tools
/wrap
/call {"input":"Count the words","text":"one two three"}
```

Tools support word counts, CSV statistics (`csv_stats`) and prompts.
Registration saves a snapshot. A changed definition requires registration
again. The wrapper uses a constrained choice among registered names, then
the host dispatches the selected operation. The wrapper applies to the
selected model in this folder. It never runs generated code.

## Separate gateway host

The following features apply only to the example gateway in the source release.

`/rsi` runs the synthetic sensor example from collection through evaluation,
including 32 practice decisions, eight training epochs and 16 held-out
cases. The output in a new subfolder of `runs/` includes a model, the
recorded decisions and evidence, and `report.json`. Open the report in
**Research → Open… → RSI experiments…**. The manually launched jobs in
Research keep their own controls.

If the operator has supplied a saved practice collection, `/rsi saved`
replays it with and without earlier feedback. To run your own practice
decisions, use `/rsi choices.jsonl` with one to 200 rows like this one.

```json
{"prompt":"Select an estimator robust to one outlier.","allowed":["mean","median"],"target":"median"}
```

The model sees the prompt and allowed actions before the host scores its
choice. The feedback pass includes up to three earlier scores and reference
actions. These are exposed teaching decisions. They measure action selection
on the supplied prompts and cannot establish independent scientific gains.
The host does not execute arbitrary programs from the selected folder.
The [RSI guide](rsi.md) covers integrating other trusted experiment drivers.

### Local host integration

A trusted launcher starts a local model service on loopback port 8732 and
the research host on 8733. Its health response advertises the local chat
service, installed model names and the `operations` capability. Both
processes share a fresh, random `IMBRA_WORK_KEY` kept outside browser storage.
The [model bridge](../tools/workspace_models.mjs) handles the authenticated
internal completion endpoint. Its caller supplies the offline model runtime,
the installed model directory and an engine loader.

For an existing compatible service, use the [RSI host](rsi.md) with
`--tasks /path/to/private-journal` and `--desktop`. By default the host
opens the macOS folder chooser. On other POSIX systems the operator can
supply `--workspace /path/to/approved-folder` at startup. Keep the journal
and job definitions outside the working folder. These options require the
local model service and the same session key. A plain static web server
does not provide file access.
