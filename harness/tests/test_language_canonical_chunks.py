"""Fail-closed validation for the chunked-artifact codec in imbra.language.canonical.

A ``ChunkManifest`` used to accept any field values with no validation, and
``decode_chunks`` never checked that a manifest's ``encoding_version`` matched
the encoding rules actually implemented by the running code. That let a
manifest produced under a different (past or future) canonicalization ruleset
be silently reassembled and hashed as if it were current -- exactly the
"incomparable across versions by construction" guarantee the module's
docstring promises, but does not enforce for the chunk codec.
"""

from __future__ import annotations

import dataclasses

import pytest

from imbra.language import canonical


def test_decode_chunks_rejects_mismatched_encoding_version() -> None:
    value = {"a": 1, "b": [1, 2, 3], "c": "text"}
    chunks = list(canonical.iter_encode_chunks(value, chunk_size=4))
    manifest = canonical.build_manifest(chunks, chunk_size=4)
    assert manifest.encoding_version == canonical.CANONICAL_ENCODING_VERSION

    forged = dataclasses.replace(manifest, encoding_version="imbra-canonical-json/999")
    with pytest.raises(canonical.MalformedInputError):
        canonical.decode_chunks(iter(chunks), forged)


def test_decode_chunks_accepts_matching_encoding_version() -> None:
    value = {"x": [1, 2, {"y": "z"}]}
    chunks = list(canonical.iter_encode_chunks(value, chunk_size=8))
    manifest = canonical.build_manifest(chunks, chunk_size=8)
    assert canonical.decode_chunks(iter(chunks), manifest) == value


def test_decode_chunks_rejects_non_manifest() -> None:
    chunks = list(canonical.iter_encode_chunks({}))
    with pytest.raises(canonical.MalformedInputError):
        canonical.decode_chunks(iter(chunks), object())  # type: ignore[arg-type]


VALID_HASH = "a" * 64


def test_chunk_manifest_rejects_empty_encoding_version() -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.ChunkManifest(
            encoding_version="",
            content_hash=VALID_HASH,
            total_bytes=0,
            chunk_size=64,
            chunk_hashes=(),
        )


@pytest.mark.parametrize(
    "bad_hash",
    [
        "not-hex" + "a" * 56,  # non-hex characters
        "a" * 63,  # too short
        "a" * 65,  # too long
        "A" * 64,  # uppercase not canonical
        12345,  # wrong type
    ],
)
def test_chunk_manifest_rejects_malformed_content_hash(bad_hash: object) -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.ChunkManifest(
            encoding_version=canonical.CANONICAL_ENCODING_VERSION,
            content_hash=bad_hash,  # type: ignore[arg-type]
            total_bytes=0,
            chunk_size=64,
            chunk_hashes=(),
        )


def test_chunk_manifest_rejects_malformed_chunk_hash_entries() -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.ChunkManifest(
            encoding_version=canonical.CANONICAL_ENCODING_VERSION,
            content_hash=VALID_HASH,
            total_bytes=0,
            chunk_size=64,
            chunk_hashes=(VALID_HASH, "short"),
        )


@pytest.mark.parametrize("total_bytes", [-1, True, 1.5, "10"])
def test_chunk_manifest_rejects_invalid_total_bytes(total_bytes: object) -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.ChunkManifest(
            encoding_version=canonical.CANONICAL_ENCODING_VERSION,
            content_hash=VALID_HASH,
            total_bytes=total_bytes,  # type: ignore[arg-type]
            chunk_size=64,
            chunk_hashes=(),
        )


@pytest.mark.parametrize("chunk_size", [0, -1, True, 1.5, "64"])
def test_chunk_manifest_rejects_invalid_chunk_size(chunk_size: object) -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.ChunkManifest(
            encoding_version=canonical.CANONICAL_ENCODING_VERSION,
            content_hash=VALID_HASH,
            total_bytes=0,
            chunk_size=chunk_size,  # type: ignore[arg-type]
            chunk_hashes=(),
        )


def test_chunk_manifest_normalizes_chunk_hashes_to_tuple() -> None:
    manifest = canonical.ChunkManifest(
        encoding_version=canonical.CANONICAL_ENCODING_VERSION,
        content_hash=VALID_HASH,
        total_bytes=0,
        chunk_size=64,
        chunk_hashes=[VALID_HASH, VALID_HASH],
    )
    assert manifest.chunk_hashes == (VALID_HASH, VALID_HASH)
    assert isinstance(manifest.chunk_hashes, tuple)


