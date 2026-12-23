"""Optional adapter from a mutation callback to local policy enforcement.

A caller that chooses to use :mod:`imbra.security` can package a typed
admission request, credential chain, mutation, and inverse operation into one
transactional call. Runtime and Knowledge do not depend on this adapter; it is
an environment-facing utility behind their normal typed boundaries.
"""

from __future__ import annotations

from collections.abc import Callable

from imbra.security.enforcement import (
    AdmissionReceipt,
    AdmissionRequest,
    AuthorityCredential,
    PolicyEnforcementPoint,
)
from imbra.security.transactions import CallableEffectTransaction


def enforce_admission(
    enforcement: PolicyEnforcementPoint,
    request: AdmissionRequest,
    *,
    credentials: tuple[AuthorityCredential, ...],
    apply: Callable[[], None],
    undo: Callable[[], None],
    decided_at: str,
    completed_at: str,
) -> AdmissionReceipt:
    """Bind an existing unauthenticated admission side effect to full enforcement.

    ``apply`` performs the real mutation a call site already has (for
    example a closure over ``spaces.publish(substrate, ids, to=scope,
    by=actor)`` or ``governance.approve(...)``); it is invoked only from
    inside :meth:`PolicyEnforcementPoint.execute`'s fail-closed commit
    section, after actor, authority, policy, epoch, and revocation have all
    been (re)checked. ``undo`` must reverse ``apply``. It is called both if
    a later recheck aborts before ``apply`` ever ran (a no-op is fine then)
    and if the receipt/audit path fails after ``apply`` ran (a real
    compensation is required then). A call site with no real inverse must
    pass an ``undo`` that makes that failure loud -- raising, paging, or
    recording an incident -- rather than one that silently returns and
    leaves ``verify_receipt`` as the only future signal that history and
    state disagree.

    The admitted output artifact identities default to
    ``request.artifact_ids``: an admission is understood here as making
    already-identified artifacts visible in a new target state or scope,
    not minting new artifact identity.
    """

    transaction = CallableEffectTransaction(
        prepare=lambda: request.artifact_ids,
        commit=lambda _outputs: apply(),
        rollback=undo,
    )
    return enforcement.admit(
        request,
        credentials=credentials,
        transaction=transaction,
        decided_at=decided_at,
        completed_at=completed_at,
    )


__all__ = ["enforce_admission"]
