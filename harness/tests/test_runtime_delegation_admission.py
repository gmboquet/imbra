"""Tests that ``DelegationGrant.admitted_by`` requires a real, authenticated
identity rather than a bare, unauthenticated string.

``DelegationGrant.admitted_by`` is now
``imbra.security.core.Principal``, and the only sanctioned construction
path, :func:`imbra.runtime.delegation.admit_delegation`, performs real
signature verification against a trusted key set and resolves the admitting
principal through an authenticated ``PrincipalRegistry``.
"""

from __future__ import annotations

import unittest

from imbra.language import Authority, Effect, Problem, ResourceBudget
from imbra.runtime.delegation import (
    DelegationError,
    DelegationGrant,
    DelegationProfile,
    DelegationRequest,
    admit_delegation,
)
from imbra.security import (
    AuthorityGrant,
    InMemoryPrincipalRegistry,
    Principal,
    PrincipalKind,
    SigningKeyRing,
    issue_root_credential,
)

START = "2026-07-18T00:00:00Z"
NOW = "2026-07-18T01:00:00Z"
LATER = "2027-07-18T00:00:00Z"
FAR_FUTURE = "2030-01-01T00:00:00Z"


def _delegation_request() -> DelegationRequest:
    parent_authority = Authority(readable_scopes=("context",), allowed_effects=(Effect.READ,))
    parent = Problem(
        "parent",
        "objective",
        "schema",
        {"required": True},
        authority=parent_authority,
        budget=ResourceBudget(tokens=100, child_depth=2),
    )
    child = Problem(
        "child",
        "objective",
        "schema",
        {"required": True},
        authority=parent_authority,
        budget=ResourceBudget(tokens=10, child_depth=1),
        parent_problem_id="parent",
    )
    profile = DelegationProfile(
        "research",
        ("retrieve",),
        ("lookup",),
        parent_authority,
        ResourceBudget(tokens=20, child_depth=1),
    )
    return DelegationRequest("d1", "work", parent, child, profile, (), 1)


def _keys(*, tenant_id: str = "tenant-a") -> SigningKeyRing:
    keys = SigningKeyRing()
    keys.generate("authority-key", tenant_id=tenant_id, purpose="authority", valid_from=START, valid_until=LATER)
    return keys


def _grant(*, tenant_id: str = "tenant-a", subject_id: str = "worker-1") -> AuthorityGrant:
    return AuthorityGrant(
        "grant-1",
        subject_id,
        tenant_id,
        ("delegation:admit",),
        (f"{tenant_id}:delegation:*",),
        "policy-v1",
        "architecture-v1",
        START,
        LATER,
    )


def _registry(*, tenant_id: str = "tenant-a", principal_id: str = "worker-1", enabled: bool = True):
    principal = Principal(principal_id, tenant_id, PrincipalKind.WORKLOAD, (), enabled)
    return InMemoryPrincipalRegistry("registry-1", (principal,))


class DelegationGrantRejectsUnauthenticatedAdmissionTest(unittest.TestCase):
    """The core required proof: a bare / forged string cannot become
    ``admitted_by`` just by constructing ``DelegationGrant`` directly."""

    def test_a_bare_string_is_rejected(self) -> None:
        request = _delegation_request()
        with self.assertRaises(DelegationError):
            DelegationGrant(
                request=request,
                child_work_id="child-work-1",
                admitted_by="worker-1",  # type: ignore[arg-type]
                credential_digest="0" * 64,
            )

    def test_an_empty_string_is_rejected(self) -> None:
        request = _delegation_request()
        with self.assertRaises(DelegationError):
            DelegationGrant(
                request=request,
                child_work_id="child-work-1",
                admitted_by="",  # type: ignore[arg-type]
                credential_digest="0" * 64,
            )

    def test_a_disabled_principal_is_rejected_even_when_constructed_directly(self) -> None:
        request = _delegation_request()
        disabled = Principal("worker-1", "tenant-a", PrincipalKind.WORKLOAD, (), False)
        with self.assertRaises(DelegationError):
            DelegationGrant(
                request=request,
                child_work_id="child-work-1",
                admitted_by=disabled,
                credential_digest="0" * 64,
            )

    def test_a_malformed_credential_digest_is_rejected(self) -> None:
        request = _delegation_request()
        enabled = Principal("worker-1", "tenant-a", PrincipalKind.WORKLOAD)
        with self.assertRaises(DelegationError):
            DelegationGrant(
                request=request,
                child_work_id="child-work-1",
                admitted_by=enabled,
                credential_digest="not-a-real-digest",
            )

    def test_missing_child_work_id_is_still_rejected(self) -> None:
        request = _delegation_request()
        enabled = Principal("worker-1", "tenant-a", PrincipalKind.WORKLOAD)
        with self.assertRaises(DelegationError):
            DelegationGrant(
                request=request,
                child_work_id="",
                admitted_by=enabled,
                credential_digest="0" * 64,
            )