# --- decode_chunks reassembly-time tamper/corruption detection.
#
# The tests above cover a manifest's *own* field validation (built once, before
# any chunk has streamed in). None of them exercise decode_chunks's actual
# streaming checks -- the ones that catch a corrupted, truncated, extended, or
# substituted chunk stream *against* an otherwise well-formed manifest. Those
# branches (canonical.py lines ~420-435) had zero test coverage: a bug there
# would silently let a tampered artifact reassemble as if it were genuine.


def _manifest_and_chunks(value: object, *, chunk_size: int = 4) -> tuple[canonical.ChunkManifest, list[bytes]]:
    chunks = list(canonical.iter_encode_chunks(value, chunk_size=chunk_size))
    manifest = canonical.build_manifest(chunks, chunk_size=chunk_size)
    return manifest, chunks


def test_decode_chunks_rejects_corrupted_chunk_bytes() -> None:
    manifest, chunks = _manifest_and_chunks({"a": 1, "b": [1, 2, 3], "c": "text"})
    assert len(chunks) > 1  # sanity: corruption must land mid-stream, not on the last chunk
    tampered = list(chunks)
    tampered[0] = bytes((tampered[0][0] ^ 0xFF,)) + tampered[0][1:]
    with pytest.raises(canonical.MalformedInputError, match="does not match its manifest hash"):
        canonical.decode_chunks(iter(tampered), manifest)


def test_decode_chunks_rejects_truncated_stream() -> None:
    manifest, chunks = _manifest_and_chunks({"a": 1, "b": [1, 2, 3], "c": "text"})
    assert len(chunks) > 1
    with pytest.raises(canonical.MalformedInputError, match="shorter than the manifest declares"):
        canonical.decode_chunks(iter(chunks[:-1]), manifest)


def test_decode_chunks_rejects_stream_longer_than_manifest() -> None:
    manifest, chunks = _manifest_and_chunks({"a": 1})
    extra_chunk = list(canonical.iter_encode_chunks({"z": 9}, chunk_size=4))[0]
    with pytest.raises(canonical.MalformedInputError, match="longer than the manifest declares"):
        canonical.decode_chunks(iter([*chunks, extra_chunk]), manifest)


def test_decode_chunks_rejects_total_bytes_mismatch() -> None:
    manifest, chunks = _manifest_and_chunks({"a": 1, "b": [1, 2, 3], "c": "text"})
    forged = dataclasses.replace(manifest, total_bytes=manifest.total_bytes + 1)
    with pytest.raises(canonical.MalformedInputError, match="reassembled byte length does not match"):
        canonical.decode_chunks(iter(chunks), forged)


def test_decode_chunks_rejects_content_hash_mismatch() -> None:
    manifest, chunks = _manifest_and_chunks({"a": 1, "b": [1, 2, 3], "c": "text"})
    forged = dataclasses.replace(manifest, content_hash=VALID_HASH)
    with pytest.raises(canonical.MalformedInputError, match="reassembled content hash does not match"):
        canonical.decode_chunks(iter(chunks), forged)


def test_decode_chunks_rejects_stream_exceeding_max_bytes() -> None:
    manifest, chunks = _manifest_and_chunks({"a": 1, "b": [1, 2, 3], "c": "text", "d": "more padding text"})
    tight_limits = dataclasses.replace(canonical.DEFAULT_LIMITS, max_bytes=manifest.total_bytes - 1)
    with pytest.raises(canonical.LimitExceededError, match="max_bytes"):
        canonical.decode_chunks(iter(chunks), manifest, limits=tight_limits)


def test_decode_chunks_accepts_genuine_stream_after_negative_checks() -> None:
    # Companion to the rejection tests above: confirms the same manifest/chunk
    # pair that trips every corruption check still round-trips cleanly when
    # untampered, so the negative tests aren't passing for the wrong reason.
    value = {"a": 1, "b": [1, 2, 3], "c": "text"}
    manifest, chunks = _manifest_and_chunks(value)
    assert canonical.decode_chunks(iter(chunks), manifest) == value
