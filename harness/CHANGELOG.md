# Changes

## 0.1.0a8

- Use exact arithmetic and GeoLean for new experiments. Keep the original checker requirement when replaying earlier SciCert receipts.

## 0.1.0a7

- Embed verified chat in Imbra App alongside Research, local tasks and model selection. Keep experiment storage independent of the installed application.
- Expose read-only experiment checks and arithmetic verification to MCP clients such as Mixle Agent.

## 0.1.0a6

- Have a local model draft Lean proofs and scientific certificates in chat. Inspect the original drafts, stop between attempts or continue with verifier feedback.
- Download checked Lean source or a packet with model output, evidence, receipts and checksums. Recheck saved work without inference.
- Require a model-written SciCert policy for RSI certificates. Test it against every study and independent boundary cases. Check paired scores and original limits with GeoLean, Lean and SciCert.

## 0.1.0a5

- Check scientific statements and numerical model replies automatically in ordinary chat. Keep corrections, assumptions and evidence with each answer.
- Ask about sample statistics, conversions, proofs, local studies and held-out comparisons in plain language. Follow-up questions keep the selected evidence.
- Audit training or request an independent rerun in chat. Keep long checks connected and compare model counts with verified records.

## 0.1.0a4

- Track individual scientific claims, source references, assumptions, uncertainties and verification coverage across conversations.
- Add bounded checks for physical quantities, formal algebra, observation errors, inference, conservation and numerical simulation.
- Verify local quotations, graph assertions, transformation provenance and randomization tests against a pinned catalog.
- Audit SFT evidence and reproduce collection, training and grading independently. Preserve the original acceptance decision.

## 0.1.0a3

- Track conversations, proof receipts, validation results and rechecks in the offline client and CLI.
- Check short arithmetic claims with SciCert and Lean. Replay held-out RSI results with GeoLean and show policy failures separately.
- Inspect conversation coverage and require verified replies in automated workflows. Continue to replay 0.1.0a2 study evidence.

## 0.1.0a2

- Collect new field and intervention examples, fit local students and freeze transfer predictions before grading.
- Check numerical agreement with SciCert and GeoLean and enforce per-study thresholds on student export.
- Configure an Imbra Research job or run the same experiment directly from the installed wheel.

## 0.1.0a1

First standalone alpha of the Imbra agent harness.

- Run an offline tool example or connect to a streaming Chat Completions endpoint with an explicit model, tool list and request limits.
- Bind pure Python tools and supply custom provider adapters through `imbra.harness`.
- Check complete tool batches before execution, including calls restored from a checkpoint. Reject undeclared, ambiguous, or mismatched calls.
- Save result summaries and hashed receipts. Verify them offline with the original digest.
- Use the typed interpreter, local SQLite coordinator, and bundled protocol v1 kit without platform services or scientific dependencies.

The distribution installs the `imbra` namespace. Use its own virtual environment. The release omits the scientific libraries, desktop automation, training, deployment services and their command-line entry points.
