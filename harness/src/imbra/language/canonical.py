"""Canonical encoding, decoding, and chunked artifacts.

Use encode_bytes and canonical_digest for semantic identity. The wire format
supports null, booleans, safe integers, finite doubles, strings, ordered
sequences and maps with unique string keys sorted by UTF-8 byte order.
"""

from __future__ import annotations

import hashlib
import json
import math
import unicodedata
from collections.abc import Iterable, Iterator, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

__all__ = [
    "CANONICAL_ENCODING_VERSION",
    "MAX_SAFE_INTEGER",
    "CanonicalizationError",
    "NonFiniteValueError",
    "NonStringKeyError",
    "DuplicateKeyError",
    "UnsupportedTypeError",
    "UnsafeIntegerError",
    "LimitExceededError",
    "MalformedInputError",
    "NonCanonicalFormError",
    "CanonicalLimits",
    "DEFAULT_LIMITS",
    "normalize",
    "encode_bytes",
    "canonical_digest",
    "decode_bytes",
    "is_canonical_form",
    "DEFAULT_CHUNK_SIZE",
    "ChunkManifest",
    "iter_encode_chunks",
    "build_manifest",
    "decode_chunks",
]

#: Bumped whenever a canonicalization *rule* changes (not when new value kinds are
#: added additively). Hash domains that embed this string (decision B2) become
#: incomparable across versions by construction.
CANONICAL_ENCODING_VERSION = "imbra-canonical-json/1"

#: Node's/JS's Number.MAX_SAFE_INTEGER. Integers outside this range are rejected (see
#: :class:`UnsafeIntegerError`) rather than silently risking precision loss in a
#: non-Python reader that parses JSON numbers as float64. Arbitrary-precision exact
#: literals get a dedicated tagged representation under decision B6, not a bare
#: JSON integer token.
MAX_SAFE_INTEGER = (1 << 53) - 1


class CanonicalizationError(ValueError):
    """Base class for every canonical-encoding failure.

    Subclasses give callers a stable, matchable error *category* (section 8.1 of the
    plan: "stable error categories"), rather than forcing them to parse message text.
    """


class NonFiniteValueError(CanonicalizationError):
    """A float value was NaN or +/-infinity."""


class NonStringKeyError(CanonicalizationError):
    """A map had a non-string key."""


class DuplicateKeyError(CanonicalizationError):
    """A map had two keys that collide once Unicode-normalized."""


class UnsupportedTypeError(CanonicalizationError):
    """A value is not part of the canonical value model.

    In particular: no live callables, no arbitrary objects. If extensibility is
    needed, use a registered, named, string-keyed mechanism (an explicit schema/type
    field carrying data), never a Python object reference.
    """


class UnsafeIntegerError(CanonicalizationError):
    """An integer falls outside the cross-language-safe range."""


class LimitExceededError(CanonicalizationError):
    """A conforming reader/writer safety limit (depth, size, item count) was hit.

    Distinguished from :class:`MalformedInputError` per section 9 of the plan: a
    resource-limited decode must not report an artifact as *invalid* when it is
    merely *unchecked*.
    """


class MalformedInputError(CanonicalizationError):
    """Input bytes are not valid, or not valid canonical, JSON."""


class NonCanonicalFormError(MalformedInputError):
    """Input decodes to a valid value but its bytes are not the canonical encoding."""


@dataclass(frozen=True)
class CanonicalLimits:
    """Safety limits a conforming reader/writer must enforce.

    Defaults are deliberately generous for a mathematical-problem IR (not a giant
    exact-literal or mesh artifact -- see decision B6 for those) while still being
    finite, so adversarial input cannot exhaust memory or the recursion stack.
    """

    max_depth: int = 64
    max_bytes: int = 8 * 1024 * 1024
    max_string_length: int = 1 << 20
    max_container_items: int = 1 << 20


DEFAULT_LIMITS = CanonicalLimits()


def _normalize_key(key: Any, *, limits: CanonicalLimits) -> str:
    if isinstance(key, bool) or not isinstance(key, str):
        raise NonStringKeyError(f"canonical map keys must be strings, got {type(key).__name__}")
    return _normalize_string(key, limits=limits)