class AdmitDelegationTest(unittest.TestCase):
    """Proves ``admit_delegation`` performs real authentication, not a
    pass-through, before a ``DelegationGrant`` can exist."""

    def test_a_validly_signed_credential_produces_a_grant_bound_to_the_real_principal(self) -> None:
        request = _delegation_request()
        keys = _keys()
        grant = _grant()
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="authority-key",
        )
        registry = _registry()

        result = admit_delegation(
            request,
            child_work_id="child-work-1",
            credential=credential,
            principal_registry=registry,
            signing_keys=keys,
            trusted_authority_key_ids=frozenset({"authority-key"}),
            tenant_id="tenant-a",
            decided_at=NOW,
        )

        self.assertIsInstance(result, DelegationGrant)
        self.assertEqual(result.admitted_by.id, "worker-1")
        self.assertEqual(result.admitted_by.tenant_id, "tenant-a")
        self.assertTrue(result.admitted_by.enabled)
        self.assertEqual(result.credential_digest, credential.identity)
        self.assertEqual(result.child_work_id, "child-work-1")

    def test_rejects_a_credential_signed_by_an_untrusted_key(self) -> None:
        """The essence of forgery: a credential that claims the right
        key_id but was actually signed by a different private key."""

        request = _delegation_request()
        grant = _grant()

        forger_keys = _keys()  # a different SigningKeyRing / private key ...
        forged_credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=forger_keys,
            key_id="authority-key",  # ... claiming the same key_id string.
        )

        trusted_keys = _keys()  # the real trusted ring, its own "authority-key"

        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=forged_credential,
                principal_registry=_registry(),
                signing_keys=trusted_keys,
                trusted_authority_key_ids=frozenset({"authority-key"}),
                tenant_id="tenant-a",
                decided_at=NOW,
            )

    def test_rejects_a_key_id_outside_the_trusted_set(self) -> None:
        request = _delegation_request()
        keys = SigningKeyRing()
        keys.generate("some-other-key", tenant_id="tenant-a", purpose="authority", valid_from=START, valid_until=LATER)
        grant = _grant()
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="some-other-key",
        )
        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=credential,
                principal_registry=_registry(),
                signing_keys=keys,
                trusted_authority_key_ids=frozenset({"authority-key"}),
                tenant_id="tenant-a",
                decided_at=NOW,
            )

    def test_rejects_an_unregistered_principal(self) -> None:
        request = _delegation_request()
        keys = _keys()
        grant = _grant(subject_id="ghost-worker")
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="authority-key",
        )
        # registry only knows "worker-1", not "ghost-worker"
        registry = _registry(principal_id="worker-1")
        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=credential,
                principal_registry=registry,
                signing_keys=keys,
                trusted_authority_key_ids=frozenset({"authority-key"}),
                tenant_id="tenant-a",
                decided_at=NOW,
            )

    def test_rejects_a_disabled_principal(self) -> None:
        request = _delegation_request()
        keys = _keys()
        grant = _grant()
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="authority-key",
        )
        registry = _registry(enabled=False)
        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=credential,
                principal_registry=registry,
                signing_keys=keys,
                trusted_authority_key_ids=frozenset({"authority-key"}),
                tenant_id="tenant-a",
                decided_at=NOW,
            )

    def test_rejects_a_credential_from_a_different_tenant(self) -> None:
        request = _delegation_request()
        keys = _keys(tenant_id="tenant-b")
        grant = _grant(tenant_id="tenant-b")
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="authority-key",
        )
        registry = _registry(tenant_id="tenant-b")
        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=credential,
                principal_registry=registry,
                signing_keys=keys,
                trusted_authority_key_ids=frozenset({"authority-key"}),
                tenant_id="tenant-a",  # caller asserts the wrong tenant
                decided_at=NOW,
            )

    def test_rejects_an_expired_credential(self) -> None:
        request = _delegation_request()
        keys = _keys()
        grant = _grant()
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="authority-key",
        )
        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=credential,
                principal_registry=_registry(),
                signing_keys=keys,
                trusted_authority_key_ids=frozenset({"authority-key"}),
                tenant_id="tenant-a",
                decided_at=FAR_FUTURE,  # after grant.expires_at
            )

    def test_rejects_a_not_yet_valid_credential(self) -> None:
        request = _delegation_request()
        keys = _keys()
        grant = _grant()
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="authority-key",
        )
        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=credential,
                principal_registry=_registry(),
                signing_keys=keys,
                trusted_authority_key_ids=frozenset({"authority-key"}),
                tenant_id="tenant-a",
                decided_at="2020-01-01T00:00:00Z",  # before grant.issued_at
            )

    def test_rejects_an_empty_trusted_key_set(self) -> None:
        request = _delegation_request()
        keys = _keys()
        grant = _grant()
        credential = issue_root_credential(
            grant,
            credential_id="cred-1",
            issuer_id="root",
            signer=keys,
            key_id="authority-key",
        )
        with self.assertRaises(DelegationError):
            admit_delegation(
                request,
                child_work_id="child-work-1",
                credential=credential,
                principal_registry=_registry(),
                signing_keys=keys,
                trusted_authority_key_ids=frozenset(),
                tenant_id="tenant-a",
                decided_at=NOW,
            )


if __name__ == "__main__":
    unittest.main()
