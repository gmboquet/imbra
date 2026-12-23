# Imbra coordination protocol v1

Protocol v1 is JSON-compatible and transport-neutral. Implementations may use HTTP, gRPC, queues, streams, local IPC,
or batch files, but canonical fields and validation remain identical.

The Python dataclasses in `imbra.language` and `imbra.runtime.protocol` are the reference semantic implementation.
Wire schemas are intentionally smaller than provider request/response formats. Adapters attach provider receipts
without placing prompts or private reasoning into canonical state.

`client.schema.json` defines the application boundary shared by browser, desktop, and iOS clients: authenticated
sessions, idempotent commands, cursor-addressed events, resumable artifact uploads, bounded approvals, and offline
Knowledge mutations. Its reference semantics live in `imbra.runtime.client_protocol`; command payloads remain subject
to the contract owned by the component named by the command. `agent.schema.json`, `work.schema.json`, and
`result.schema.json` (note: that `result` is a Runtime *work result*, distinct from the Language `Result` value
below) define the Runtime coordination protocol; their reference semantics live in `imbra.runtime.protocol`. Both
groups share the versioned release and the `fixtures/` corpus.

`common.schema.json` holds the `authority` and `budget` definitions shared by every other schema in this directory
(`language.schema.json`, `client.schema.json`, `agent.schema.json`, `work.schema.json`, `authority.schema.json`) so
authority and resource semantics have exactly one published definition instead of one per consumer.

`language.schema.json` is the wire schema for the canonical `Problem`, `Program`, `ProgramNode`, `CapabilityRef`,
`ArtifactRef`, and `Result` values. Client bindings reference these definitions rather than maintaining a second
application-specific interpretation of Language.

`authority.schema.json` is the wire schema for `imbra.language.authority`'s capability-invocation trio:
`EffectApproval` (an approval identifier bound to one declared effect), `ExecutionDisclosure` (the authority,
budget, effects, and approvals a caller discloses before invoking a capability), and `AuthorizationReceipt` (the
deterministic proof `authorize_capability()` returns once every check passes). Cross-field invariants the schema
cannot express -- an approval identifier embeds and must match its own effect; a disclosure may carry at most one
approval per effect and may not reuse an approval identifier -- remain enforced only by
`imbra.language.authority`; see `fixtures/authority-*.contract-invalid.json` for worked examples and
`tests/test_language_protocol_conformance.py` for how the two layers (schema shape, then Python contract) are
checked together.