def _normalize_string(value: str, *, limits: CanonicalLimits) -> str:
    if len(value) > limits.max_string_length:
        raise LimitExceededError(f"string exceeds max_string_length={limits.max_string_length}")
    for ch in value:
        if 0xD800 <= ord(ch) <= 0xDFFF:
            raise MalformedInputError("canonical strings must not contain unpaired surrogate code points")
    # Unicode normalization form C: two byte-distinct strings that a human reader
    # considers identical (e.g. "e" + combining acute vs precomposed "é") must
    # hash identically. NFC is chosen because it matches the form most authoring
    # tools already emit, minimizing surprise normalization on round-trip.
    return unicodedata.normalize("NFC", value)


def _normalize_float(value: float) -> float:
    if not math.isfinite(value):
        raise NonFiniteValueError(f"canonical values must be finite, got {value!r}")
    if value == 0.0:
        return 0.0  # signed zero is normalized away: -0.0 and 0.0 hash identically
    return value


def _normalize_int(value: int) -> int:
    if not (-MAX_SAFE_INTEGER <= value <= MAX_SAFE_INTEGER):
        raise UnsafeIntegerError(
            f"integer {value} exceeds the cross-language safe range "
            f"[-{MAX_SAFE_INTEGER}, {MAX_SAFE_INTEGER}] (decision B6 covers arbitrary-precision literals)"
        )
    return value


def normalize(value: Any, *, depth: int = 0, limits: CanonicalLimits = DEFAULT_LIMITS) -> Any:
    """Recursively normalize a *plain* Python value into the canonical value model.

    Accepts ``None``, ``bool``, ``int``, ``float``, ``str``, and ``Mapping``/sequence
    containers of the same. Anything else (dataclasses, enums, sets, bytes, live
    objects) must already have been converted to this model by the caller.

    Returns a value built only from ``dict``/``list``/``str``/``int``/``float``/``bool``/
    ``None``, with map keys sorted by UTF-8 byte order (equivalent to code point order
    for the well-formed, surrogate-free Unicode strings this function accepts) and
    Unicode strings in NFC.
    """
    if depth > limits.max_depth:
        raise LimitExceededError(f"canonical value exceeds max_depth={limits.max_depth}")
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return _normalize_int(value)
    if isinstance(value, float):
        return _normalize_float(value)
    if isinstance(value, str):
        return _normalize_string(value, limits=limits)
    if isinstance(value, Mapping):
        if len(value) > limits.max_container_items:
            raise LimitExceededError(f"map exceeds max_container_items={limits.max_container_items}")
        items = [
            (_normalize_key(key, limits=limits), normalize(item, depth=depth + 1, limits=limits))
            for key, item in value.items()
        ]
        keys = [key for key, _ in items]
        if len(keys) != len(set(keys)):
            raise DuplicateKeyError("canonical map keys must be unique once Unicode-normalized")
        items.sort(key=lambda pair: pair[0].encode("utf-8"))
        return dict(items)
    if isinstance(value, (list, tuple)):
        if len(value) > limits.max_container_items:
            raise LimitExceededError(f"sequence exceeds max_container_items={limits.max_container_items}")
        return [normalize(item, depth=depth + 1, limits=limits) for item in value]
    raise UnsupportedTypeError(
        f"value of type {type(value).__name__} is not part of the canonical value model "
        "(no live callables, sets, bytes, or arbitrary objects in a canonical artifact)"
    )


def encode_bytes(value: Any, *, limits: CanonicalLimits = DEFAULT_LIMITS, _pre_normalized: bool = False) -> bytes:
    """Encode a plain-Python value as canonical JSON bytes (UTF-8, sorted keys, minimal separators)."""
    normalized = value if _pre_normalized else normalize(value, limits=limits)
    encoded = json.dumps(
        normalized,
        ensure_ascii=False,
        allow_nan=False,
        sort_keys=False,  # already sorted by normalize(); re-sorting would use code point order, not UTF-8 order
        separators=(",", ":"),
    ).encode("utf-8")
    if len(encoded) > limits.max_bytes:
        raise LimitExceededError(f"canonical encoding exceeds max_bytes={limits.max_bytes}")
    return encoded


def canonical_digest(value: Any, *, algorithm: str = "sha256", limits: CanonicalLimits = DEFAULT_LIMITS) -> str:
    """SHA-256 (hex) of the canonical encoding. v1 requires SHA-256; algorithm agility is decision B2."""
    if algorithm != "sha256":
        raise ValueError(f"unsupported hash algorithm {algorithm!r} (v1 requires sha256; see decision B2)")
    return hashlib.sha256(encode_bytes(value, limits=limits)).hexdigest()


