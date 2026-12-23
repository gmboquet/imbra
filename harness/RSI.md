# Imbra RSI · local experiments

The Research kit contains Imbra Harness 0.1.0a8, a small MIT-licensed GeoLean module, and the Imbra App 0.2.1 research client and job host. It needs no application checkout, hosted model, or account. Training runs on CPU. All raw study inputs, prompts, traces, weights and scores stay in your chosen directory.

**Rechecking earlier work.** Imbra does not bundle or download SciCert. Keep the original environment for runs that used it. Replay requires the recorded checker and will stop if it is missing or incompatible. A check explicitly requiring SciCert cannot pass without a compatible installation. For a new run, the default checker uses exact arithmetic and GeoLean. To opt into SciCert for a new run, install a compatible checker separately in the harness environment and set `IMBRA_RSI_CHECKER=scicert` before starting the run. Chat can use a separately installed checker automatically.

## Install

Use Python 3.11 on macOS or Linux and the Lean 4.24.0 compiler. Lean can be installed through Elan. If the compiler lives outside the default toolchain directory, set `IMBRA_LEAN` to the absolute path of the actual Lean binary. The checker does not fetch Lean packages. From the extracted kit, create an isolated environment.

```sh
python3.11 -m venv .venv
. .venv/bin/activate
python -m pip install './imbra_harness-0.1.0a8-py3-none-any.whl[rsi]'
python -m pip check
```

The first installation needs access to the Python package index or an equivalent wheel directory. For an offline machine add `--no-index --find-links /path/to/wheels` to the install command. If building from the Imbra repository, follow the optional kit instructions in `harness/RELEASE.md`. The base harness works without the scientific extra.