`quantitative-semantics.schema.json` is the wire schema for `imbra.language.semantics`'s domain-neutral
uncertain-value and inference-artifact contracts (`ValueSpec`, `PriorSpec`, `ObservationSpec`, `PosteriorArtifact`,
and the rest) plus a `reference_fixture` definition matching the cross-project fixture packaged as
`quantitative-semantics-v1.json` (also mirrored at `src/imbra/language/quantitative-semantics-v1.json`,
byte-identical, and loadable in Python through `imbra.language.semantics.load_reference_fixture()`). As with
`authority.schema.json`, several cross-field invariants (a free/latent value requires a prior; an
`UncertaintyComponent` carries exactly one of a scalar value or an artifact digest; an observation's id must appear
in its own likelihood's `observation_ids`) are enforced only by `imbra.language.semantics` and demonstrated by
`fixtures/quantitative-*.contract-invalid.json`.

`schema-evolution.schema.json` defines the producer and consumer advertisements
used for exact version negotiation. The paired valid and invalid negotiation
fixtures are behavioral conformance cases shared with `imbra-app`: a required
extension namespace must be declared by both endpoints, consumers must preserve
unknown namespaced values, and no nearby version is inferred when there is no
exact common version. `schema-extension-roundtrip.valid.json` fixes the
decode/re-encode behavior for unknown top-level and nested extension values.
Namespace identity is NFC-normalized before comparison; canonically equivalent
duplicates in namespace advertisements or extension maps fail closed in every
language binding. Namespace boundaries reject exactly JSON whitespace
(`U+0020`, `U+0009`, `U+000A`, and `U+000D`) rather than platform-specific
Unicode whitespace sets, keeping Python, TypeScript, and Swift acceptance
identical. `versioned_document_acceptance_case` extends the same schema with a
self-describing registry (`schema_id` plus each version's `required_fields`,
`optional_fields`, and extension-field policy) so a single fixture can state,
without any out-of-band context, that an older minor version of some schema
-- one that predates a later additive optional field -- still validates, and
that an unknown namespaced extension on that older document survives
`SchemaVersion.validate()` unchanged. `fixtures/schema-version-compat.*.json`
are the worked examples; `versioned_document_rejection_case` (unchanged)
remains the right shape for a plain "this version isn't supported at all"
case, which does not need a registry description to be checked.

`conformance-manifest.json` is the released, language-neutral fixture index.
It maps every fixture family to its schema pointer, contract/behavior family,
and expected schema/contract outcome. `conformance.schema.json` defines both
the manifest and the common result-report shape that Python, TypeScript, and
Swift implementations use. The manifest also pins the complete schema and
fixture artifact set with
`sha256-path-nul-content-sha256-lf-v1`: for each selected file in sorted
relative-path order, hash `path UTF-8 + NUL + lowercase SHA-256(content) + LF`,
then SHA-256 the concatenation.

The installable Python reference runner no longer imports repository tests:

```bash
imbra-conformance
```

Use `--json` to emit a `conformance.schema.json#/$defs/report` document. A
TypeScript or Swift implementation runs the same manifest and fixtures and
emits that report shape; the Python tool can check its exact manifest and kit
identity, complete case coverage, immutable expectations, fixture digests,
outcomes, and summary:

```bash
python -m imbra.language.conformance \
  --protocol-dir /path/to/released/protocols/v1 \
  --verify-report /path/to/consumer-report.json
```

Report verification is not implementation authentication. Release evidence
must separately bind the report to a trusted client source/build identity and
execution receipt. This Python distribution does not establish conformance for TypeScript or Swift clients.

## Fixture conventions

`fixtures/` contains platform-owned valid and invalid conformance values. External clients pin released copies and
their digests; they do not read these files from an editable Imbra checkout at runtime.

Two fixture shapes coexist, and `conformance-manifest.json` defines exactly
which files use which:

- **raw_value** -- the fixture file *is* the wire value being checked (a `Problem`, a `client.schema.json` command,
  an `authority.schema.json` `ExecutionDisclosure`, ...). Its filename ends in `.valid.json` (schema-valid and,
  where a Python contract binding exists, accepted by the reference implementation too),
  `.invalid.json` (schema-invalid -- rejected by `ajv`/`jsonschema`-equivalent shape validation before any
  business rule runs), or `.contract-invalid.json` (schema-valid but rejected by a cross-field invariant only the
  reference implementation enforces, such as two `Program` nodes sharing a `node_id`). The `.contract-invalid`
  cases exist specifically to show a future TypeScript/Swift implementation which invariants it must replicate by
  hand because JSON Schema cannot express them.
- **case_wrapper** -- the fixture file describes a *scenario* for a Python function (`negotiate_schema`,
  `SchemaEvolution.validate`): a `case_id`, inputs, and an `expected` outcome. The wrapper shape is always
  schema-valid regardless of whether the scenario it describes succeeds or is rejected --
  `schema-negotiation.invalid.json` is a well-formed `negotiation_case` whose `expected` field happens to be an
  error. `case_id` values are namespaced by scenario family (`schema-negotiation.*`, `schema-extension-*`,
  `schema-client-version.*`, `schema-version-compat.*`) rather than by filename suffix.

New families created for LAN-04 follow `<family-prefix>.<discriminator?>.<valid|invalid|contract-invalid>.json`
(for example `language-problem.unknown-extension-preserved.valid.json`); the family prefix alone determines which
schema definition and, for `raw_value` families, which Python contract binding a fixture exercises. Families that
predate LAN-04 (`client-command`, `client-session`, `schema-negotiation`, `schema-extension`,
`schema-client-version`) keep their existing names.

`imbra.language.conformance` validates every fixture here (plus the top-level
`quantitative-semantics-v1.json`) against its schema, round-trips every
`raw_value` fixture with a registered Python contract binding, and replays
negotiation, extension-preservation, rejection, and older-minor compatibility
behavior. `tests/test_language_protocol_conformance.py` retains schema/dataclass
and enum drift guards so the published wire surface cannot silently diverge
from `src/imbra/language/`.

## Schema evolution policy

This section makes `protocols/COMPATIBILITY.md`'s versioning rules concrete for the schemas in this directory; it
does not relax or reinterpret them.

- **Additive-only compatible change.** A minor release may add: an optional field to an existing definition (never
  a required one); a new `$defs` entry; a new registered schema version via `SchemaEvolution`/`SchemaVersion`
  (`imbra/language/evolution.py`); or a new enum value on a field explicitly documented as extensible. It may
  never remove or narrow a `required` field, tighten an existing field's accepted type/pattern/range in a way
  that would reject previously-valid documents, or change `additionalProperties` from `true`/schema to `false` on
  an existing definition. `SchemaEvolution.__init__` enforces the field-level half of this mechanically for any
  two same-major registered versions: it refuses construction if two versions' required-field sets differ at all
  (a newer minor may neither add nor drop a required field relative to an older one), if a newer minor version
  drops an optional field, or if it changes the extension-field policy.
  `test_schema_shape_matches_dataclass_fields` in `tests/test_language_protocol_conformance.py` enforces the other
  half: a schema `$defs` entry's `required`/`properties` must equal its Python dataclass's field names exactly, so
  a Python-side field addition without a schema update (or vice versa) fails immediately rather than silently
  drifting.
- **Deprecation.** A field or schema version is deprecated by documenting the deprecation (in this README, in the
  schema's `description`, and in the owning module's docstring) and, where the value is versioned through
  `SchemaEvolution`, registering the newer version before removing support for the old one. Removal of a
  deprecated required field, a deprecated schema version, or a deprecated enum value is a breaking change: it
  requires a new major version that coexists with the prior major during a declared migration window
  (`protocols/COMPATIBILITY.md` "Versioning"), never a silent edit of the existing major version's schema file.
  Nothing in this directory is deprecated as of this writing; `Problem`/`Program`/`ProgramNode`/`CapabilityRef`/
  `ArtifactRef`/`Result` are still pinned to the single schema version `1.0.0` via a `const` check
  (`imbra/language/model.py`'s `_schema_version`) rather than a registered `SchemaEvolution`, because there is not
  yet a second version to migrate between.
- **Namespaced-extension preservation.** Every schema that accepts open-ended producer/consumer extensions
  (`Problem.extensions`, and every `extensions` field in `client.schema.json`) requires each key to be
  `<namespace>:<name>` with both sides non-empty (`propertyNames` pattern here; `_is_namespaced_extension_key` in
  `imbra/language/model.py`; `_extension_key` in `imbra/language/evolution.py` -- the same rule, necessarily
  duplicated across the two modules to avoid an import cycle). A consumer that does not understand a namespace
  must still preserve its value byte-for-byte through decode and re-encode; `SchemaEvolution.validate()` and every
  migration transform enforce this for versioned documents, and `fixtures/schema-extension-roundtrip.valid.json`,
  `fixtures/schema-extension-unicode.valid.json`, and `fixtures/language-problem.unknown-extension-preserved.valid.json`
  are the worked examples. A schema or capability that *requires* a specific namespace's meaning to interpret a
  message must declare that namespace in its `SchemaSupport.understood_extension_namespaces`
  (`schema-evolution.schema.json`'s `schema_support` definition) so `negotiate_schema()` can fail the session
  closed instead of silently misinterpreting an unrecognized namespace as absent.
