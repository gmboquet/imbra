# Imbra cross-platform client contracts

These dependency-free TypeScript and Swift packages are hand-checked bindings
for the canonical Imbra wire values in `protocols/v1/`. They deliberately keep
wire names in `snake_case`; clients do not invent a second application domain
model.

Both bindings:

- preserve namespaced values in `extensions`;
- normalize namespace identity, extension strings, and extension keys to NFC;
- reject namespace and object-key collisions after NFC normalization, as well
  as integers outside the shared canonical safe range;
- decode validated `SchemaSupport` advertisements and return directional
  `NegotiatedSchema` receipts for the highest exact producer-write/consumer-read
  version;
- fail closed with the shared stable negotiation reason codes;
- represent arbitrary JSON without lossy string coercion;
- include cursor-based `EventPage` replay;
- keep authority and artifact references explicit; and
- expose Problem, Program, Result, approval, and offline Knowledge sync values.

The Python implementation and JSON schemas remain authoritative. These
bindings are reviewed source, not generated evidence. Released schemas and
cross-language conformance fixtures are pinned under
`contracts/upstream/imbra/v1/`; production code never imports a sibling Imbra
checkout at runtime.

Swift callers must use `CanonicalJSON.decode(_:from:)` for untrusted Codable
contract bytes. That entry point validates raw object keys before Foundation
materializes a dictionary; calling `JSONDecoder` directly cannot detect two
wire keys that are distinct bytes but canonically equivalent Unicode strings.
TypeScript callers must likewise use `parseCanonicalJson` on untrusted wire
text before typed decoding; browser `response.json()` and direct `JSON.parse`
collapse exact duplicate keys before canonical validation can inspect them.

The TypeScript package builds directly with Node's dependency-free type
stripper on the declared Node version. Its focused test always regenerates
`dist/` from the current `src/` tree before loading JavaScript, so a stale
checked-in output cannot satisfy conformance.