def _reject_constant(token: str) -> Any:
    raise MalformedInputError(f"non-finite numeric literal {token!r} is not permitted in canonical JSON")


def decode_bytes(
    data: bytes,
    *,
    limits: CanonicalLimits = DEFAULT_LIMITS,
    require_canonical_form: bool = True,
) -> Any:
    """Strictly decode canonical JSON bytes back into a plain-Python value.

    Rejects (as :class:`MalformedInputError` or a more specific subclass): invalid
    UTF-8, invalid JSON syntax, duplicate object keys, and bare ``NaN``/``Infinity``/
    ``-Infinity`` literals. When ``require_canonical_form`` (the default), also rejects
    input whose bytes are not already byte-identical to their own canonical
    re-encoding -- e.g. unsorted keys, insignificant whitespace, or a non-shortest
    float representation -- as :class:`NonCanonicalFormError`. Callers that want a
    lenient reader for user-authored JSON (not a canonical-form audit) should pass
    ``require_canonical_form=False`` and treat the return value, not the input bytes,
    as canonical.

    Safety-limit violations raise :class:`LimitExceededError`, distinct from malformed
    input, per section 9 of the plan.
    """
    if len(data) > limits.max_bytes:
        raise LimitExceededError(f"input exceeds max_bytes={limits.max_bytes}")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as error:
        raise MalformedInputError(f"input is not valid UTF-8: {error}") from error

    def _object_pairs_hook(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
        seen: dict[str, Any] = {}
        for key, item in pairs:
            if key in seen:
                raise DuplicateKeyError(f"duplicate object key {key!r}")
            seen[key] = item
        return seen

    try:
        value = json.loads(text, object_pairs_hook=_object_pairs_hook, parse_constant=_reject_constant)
    except json.JSONDecodeError as error:
        raise MalformedInputError(f"input is not valid JSON: {error}") from error

    normalized = normalize(value, limits=limits)
    if require_canonical_form:
        re_encoded = encode_bytes(normalized, limits=limits, _pre_normalized=True)
        if re_encoded != data:
            raise NonCanonicalFormError("input is valid JSON but is not in canonical form")
    return normalized


def is_canonical_form(data: bytes, *, limits: CanonicalLimits = DEFAULT_LIMITS) -> bool:
    """True iff ``data`` is already exactly its own canonical encoding."""
    try:
        decode_bytes(data, limits=limits, require_canonical_form=True)
    except CanonicalizationError:
        return False
    return True


# --- Chunked / streaming artifact codec (section 4.2 "chunk boundaries and manifest
# hashing"; exercised end to end by the streaming round-trip test decision B1 requires). ---

DEFAULT_CHUNK_SIZE = 64 * 1024

_HEX_DIGITS = frozenset("0123456789abcdef")


def _require_sha256_hex(value: Any, label: str) -> None:
    if not isinstance(value, str) or len(value) != 64 or any(ch not in _HEX_DIGITS for ch in value):
        raise MalformedInputError(f"{label} must be a lowercase 64-character hex sha256 digest")


@dataclass(frozen=True)
class ChunkManifest:
    """Ordered chunk hashes plus enough bookkeeping to verify a reassembled artifact.

    The domain-specific policy for *how* a large exact literal or dense/sparse payload
    should be chunked is decision B6's job; this is the generic, artifact-agnostic
    manifest shape any such policy can sit on top of.
    """

    encoding_version: str
    content_hash: str
    total_bytes: int
    chunk_size: int
    chunk_hashes: tuple[str, ...]

    def __post_init__(self) -> None:
        if not isinstance(self.encoding_version, str) or not self.encoding_version:
            raise MalformedInputError("manifest encoding_version must be a non-empty string")
        _require_sha256_hex(self.content_hash, "manifest content_hash")
        if isinstance(self.total_bytes, bool) or not isinstance(self.total_bytes, int) or self.total_bytes < 0:
            raise MalformedInputError("manifest total_bytes must be a non-negative integer")
        if isinstance(self.chunk_size, bool) or not isinstance(self.chunk_size, int) or self.chunk_size < 1:
            raise MalformedInputError("manifest chunk_size must be a positive integer")
        try:
            chunk_hashes = tuple(self.chunk_hashes)
        except TypeError as error:
            raise MalformedInputError("manifest chunk_hashes must be a sequence of hashes") from error
        for chunk_hash in chunk_hashes:
            _require_sha256_hex(chunk_hash, "manifest chunk hash")
        object.__setattr__(self, "chunk_hashes", chunk_hashes)

    def manifest_hash(self) -> str:
        """The manifest's own canonical digest (``representation_hash`` for this artifact)."""
        return canonical_digest(
            {
                "encoding_version": self.encoding_version,
                "content_hash": self.content_hash,
                "total_bytes": self.total_bytes,
                "chunk_size": self.chunk_size,
                "chunk_hashes": list(self.chunk_hashes),
            }
        )


def iter_encode_chunks(
    value: Any,
    *,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    limits: CanonicalLimits = DEFAULT_LIMITS,
) -> Iterator[bytes]:
    """Yield the canonical encoding of ``value`` as fixed-size byte chunks, in order."""
    if chunk_size < 1:
        raise ValueError("chunk_size must be >= 1")
    data = encode_bytes(value, limits=limits)
    for offset in range(0, len(data), chunk_size):
        yield data[offset : offset + chunk_size]


def build_manifest(chunks: Sequence[bytes], *, chunk_size: int = DEFAULT_CHUNK_SIZE) -> ChunkManifest:
    """Build a :class:`ChunkManifest` for chunks already produced by :func:`iter_encode_chunks`."""
    chunk_hashes = tuple(hashlib.sha256(chunk).hexdigest() for chunk in chunks)
    total_bytes = sum(len(chunk) for chunk in chunks)
    content_hash = hashlib.sha256(b"".join(chunks)).hexdigest()
    return ChunkManifest(
        encoding_version=CANONICAL_ENCODING_VERSION,
        content_hash=content_hash,
        total_bytes=total_bytes,
        chunk_size=chunk_size,
        chunk_hashes=chunk_hashes,
    )


def decode_chunks(
    chunks: Iterable[bytes],
    manifest: ChunkManifest,
    *,
    limits: CanonicalLimits = DEFAULT_LIMITS,
    require_canonical_form: bool = True,
) -> Any:
    """Verify and reassemble a chunked canonical artifact, checking each chunk as it streams in.

    A chunk that fails its manifest hash is rejected immediately (as
    :class:`MalformedInputError`) without buffering or decoding the remainder of the
    stream, and the running byte count is checked against ``limits.max_bytes`` before
    each chunk is appended -- an over-long or truncated/substituted chunk stream is
    caught without ever materializing the full (attacker-controlled) payload size.
    """
    if not isinstance(manifest, ChunkManifest):
        raise MalformedInputError("manifest must be a ChunkManifest")
    if manifest.encoding_version != CANONICAL_ENCODING_VERSION:
        raise MalformedInputError(
            "manifest encoding_version "
            f"{manifest.encoding_version!r} does not match the supported "
            f"encoding {CANONICAL_ENCODING_VERSION!r}"
        )
    buffer = bytearray()
    running = hashlib.sha256()
    chunk_count = 0
    for index, chunk in enumerate(chunks):
        if len(buffer) + len(chunk) > limits.max_bytes:
            raise LimitExceededError(f"chunked artifact exceeds max_bytes={limits.max_bytes}")
        if index >= len(manifest.chunk_hashes):
            raise MalformedInputError("chunk stream is longer than the manifest declares")
        chunk_hash = hashlib.sha256(chunk).hexdigest()
        if chunk_hash != manifest.chunk_hashes[index]:
            raise MalformedInputError(f"chunk {index} does not match its manifest hash")
        running.update(chunk)
        buffer.extend(chunk)
        chunk_count += 1
    if chunk_count != len(manifest.chunk_hashes):
        raise MalformedInputError("chunk stream is shorter than the manifest declares")
    if len(buffer) != manifest.total_bytes:
        raise MalformedInputError("reassembled byte length does not match the manifest")
    if running.hexdigest() != manifest.content_hash:
        raise MalformedInputError("reassembled content hash does not match the manifest")
    return decode_bytes(bytes(buffer), limits=limits, require_canonical_form=require_canonical_form)
