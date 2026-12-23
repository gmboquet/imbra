"""Support separately installed scientific verifiers without importing them at startup."""

from importlib import import_module


def _compiler():
    try:
        import_module("scicert")
    except ModuleNotFoundError as exc:
        if exc.name == "scicert":
            return None
        raise
    from scicert.language.v1 import compiler

    for name in ("compile_source", "run_compiled", "replay_source"):
        if not callable(getattr(compiler, name, None)):
            raise ImportError("The installed SciCert compiler does not provide the required replay API.")
    return compiler


def scicert_available() -> bool:
    """Only an absent top-level package is optional. A broken installation must fail closed."""
    try:
        return _compiler() is not None
    except ImportError:
        raise
    except Exception as exc:
        # A separately installed package may fail during initialization. Keep diagnostics private.
        raise ImportError("The installed SciCert checker could not load.") from exc
