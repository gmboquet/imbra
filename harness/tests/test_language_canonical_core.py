"""Direct coverage for the core canonical value model in imbra.language.canonical.

Every other test touching this module only exercises it indirectly (via the chunk
codec, or via a downstream artifact that happens to canonicalize something). The
module's own docstring calls it "the normative implementation" that every semantic
hash domain in imbra-math must derive digest bytes from, and section 8.1/9 of the
governing plan requires stable, matchable error *categories* for each failure mode
(depth/size/item limits, non-finite floats, unsafe integers, duplicate keys,
non-canonical input bytes). None of that had a dedicated, direct test before this
file: a regression that silently loosened any of these checks (e.g. accepting NaN,
letting an unsorted-key payload round-trip as "canonical", or dropping the depth
limit) would not have failed any existing test.
"""

from __future__ import annotations

import math

import pytest

from imbra.language import canonical

# --- normalize(): scalar rules -------------------------------------------------


def test_normalize_collapses_signed_zero() -> None:
    assert canonical.normalize(-0.0) == 0.0
    assert math.copysign(1.0, canonical.normalize(-0.0)) == 1.0


def test_normalize_rejects_non_finite_floats() -> None:
    for value in (float("nan"), float("inf"), float("-inf")):
        with pytest.raises(canonical.NonFiniteValueError):
            canonical.normalize(value)


def test_normalize_rejects_unsafe_integers() -> None:
    with pytest.raises(canonical.UnsafeIntegerError):
        canonical.normalize(canonical.MAX_SAFE_INTEGER + 1)
    with pytest.raises(canonical.UnsafeIntegerError):
        canonical.normalize(-canonical.MAX_SAFE_INTEGER - 1)
    # Boundary values themselves are fine.
    assert canonical.normalize(canonical.MAX_SAFE_INTEGER) == canonical.MAX_SAFE_INTEGER
    assert canonical.normalize(-canonical.MAX_SAFE_INTEGER) == -canonical.MAX_SAFE_INTEGER


def test_normalize_nfc_normalizes_strings() -> None:
    decomposed = "é"  # "e" + combining acute accent
    precomposed = "é"  # precomposed "e-acute"
    assert canonical.normalize(decomposed) == precomposed


def test_normalize_rejects_unpaired_surrogates() -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.normalize("\ud800")


def test_normalize_rejects_unsupported_types() -> None:
    for value in ({1, 2, 3}, b"bytes", object()):
        with pytest.raises(canonical.UnsupportedTypeError):
            canonical.normalize(value)


# --- normalize(): map rules ------------------------------------------------------


def test_normalize_rejects_non_string_map_keys() -> None:
    with pytest.raises(canonical.NonStringKeyError):
        canonical.normalize({1: "a"})


def test_normalize_rejects_bool_map_keys() -> None:
    # bool is a subclass of int in Python; canonical maps must not silently accept it.
    with pytest.raises(canonical.NonStringKeyError):
        canonical.normalize({True: "a"})


def test_normalize_rejects_keys_colliding_after_nfc() -> None:
    with pytest.raises(canonical.DuplicateKeyError):
        canonical.normalize({"é": 1, "é": 2})


def test_normalize_sorts_keys_by_utf8_byte_order() -> None:
    value = {"banana": 1, "apple": 2, "ab": 3, "b": 4}
    result = canonical.normalize(value)
    assert list(result.keys()) == sorted(value.keys(), key=lambda k: k.encode("utf-8"))
    assert list(result.keys()) == ["ab", "apple", "b", "banana"]


# --- normalize(): limits ---------------------------------------------------------


def test_normalize_enforces_max_depth() -> None:
    limits = canonical.CanonicalLimits(max_depth=2)
    shallow = [[1]]
    canonical.normalize(shallow, limits=limits)  # depth 2, within limit
    deep = [[[1]]]
    with pytest.raises(canonical.LimitExceededError):
        canonical.normalize(deep, limits=limits)


def test_normalize_enforces_max_string_length() -> None:
    limits = canonical.CanonicalLimits(max_string_length=3)
    canonical.normalize("abc", limits=limits)
    with pytest.raises(canonical.LimitExceededError):
        canonical.normalize("abcd", limits=limits)


def test_normalize_enforces_max_container_items_for_lists_and_maps() -> None:
    limits = canonical.CanonicalLimits(max_container_items=2)
    canonical.normalize([1, 2], limits=limits)
    with pytest.raises(canonical.LimitExceededError):
        canonical.normalize([1, 2, 3], limits=limits)
    canonical.normalize({"a": 1, "b": 2}, limits=limits)
    with pytest.raises(canonical.LimitExceededError):
        canonical.normalize({"a": 1, "b": 2, "c": 3}, limits=limits)