Supply a local copy of [SmolLM2-135M at the tested revision](https://huggingface.co/HuggingFaceTB/SmolLM2-135M/tree/93efa2f097d58c2a74874c7e644dbc9b0cee75a2). This kit contains no model weights. Use the snapshot directory containing the safetensors file, JSON configuration and tokenizer files, merges.txt and vocab.json. Imbra checks all eight file digests. If you need to acquire the snapshot, install the extra first, then run this explicit download once.

```sh
hf download HuggingFaceTB/SmolLM2-135M --revision 93efa2f097d58c2a74874c7e644dbc9b0cee75a2 --local-dir model --include '*.json' '*.txt' 'model.safetensors'
export MODEL_DIR="$PWD/model"
```

## Verified chat

Type directly into chat. The harness checks recognizable claims in both your message and model replies without a mode switch or command. Each answer has its own record. Expand **Evidence** to inspect the checks. **Recheck** repeats them on the original answer and records a dated revision. **Edit as new** creates a separate turn. The conversation count includes only fully verified replies.

| Ask | What the harness checks |
| --- | --- |
| `What is 19 + 23?` or `Is 1/3 + 2/3 = 1?` | Lean checks a generated theorem over rational numbers. An available SciCert checker also replays the comparison. Validation is inapplicable. |
| `Check 12 × 8 = 95` | The claim fails. Inspect the counterexample and Lean proof of its negation. |
| `How did our latest RSI experiment do?` or `Did the student beat the control?` | The harness verifies the run manifest, replays held-out scores and numerical receipts, rebuilds the GeoLean proof and checks the original acceptance limits. |
| `What is a control group?` | The local base model generates text. A bare number can be checked against an exact arithmetic question. Up to four standalone arithmetic comparisons in a longer reply get individual checks. Prose cannot earn a verification mark. |
| `What is the mean of 2, 4 and 6?`, then `And the sample variance?` | A numerical model answer is tested against your sample. The independent result appears beside a wrong answer. The immediate follow-up reuses the same numbers. |
| `How many held-out scores did we check?` | The harness replays the selected run, gives the local model a verified count and compares its response with that record. A wrong answer fails consistency even when the run itself passed. |

Arithmetic accepts short expressions with integers, decimals, parentheses, the four basic operations and one comparison. The harness generates verifier input from a restricted grammar. Ordinary claim checks generate their own comparisons. Proof goals can also compile restricted model-written tactics. A proof establishes the displayed statement. It cannot establish experimental significance, physical validity or the accuracy of surrounding prose. The small local base model can produce incorrect or repetitive text.

The launcher selects the current job after replay, otherwise the latest completed launcher job. A running or interrupted job without a receipt cannot stand in for verified evidence. A failed limit leaves Validation red even if both proof checks pass. Audit mode cannot grant full verification. To inspect a particular earlier run, pass `--run DIR --digest SHA` to `research.py` before starting a new job. A recheck stays bound to the original digest. Ask `What about the interventions?` to narrow the summary. Follow-ups use the original run even after another job finishes. Ask for the latest experiment or start a new conversation to switch. A missing original leaves its checks unavailable. An open question such as `What do these results mean?` keeps the model’s interpretation separate from the checked results.

## Writing proofs and certificates

Choose an installed local Ollama model that can write Lean and structured JSON. Set `IMBRA_WRITER_MODEL`, pass `--writer-model` to the launcher or chat command, or put the model tag alone in `writer-model.txt` beside **Open Imbra RSI.command**. Replace `your-local-model` with its tag from `ollama list`.

```sh
printf '%s\n' 'your-local-model' > writer-model.txt
export IMBRA_WRITER_MODEL=your-local-model
```

The writer uses the local Ollama service on 127.0.0.1 port 11434. It checks the installed model list and sends one text prompt per attempt without tools or automatic downloads. The small training model remains separate. Without a dedicated writer the selected local chat model drafts goals. A small model can struggle with complete proofs and JSON. An unavailable writer cannot earn a completed goal.

Try these in normal chat.

- `Write a proof of theorem swap (p q : Prop) : p ∧ q → q ∧ p`
- `Keep trying until you prove (x + y)^2 = x^2 + 2*x*y + y^2`
- `Construct a V&V certificate for my latest RSI experiment`
- `Resume the proof goal`

A goal fixes the statement, data and applicable checks before inference. Each rejected draft and the verifier feedback go back to the model for revision. Expand the goal to read the drafts. A fixed batch uses four attempts by default. Choose one to eight attempts or **Until resolved**. The latter keeps the page working until success, a counterexample, a blocker, an error or a stop. Three identical rejected drafts pause the loop. Keep the page open for automatic continuation. **Stop** takes effect between attempts. Resume from the saved reply after reopening chat. Goals cannot start training.

For a proof, the model writes the tactic block. The host fixes the theorem and restricts the syntax before Lean compilation and an axiom check. A named theorem can bind up to six single-letter variables of type Nat or Prop. Supported statements include natural-number arithmetic, order, equality and propositional logic. Closed arithmetic, selected scientific comparisons, polynomial identities and derivatives can use the chat grammar. Arbitrary Lean files, imports and placeholders are excluded. A counterexample or an unfinished proof never produces a successful download.

For a numerical goal, the writer proposes an answer checked against the original calculation or sample. For other scientific claims, it must identify every obligation and its required methods. For a completed RSI run, it must also provide the held-out count, wins, decision and comparisons of all three metrics with their original minima. Imbra independently replays the frozen experiment and checks the paired aggregates and thresholds in Lean. When a run requires SciCert, Imbra also tests the model’s policy program on each study and on boundary cases. Only an eligible enforced run can pass. This verifies the recorded decision. It cannot demonstrate statistical significance or physical validity.

**Download proof** saves the checked Lean file. **Download certificate** saves the complete packet with the raw accepted model reply in `Model.txt`, the check results, and a file manifest in `Certificate.json`. An RSI packet includes the model's `Witness.json`, `Validation.sci` and independent receipts, the original score data and the supporting policy and GeoLean proofs. Compare the SHA-256 of the extracted manifest to the one shown in chat. Keep the original run, chat journal and model receipts for **Recheck**, which repeats the final checks without inference or retraining. Missing or altered evidence withdraws the verification mark. Local receipts do not provide third-party signatures.

## Scientific verification

Try `Convert 36 km/h to m/s` or `Is the derivative of x^3 + 2*x equal to 3*x^2 + 2?` in ordinary chat. Open **Science examples** for more editable questions. Choose **Evidence** to see individual claims, exact formal statements, inputs, assumptions and decision limits. Use **Show only claims that need review** to inspect mixed results. `Check the study field` is a five-claim synthetic study covering all six checks. `Check the study challenge` contains a deliberately incorrect effect estimate. These studies live in the kit’s `sample-study` directory. Use your own catalog for real measurements.

Paste several claims as sentences or on separate lines. Unrecognized claims alongside a supported check remain unresolved. For example, the last line here requires evidence beyond the reported measurements.

```text
36 km/h = 10 m/s
Mean of [2,4,6] is 4
The intervention caused the change.
```

| Indicator | What it can establish |
| --- | --- |
| SciCert | The separately installed checker ran the generated comparison and replayed its receipt. |
| Lean | The displayed theorem checked in the Lean kernel. Numerical proofs cover represented values and decision inequalities. |
| Validation | Observations, independent calculations or policy thresholds support the specified decision. |
| Reproduced | A specified process was repeated, such as a conversion, random assignment, numerical solve or full training run. |
| Sourced | A referenced field, quotation, graph entry or training artifact matches approved local evidence. |
| Consistent | A declared constraint holds, such as compatible dimensions or no explicit negative edge for the same triple. |

The reply summary combines the applicable tests. A green mark for one method applies to its participating claims only. **Verified** requires every claim to pass every applicable test. A failed test fails the reply. Mixed or incomplete evidence cannot earn a verified reply. Automatic checks use a bounded grammar for complete clauses, simple lists, equations and exact quotes. They do not detect every paraphrase, omission or contradiction. If chat misses a claim, state it separately with explicit quantities and units. The limits are 16 user claims, four standalone model arithmetic comparisons or eight mixed model claims. Additional claims prevent full verification. Interpretations and surrounding prose stay unverified. A fully numeric answer to a precisely parsed calculation can pass on its own. Model replies cannot launch training or change the validation policy.

### Optional structured input

The earlier command forms remain available for precise inputs and automation.

- `/units 10 N = 2 kg * 5 m/s^2` checks dimensions and exact magnitudes with supported SI symbols and scale factors. `/dimensions J = kg*m^2/s^2` checks only dimensions. Unit agreement cannot establish a law of nature.
- `/prove (x+y)^2 = x^2 + 2*x*y + y^2` checks a rational polynomial identity. `/derivative x^3 + 2*x = 3*x^2 + 2` checks a formal derivative in x through an exact increment identity. Use explicit multiplication, variables x, y, z, degree up to six and only nonzero constant divisors.
- `/science` accepts a JSON claim or array of up to 16 claims. The same records work in a study catalog. The following examples each occupy one message.

```text
/science {"kind":"mean","values":[2,4,6],"expected":4}
/science {"kind":"variance","values":[2,4,6],"expected":4}
/science {"kind":"confidence","values":[1,2,3,4,5],"level":0.95,"lower":1.037,"upper":4.963,"tolerance":0.001}
/science {"kind":"hypothesis","values":[1,2,3,4,5],"null":0,"alpha":0.05,"reject":true}
/science {"kind":"observations","predicted":[1,2],"observed":[1.02,2.05],"uncertainty":[0.1,0.1]}
/science {"kind":"balance","storage":[10,12,11],"influx":[3,1],"outflux":[1,2],"tolerance":0.01}
/science {"kind":"decay","initial":10,"rate":0.5,"time":2,"expected":3.6788,"tolerance":0.0001}
/science {"kind":"diffusion","cells":16,"diffusivity":1,"time":0.1,"tolerance":0.001}
```

Series contain up to 64 finite measurements. Tolerances are absolute. Variance uses the sample denominator. Confidence intervals and tests use a two-sided one-sample Student t model with an independent numerical calculation and a guard near the decision threshold. They assume independent observations and an appropriate sampling model. Observation bounds are per-row error allowances. Storage balance checks each interval and cumulative drift using integrated flows.

Decay compares two numerical methods for y′ = −rate × y with an analytical reference. Diffusion uses a manufactured sine solution on the unit interval with zero endpoint values. It checks the discrete updates, boundaries, grid refinement and reference error. The supported inputs use 8–64 cells and a diffusivity-time product between 0.01 and 0.2. These are scoped solver tests. They do not validate unrelated simulations or physical systems.

### Pinned studies and citations

Generate a working example outside the kit or prepare an equivalent folder of your own. The first command prints its digest. Keep the original digest separately. To share the evidence with the local browser, pass the directory and digest to the launcher.

```sh
PIN=$(imbra-harness science init my-evidence)
imbra-harness chat --store conversations --science-dir my-evidence --science-digest "$PIN" --require-verified 'Check the study field'
python -I research.py --model-dir "$MODEL_DIR" --out new-job --science-dir my-evidence --science-digest "$PIN"
```

Use the generated `catalog.json` as a template. Its schema is `imbra.science/v1`. The `sources` object maps IDs to a descriptive `label`, simple relative `file` name and lowercase SHA-256 `sha256`. Put the referenced text, JSON or CSV files directly beside the catalog. Each must be a regular file of at most 1 MiB without links. The `studies` object maps IDs to a `title` and a `claims` array. After reviewing new inputs, update their hashes, then record the new hash of the catalog. Use `shasum -a 256 FILE` on macOS. Keep previous versions for rechecking previous decisions. Chat accepts approved IDs and unambiguous study titles.

- Use `[notes#2] Station A recorded three readings during the trial.` to match the complete second line of a text source. A `reference` claim takes `source`, `title`, ordered `authors`, integer `year`, `identifier`, one-based `page` and `quote`. The pinned JSON source holds the same metadata and a `pages` array of text strings. The quote must match an entire line on that page. This checks bibliographic agreement locally. A matching citation cannot establish publication status, reliability or entailment.
- A `triple` checks a subject, predicate and object against a JSON list of explicit edges with Boolean `positive` polarity. An explicit contradiction fails consistency. The absence of a record cannot verify it.
- A `transform` rebuilds an affine conversion by unique row ID against a separately pinned output. For numerical arrays use `{"source":"readings","column":"value"}` in place of literal values. Aligned observation columns share one CSV and use distinct headings. Verify time, units and row alignment independently.
- A `randomization` claim checks a two-arm trial with 4–14 distinct IDs, a binary `treated` column and numeric `outcome`. It replays the declared seed and allocation count over sorted IDs, verifies the estimated difference and enumerates all allocations for a two-sided test of the sharp null. The test rejects at p ≤ alpha. It assumes a prespecified experiment with valid randomization. Observational associations and unrestricted causal conclusions stay unverified.

### Independent training runs

Ask `Check the training records for my RSI experiment` to verify the pinned checkpoint identity, training and prediction freezes, student and held-out audits and original acceptance decision. Send `Repeat my RSI experiment from scratch and compare the results` to run fresh data collection, supervised fine-tuning and grading with the original configuration and local model. This consumes CPU and disk and can take several minutes. Replicas are kept under the private chat store’s `replicas` folder. Recheck verifies both saved runs and compares them again without retraining.

The comparison requires equal configuration, scientific artifacts, checkpoint bytes, predictions, scores and decisions. Timings, execution logs and timestamped manifests are excluded. A repeatable experiment can fail its validation threshold. A matching run establishes computational repeatability in the tested environment. It does not constitute field replication or prove training correctness for other models.

### Terminal and automation

```sh
imbra-harness chat --store conversations --require-verified '19 + 23'
imbra-harness chat --store conversations --list
imbra-harness chat --store conversations --goal prove --attempts 4 'theorem swap (p q : Prop) : p ∧ q → q ∧ p'
imbra-harness chat --store conversations --thread "$THREAD" --pursue "$TURN" --attempts 8
imbra-harness chat --store conversations --thread "$THREAD" --history --json
imbra-harness chat --store conversations --thread "$THREAD" --recheck "$TURN"
imbra-harness chat --store conversations --model-dir "$MODEL_DIR" 'What is a sample?'
imbra-harness chat --store conversations --run first-run --digest "$DIGEST" --require-verified 'How did our latest RSI experiment do?'
```

Use the IDs printed with each answer for `THREAD` and `TURN`. Keep supplying the original run directory and digest when reading or rechecking an experiment from the CLI. The JSON output includes the current checks, evidence, earlier decisions and per-thread metrics. With `--require-verified`, exit status 1 indicates at least one failed, partial, stale or unchecked reply. Request errors return 2. A goal returns 1 unless the selected turn completes and verifies. An ordinary check without a gate returns 0 even if it finds a false statement.

Use `--require-check lean` to require a fully verified thread and a Lean pass in each reply. Use `--require-claim-check lean` to require a Lean pass on every individual claim. Both flags are repeatable and accept `scicert`, `lean`, `validation`, `reproduced`, `sourced` and `consistent`. A required but inapplicable test fails the gate.

The launcher stores local messages and model receipts in `conversations` by default. Set `--chat-store DIR` to use another private location. History is plaintext. Keep the entire private directory together, including its local key. A chained record and local seal detect edits while that key remains secure. They do not authenticate a person or protect against someone controlling the account. Opening a conversation checks the saved record and current evidence. Recheck to rerun the verifiers. A missing or changed run or provider receipt invalidates its marks.

## Run from Research or the terminal

On macOS, after installing into `.venv` and placing the snapshot in `model`, double-click **Open Imbra RSI.command**. It opens Verified chat. Choose **Research** to start a fresh full job under `runs` with a 0.5 score floor and a nonnegative gain requirement. Start training from the local jobs card. Choose **Verified chat** to return. For a different policy or input source, use the commands below.

Use a new output folder per job. To open the browser workbench, run the following command and follow the loopback link. Choose the local jobs card, start the RSI job, then open the results. The host checks the run twice before sharing a small report with the browser. Use Ctrl-C to close the host. A job already started can finish in the background.

```sh
python -I research.py --model-dir "$MODEL_DIR" --out my-study
```

The same harness runs independently of the browser. Save the printed digest outside the run directory. Verification reloads the frozen evidence and repeats the checks without a model download or training.

```sh
imbra-harness rsi run --model-dir "$MODEL_DIR" --out first-run --min-score 0.5 > receipt.json
digest=$(python -c 'import json;print(json.load(open("receipt.json"))["digest"])')
imbra-harness rsi verify first-run --digest "$digest"
imbra-harness rsi export first-run --digest "$digest" --out students
```

Both entry points accept `--study full` (default), `--study measured`, or `--study interventions`. A fresh seed is recorded in protocol.json unless you supply `--seed`. It sets the first history ID and the field random namespace. Use nonoverlapping IDs for replication. A full run consumes 32 successive history IDs. `--quick` reduces the counts to two streams and two histories while keeping all generations and controls. Use quick runs for installation checks.

- **Fields** use synthetic observational series by default. With `--data r`, Rscript on PATH and the recommended R packages MASS, nlme, boot and lattice, Imbra extracts historical measurements from your installed R distributions. No archived study data ship in the kit. There are 16 paired streams and eight leave-one-field-out folds. Fresh students fit generated lessons by projected cross-entropy updates to the final transformer MLP and token rows. The primary metric compares eighth-generation diagnostic teaching with founder teaching on sampled utility, averaged equally across tasks.
- **Interventions** use simulated damping, heating and flow experiments. The generator chooses candidate formulas. Fresh students train with rank-eight LoRA on selected lessons. The three held mechanisms are diffraction, transit photometry and acoustics. The primary comparison is mean expected success of the generation-four graded student versus the fixed-author student. Both students receive SFT. The frozen model with the same formulas is a separate control in comparisons.csv.

## Verification and validation

The default `--policy enforce` requires exact study coverage, training and prediction freezes, independent rescoring, replay of numerical checks and a Lean proof using GeoLean.Finite. The built-in checker evaluates typed intervention programs with exact rational arithmetic. It compares the represented scores using integer arithmetic. GeoLean proves both directed error bounds. A full run checks 16 field scores and 64 history scores. The tolerance is at most 1e-10. The proof covers the supplied rows. It does not establish data provenance, model generality or real-world physical validity.

Set acceptance thresholds **before** collecting data. Each selected study must meet every limit. Scores and gains use fractional units. `--min-score 0.65 --min-gain 0.02 --min-win-rate 0.6` requires a student score of at least 0.65, a mean paired gain of 0.02 and a win on at least 60% of fields or histories. Defaults are zero. Ties do not count as wins. Thresholds express an operational decision and do not test statistical significance.

A failed threshold gives exit 1 under enforcement and blocks export. `--policy audit` measures the same limits, reports the outcome and always disables export. Missing or inconsistent evidence, unavailable verifiers or altered files stop both policies with a nonzero exit. Correct issues and rerun with fresh data. Retain the failed evidence separately. For a failed limit, open `results/report.json` from Research to inspect the blocked run. The host withholds automatic publication. Changed thresholds require a new run.

- `protocol.json` fixes the model, seed, mode, thresholds and dependency versions. Study folders contain development traces, student checkpoints, freezes and held-out tables.
- `vv.json` reports counts, maximum disagreement, paired gains, wins, limits and export eligibility. `timing.json` records elapsed time. The browser reads `report.json`. Failed workers leave `failure.json`.
- `observations.json`, `receipts.json` and `Check.lean` retain the numerical checks. The GeoLean module and license are included in the harness wheel.
- `manifest.json` binds the evidence and policy. Retain the original digest independently. It provides integrity relative to that digest and does not authenticate a publisher. Only verify trusted local runs.
- Export rechecks the entire run. The output contains projected field parameters indexed by stream and fold and/or intervention adapters with the development formula ledger. These are task-specific weights for the pinned checkpoint. They do not replace the chat model. Operators still have access to raw research files in their own directories.
