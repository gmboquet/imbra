"""A generic :class:`~imbra.security.enforcement.EffectTransaction` adapter.

Most real side effects in this codebase are implemented as a single,
immediately visible mutation with no separate prepare/commit split.
``imbra.security.enforcement.PolicyEnforcementPoint`` refuses a bare
callable for exactly this reason: "a raw callback that may already have
produced an irreversible effect is not an enforcement boundary."

:class:`CallableEffectTransaction` is the smallest honest bridge between an
existing unauthenticated mutation and the enforcement boundary's
prepare/commit/rollback contract. It does not manufacture two-phase
semantics a call site does not have -- it requires the integrator to supply
a real ``commit`` and a real ``rollback`` explicitly, and it never lets
``prepare`` perform the externally visible mutation. A call site that
cannot actually undo its effect must say so in its ``rollback`` callable
(for example by recording an incident) rather than returning silently and
letting a later ``verify_receipt`` be the only signal that something is
wrong.
"""

from __future__ import annotations

from collections.abc import Callable

from imbra.security.core import SecurityError


class CallableEffectTransaction:
    """Adapts prepare/commit/rollback callables to the ``EffectTransaction`` contract.

    ``prepare`` computes and returns the unique, non-blank output artifact
    identities the effect will admit; it must not publish anything
    externally visible. ``commit`` receives those output identities and
    performs the real mutation. ``rollback`` takes no arguments, must be
    idempotent, and must be safe to call whether ``commit`` ran or not: the
    enforcement boundary calls it both to release a prepared-but-never
    -committed reservation (a pre-commit abort, e.g. a revoked credential
    discovered between ``prepare`` and the final authorization recheck) and
    to compensate for a commit whose receipt/audit path later failed (a
    post-commit compensation).
    """

    def __init__(
        self,
        *,
        prepare: Callable[[], tuple[str, ...]],
        commit: Callable[[tuple[str, ...]], None],
        rollback: Callable[[], None],
    ) -> None:
        if not callable(prepare) or not callable(commit) or not callable(rollback):
            raise SecurityError(
                "CallableEffectTransaction requires real prepare, commit, and rollback callables"
            )
        self._prepare_fn = prepare
        self._commit_fn = commit
        self._rollback_fn = rollback
        self._prepared_outputs: tuple[str, ...] | None = None
        self._committed = False

    @property
    def prepared_outputs(self) -> tuple[str, ...] | None:
        return self._prepared_outputs

    @property
    def committed(self) -> bool:
        return self._committed

    def prepare(self) -> tuple[str, ...]:
        outputs = self._prepare_fn()
        self._prepared_outputs = outputs
        return outputs

    def commit(self) -> None:
        if self._prepared_outputs is None:
            raise SecurityError("commit called before a successful prepare")
        self._commit_fn(self._prepared_outputs)
        self._committed = True

    def rollback(self) -> None:
        self._rollback_fn()


__all__ = ["CallableEffectTransaction"]
