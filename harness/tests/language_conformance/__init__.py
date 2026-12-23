"""Support package for the LAN-04 protocol conformance-fixture runner.

This package is test-only support code, not part of the published
``imbra.language`` surface. It exists so ``tests/test_language_protocol_conformance.py``
can validate every fixture in ``protocols/v1/fixtures/`` (and the top-level
``protocols/v1/quantitative-semantics-v1.json`` reference fixture) against its
published JSON Schema and, for the language- and semantics-owned value types,
against round-trip canonical (de)serialization in ``imbra.language``.
"""
