# Recursive self-improvement experiments

The web and macOS workbenches compare local reports. An optional Python
host runs trusted collection, training and evaluation commands on a Mac or
Linux machine. The iOS client supports field observations. It does not run
training jobs.

For fresh model training in the unified app, see the [workbench guide](unified.md).
The remaining instructions cover the separate example host and data formats.
With the example launcher, choose [Local tasks](local-tasks.md)
and approve a working folder. Send `/rsi` for the uninterrupted example
or `/rsi saved` to replay a supplied teaching collection. For the manual
job controls, use the host below.

## Try a complete experiment

Use Python 3.11 or later. Run these commands from the source root after
[building or extracting the production web ZIP](../RELEASE.md). Use a fresh
directory for each run.

```sh
WORK=$(mktemp -d)
python3 tools/rsi_example.py setup --work "$WORK" --pause-after 1
python3 tools/rsi_host.py --web dist/0.2.1/Imbra-0.2.1-web.zip \
  --jobs "$WORK/jobs.json" --state "$WORK/state" --report "$WORK/report.json"
```

Open the address printed by the host. In Research, choose **Local RSI jobs**.
Confirm each action. The host unlocks each step when its inputs are ready.
Relaunch the host with the same directory to resume a paused experiment.

1. **Collect** records 32 synthetic sensor examples and the choice of mean
   or median. The reference value only appears after the decision.
2. **Train** fits a linear classifier. The example pauses after one epoch
   with exit code 75. Choose **Resume checkpoint** to finish all eight epochs.
3. **Evaluate** compares the learned selector and a fixed mean estimator on
   16 other synthetic cases. Choose **View results** to compare the evaluation
   and practice records. Search for a group, metric or unit. You can also open
   `report.json` in **Research → RSI experiments**.

Omit `--pause-after 1` for uninterrupted training. The same example works
without the UI by running `python3 tools/rsi_example.py ACTION --work "$WORK"`
for each action in order, using `collect`, `train`, `resume` if paused and
`evaluate`. The exercise tests the pipeline. Its scores measure performance
on generated examples only.

## Open existing experiments

```sh
python3 tools/rsi.py report "$COLLECTION" "$DISCOVERY" -o "$WORK/studies.json"
python3 tools/rsi.py export --practice "$COLLECTION/Harness/Run" -o "$WORK/practice-rows.jsonl"
```

Supply one or more individual directories. The report is a local
`imbra.rsi.report/v1` document up to 8 MiB. Open it with **RSI experiments…**.
To make the collection available under **Saved studies**, pass
`--studies "$WORK/studies.json"` when starting the host. It reads one private
report at startup. Sharing is optional. The separate `--report` option exposes
only the file named `report.json` in the configured one-shot evaluation folder
after the job named `evaluate` completes. Neither option serves a directory.
Both require regular files owned by the current account with mode 0600.

The viewer preserves source units and groups. Check split, denominator, budget,
field and control before interpreting a difference. A completed job says
nothing by itself about transfer, independence or scientific validity.

| Source directory | What Imbra reads |
| --- | --- |
| Discovery root or one family | Selected results and paired contrasts for search, invention, self-editing, weights, retention, descendants and language transfer |
| Training study or evidence study | Proposal review and measurement comparisons |
| Recorded histories | Retention, successor teaching, field transfer and solar prediction results |
| Recorder events | Ordered actions and outcomes, failures, repair links, costs, lineage and review state |
| Harness collection | Indexed teaching episodes, model actions, history ablations and selector training metrics |
| Imbra capture | Run metadata, costs, review metrics and pending or completed decisions |

The table readers select known summary columns. They never execute archived
programs or load model weights. Missing or invalid inputs can yield a partial
report or a refusal. Historical summary scores do not reconstruct missing
prompts. The practice export checks indexed files, their SHA-256 values,
action permissions and equality with the original pre-decision training rows.
It refuses held-out records and cannot promote practice data into training.

## Record a new investigation

Use `Recorder` from [the collector](../tools/rsi_capture.py) in the experiment
driver. [The sensor example](../tools/rsi_example.py) shows the full API.
Alternatively, send one JSON object on standard input at each boundary.

