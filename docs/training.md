# Train a model in an approved folder

Use the local workspace in Imbra. Choose a folder and give it write access.
All paths below are relative to that folder. Each command writes a new file.
Choose a different output name to keep a second result.

## Try a small local model

Save two synthetic examples as `pairs.jsonl`. Use one JSON object per line.
Only use data you have permission to train on.

```jsonl
{"prompt":"What is the approval color?","response":"chartreuse"}
{"prompt":"What is the release color?","response":"green"}
```

Enter each command separately in chat.

```text
/train {"path":"pairs.jsonl","output":"model.json"}
/predict {"model":"model.json","prompt":"What is the release color?"}
```

The portable model learns the next character from the prompt and preceding
answer characters. It runs on the CPU with Python's standard library. It is
intended for small experiments with short responses and can memorize them.
Expect poor results on unfamiliar prompts. Keep both the data and the
checkpoint private.

For supervised fine-tuning, put additional prompt and response pairs in
`more.jsonl`. This updates a copy of the learned weights. The original model
remains available for comparison.

```text
/sft {"path":"more.jsonl","model":"model.json","output":"tuned.json"}
/predict {"model":"tuned.json","prompt":"What is the release color?"}
```

Training records include the example count and digest, parameter count,
epochs, and mean training loss per answer token. Fine-tuning a saved file
also records its digest. A lower loss measures fit on the supplied examples.
Use separate held-out data to assess generalization.

## Tune an installed language model

For a larger model, use one of the cached SmolLM2 bases. Supervised
fine-tuning learns rank-four LoRA updates to the query, value and output
projections of the last six attention layers. The original weights stay
frozen. Only answer tokens and their end marker contribute to the loss.

```text
/sft {"path":"pairs.jsonl","model":"SmolLM2-135M","output":"adapter.json"}
/predict {"model":"adapter.json","prompt":"What is the approval color?"}
```

Use the adapter file again as the `model` argument to continue tuning. It
contains only the learned changes and metadata. Keep the base installed at
the same revision. The local worker opens SafeTensors weights offline. It
uses an isolated Python interpreter with PyTorch, Transformers and
SafeTensors. Set `IMBRA_TRAIN_PYTHON` to the absolute path to that interpreter
if it differs from the host. The default cache directory is
`~/.cache/huggingface/hub`. Set `IMBRA_MODEL_CACHE` to use another trusted
local cache with the same directory structure.

| Base in Imbra | Cached model | Snapshot revision |
| --- | --- | --- |
| `SmolLM2-135M` | `HuggingFaceTB/SmolLM2-135M` | `93efa2f097d58c2a74874c7e644dbc9b0cee75a2` |
| `SmolLM2-360M-Instruct` | `HuggingFaceTB/SmolLM2-360M-Instruct` | `a10cc1512eabd3dde888204e902eca88bddb4951` |

Keep adapter batches small. Each job accepts up to 64 pairs, 512 tokens per
formatted pair, 2,048 padded tokens per batch and 16,384 padded tokens over
all epochs. By default the worker fits up to 32 epochs within those limits.
Use the optional integer `epochs` argument to select 1 to 64 epochs. The best
improving epoch is saved. The worker times out after 150 seconds. Prediction
accepts up to 512 input tokens and generates up to 96 tokens.

## Export reviewed training traces

Use the [RSI capture and review procedure](rsi.md#record-a-new-investigation)
before exporting a training run. Replace `runs/one` with the folder containing
the numbered capture events.

```text
/export {"path":"runs/one","output":"traces.jsonl"}
/train {"path":"traces.jsonl","output":"selector.json"}
```

The workspace verifies event order, stored evidence, permissions, split
and review. It includes the capture path and training use with each
example. Keep the source folder in place. Training rechecks the export
against the original and uses only the visible prompt and reviewed
imitation target. You can also give the approved capture directory directly
to `train` or `sft`. Optional export views `outcome`, `graded` and
`diagnostic` preserve the separately reviewed feedback for analysis.

The sensor example produces local practice decisions and a held-out
evaluation. To export practice decisions from a run saved in `runs/sensor`,
use the explicit practice option.

```text
/export {"path":"runs/sensor/practice","practice":true,"output":"practice-traces.jsonl"}
```

Practice traces remain marked for local teaching only. Training rejects
them. Held-out evaluation events cannot be exported for either purpose.
