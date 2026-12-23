# Imbra protocol compatibility

The Imbra platform and the separate `imbra-app` project integrate through
released protocol artifacts. A source checkout, branch name, Python import, or
shared generated directory is not an integration contract.

## Versioning

- A protocol major version fixes canonical value encoding, required semantic
  meaning, identity domains, and fail-closed validation rules.
- A compatible minor release may add optional fields, namespaced extensions,
  event kinds, enum values explicitly declared extensible, or new schema
  definitions. It may not weaken authority, evidence, admission, or integrity.
- A breaking release changes a major version and must coexist with the prior
  supported major during a declared migration window.
- Patch releases clarify documentation or correct an implementation without
  changing accepted canonical values.

Every client session advertises supported protocol versions. The gateway
selects one common version or refuses the session; it never silently coerces
between incompatible meanings.

Directional schema advertisements also name the extension namespaces whose
meaning an endpoint understands and whether it preserves unknown namespaced
values. A producer must declare every namespace required to interpret its
message; the consumer must understand those required namespaces and preserve
all other namespaced values opaquely. The selected contract records the exact
version and required namespaces. The conformance shape and positive/negative
vectors for this negotiation are published in `v1/schema-evolution.schema.json`
and `v1/fixtures/schema-negotiation.*.json`.

The additive-only compatible-minor-release rule above is demonstrated
separately by `v1/schema-evolution.schema.json`'s `versioned_document_acceptance_case`
and `v1/fixtures/schema-version-compat.*.json`: a document declaring an older
registered minor version, including an unknown namespaced extension it
carries, validates unchanged, while a document missing a field required at
its own declared version is rejected. This exercises the generic
`SchemaEvolution`/`SchemaVersion` registry mechanism against a test schema,
not yet the pinned-version `Problem`/`Program`/`Result` family (`v1/README.md`
"Schema evolution policy"). The Python distribution checks both vectors against the Python reference implementation. Client conformance requires independent evidence.

`v1/conformance-manifest.json` is the machine-readable source of fixture
routing, expectations, and the complete schema/fixture artifact-set digest.
All language implementations emit the report defined by
`v1/conformance.schema.json#/$defs/report`; the platform runner can validate a
consumer report without importing that consumer's source tree. A report alone
does not authenticate the build or execution that produced it.

## Consumer pin

An application release records:

1. protocol artifact path and release identifier;
2. exact SHA-256 of every schema and conformance fixture;
3. TypeScript and Swift binding version;
4. valid and invalid fixture results;
5. the supported platform release range; and
6. known limitations and rollback.

Unknown namespaced extension values survive decode and re-encode. Unknown
required versions, effects, approval states, integrity algorithms, or
non-namespaced fields fail closed.

## Cross-project release gate

Platform release evidence includes the supported application compatibility
matrix. Application release evidence includes conformance against every
supported platform protocol release and the reference gateway failure cases.
Either project may continue internal development independently, but it may not
advertise an untested combination.

Emergency rollback selects a previously signed application and platform
combination from the matrix. It does not rewrite stored artifacts or reinterpret
their semantic identities.