```sh
python3 tools/rsi_capture.py "$WORK/run-1" run < run.json
python3 tools/rsi_capture.py "$WORK/run-1" decision < decision.json
python3 tools/rsi_capture.py "$WORK/run-1" outcome < outcome.json
python3 tools/rsi_capture.py "$WORK/run-1" review < review.json
python3 tools/rsi_capture.py "$WORK/run-1" verify
```

- **Run** sets the family, task, rights, model or actor, solver, seed, split,
  feedback, cohort, cutoff and resource budget. Record each source ID,
  digest, availability, visibility and permission. Later generations also need
  a parent, teacher and paired control. Keep selection, validation and test
  families separate from training.
- **Decision** records exactly the learner-visible input, source IDs,
  available actions, remaining budget, target, arguments, prediction and
  falsifier before dispatch. Preserve public requests and replies with
  `recorder.store(identifier, raw_bytes)` and put the returned references in
  `artifacts`. Never record secrets or private reasoning.
- **Outcome** pairs with the current step. Record the observation, first
  error on failure, evidence references and all cost fields listed in
  `COSTS`. Use null for unknown quantities. Keep the failed step when a later
  decision repairs it and set `repair_of` to the earlier number. Repeat this
  pair for each action. Store large external artifacts by reference and
  digest in the private experiment store.
- **Review** closes the run with a reviewer, disposition, limitations,
  metric groups and individually approved steps. For a graded, outcome or
  diagnostic view, explicitly approve each label in `reviewed_feedback`, for
  example `{"2":{"graded":0.75,"outcome":true}}`. Keep evaluator-only notes
  out of every learner field. Link training manifests with model versions,
  example IDs, sampler order, checkpoint hashes and costs as private artifacts.

The collector accepts up to 500 decisions per run, 8 MiB per event or stored
object and 64 MiB of events. Retain each printed final digest independently
to check the chain against a trusted copy. Reopening the directory checks
sequence and links. Verification also checks stored object bytes. Neither
hashes nor declared reviewer names establish identity, authorization or the
truth of a claim. Inspect free text and input dependencies for leakage.

## Export labels

```sh
python3 tools/rsi.py export "$WORK/run-1" -o "$WORK/actions.jsonl"
python3 tools/rsi.py export --view graded "$WORK/run-1" -o "$WORK/grades.jsonl"
```

Training requires the train split, unexposed inputs, explicit
`approved_training` on the run and every source, an approved review by
someone other than the actor, and evidence for the selected steps. The
default imitation view excludes unsuccessful actions. The other views
(`outcome`, `graded`, `diagnostic`) include only the explicitly reviewed
label for the selected view, separate from the prompt. Never concatenate
an entire JSONL row into the learner prompt. Use `prompt` alone.
Local teaching runs require `--practice` and remain separate. Output files
are private and cannot overwrite existing files.

## Configure local jobs

Use a mode 0600 JSON configuration outside the web and source roots. The
example setup creates one. Each job has an ID, title, kind (`collect`, `train`
or `evaluate`), absolute working directory `cwd` and fixed `argv` starting
with an absolute executable path. For resumable jobs supply `resume_argv`
and `checkpoints` together. Checkpoint names are relative to the working
directory. Use a distinct working directory and output paths for each job
that could write the same files. The program must implement its own restore
logic. A summary file alone cannot resume an experiment.

Set `"once": true` to prevent another launch after completion or while a
verified checkpoint can be resumed. A job can declare `"requires": ["collect"]`
to depend on an earlier one-shot job. List jobs in dependency order. Choose a
fresh state directory when changing one-shot definitions.

The host uses a private state directory. Each attempt receives
`IMBRA_RSI_JOB_ID`, `IMBRA_RSI_JOB_STATE`, `IMBRA_RSI_ATTEMPT` and
`IMBRA_RSI_ATTEMPT_DIR`. Store captures in their own subdirectories.
The host keeps output logs private and checks checkpoint bytes and settings
before resuming. Confirm that the program actually calls the collector.
The host cannot infer private model decisions from process logs.

The host only serves the trusted production archive over loopback.
Use `--desktop` on the default port 8733 for the macOS workbench. Leave this
option off when using only the browser. Review all job programs and data
access before launching. They run as the current user, outside the browser
sandbox. Closing the browser or stopping the host does not stop launched
programs. Restart with the same configuration and state to inspect them.