# --- encode_bytes() ---------------------------------------------------------------


def test_encode_bytes_produces_minimal_sorted_utf8() -> None:
    value = {"b": 1, "a": [1, 2, 3]}
    encoded = canonical.encode_bytes(value)
    assert encoded == b'{"a":[1,2,3],"b":1}'


def test_encode_bytes_enforces_max_bytes() -> None:
    limits = canonical.CanonicalLimits(max_bytes=10)
    with pytest.raises(canonical.LimitExceededError):
        canonical.encode_bytes({"key": "a value definitely longer than ten bytes"}, limits=limits)


# --- canonical_digest() ------------------------------------------------------------


def test_canonical_digest_matches_direct_sha256() -> None:
    import hashlib

    value = {"x": 1}
    expected = hashlib.sha256(canonical.encode_bytes(value)).hexdigest()
    assert canonical.canonical_digest(value) == expected


def test_canonical_digest_rejects_unsupported_algorithm() -> None:
    with pytest.raises(ValueError):
        canonical.canonical_digest({"x": 1}, algorithm="md5")


def test_canonical_digest_is_order_independent_for_maps() -> None:
    assert canonical.canonical_digest({"a": 1, "b": 2}) == canonical.canonical_digest({"b": 2, "a": 1})


# --- decode_bytes() ----------------------------------------------------------------


def test_decode_bytes_round_trips_normalized_value() -> None:
    value = {"a": [1, 2, {"nested": True}], "b": None}
    encoded = canonical.encode_bytes(value)
    assert canonical.decode_bytes(encoded) == value


def test_decode_bytes_rejects_invalid_utf8() -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.decode_bytes(b"\xff\xfe")


def test_decode_bytes_rejects_invalid_json_syntax() -> None:
    with pytest.raises(canonical.MalformedInputError):
        canonical.decode_bytes(b"{not json}")


def test_decode_bytes_rejects_duplicate_object_keys() -> None:
    with pytest.raises(canonical.DuplicateKeyError):
        canonical.decode_bytes(b'{"a":1,"a":2}', require_canonical_form=False)


def test_decode_bytes_rejects_bare_non_finite_literals() -> None:
    for token in (b'{"x":NaN}', b'{"x":Infinity}', b'{"x":-Infinity}'):
        with pytest.raises(canonical.MalformedInputError):
            canonical.decode_bytes(token, require_canonical_form=False)


def test_decode_bytes_enforces_max_bytes_before_parsing() -> None:
    limits = canonical.CanonicalLimits(max_bytes=4)
    with pytest.raises(canonical.LimitExceededError):
        canonical.decode_bytes(b'{"a":1}', limits=limits)


def test_decode_bytes_rejects_non_canonical_unsorted_keys_by_default() -> None:
    # Valid JSON, but keys are not UTF-8 sorted -- not the canonical encoding.
    non_canonical = b'{"b":1,"a":2}'
    with pytest.raises(canonical.NonCanonicalFormError):
        canonical.decode_bytes(non_canonical)
    # A lenient caller can still recover the (now-canonical) value.
    value = canonical.decode_bytes(non_canonical, require_canonical_form=False)
    assert value == {"a": 2, "b": 1}


def test_decode_bytes_rejects_non_canonical_whitespace_by_default() -> None:
    non_canonical = b'{"a": 1}'
    with pytest.raises(canonical.NonCanonicalFormError):
        canonical.decode_bytes(non_canonical)
    assert canonical.decode_bytes(non_canonical, require_canonical_form=False) == {"a": 1}


def test_decode_bytes_accepts_the_bytes_encode_bytes_produces() -> None:
    value = {"z": 1, "a": [3, 2, 1], "m": {"k": "v"}}
    encoded = canonical.encode_bytes(value)
    # require_canonical_form defaults to True; must not raise.
    assert canonical.decode_bytes(encoded) == value


# --- is_canonical_form() ------------------------------------------------------------


def test_is_canonical_form_true_for_canonical_encoding() -> None:
    encoded = canonical.encode_bytes({"a": 1, "b": [1, 2]})
    assert canonical.is_canonical_form(encoded) is True


def test_is_canonical_form_false_for_non_canonical_or_invalid_input() -> None:
    assert canonical.is_canonical_form(b'{"b":1,"a":2}') is False  # unsorted keys
    assert canonical.is_canonical_form(b'{"a": 1}') is False  # insignificant whitespace
    assert canonical.is_canonical_form(b"not json") is False
    assert canonical.is_canonical_form(b'{"x":NaN}') is False
