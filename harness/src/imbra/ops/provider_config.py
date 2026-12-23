"""Validated provider configuration containing only opaque credential handles."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from enum import StrEnum
from ipaddress import ip_address
from typing import Any
from urllib.parse import urlsplit

from imbra.ops.secrets import SecretHandle


class ProviderKind(StrEnum):
    OPENAI = "openai"
    ANTHROPIC = "anthropic"


def _endpoint(value: str) -> None:
    parsed = urlsplit(value)
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("provider endpoints may not embed credentials")
    if parsed.scheme == "https" and parsed.hostname:
        return
    if parsed.scheme == "http" and parsed.hostname:
        try:
            if ip_address(parsed.hostname).is_loopback:
                return
        except ValueError:
            if parsed.hostname == "localhost":
                return
    raise ValueError("provider endpoints require HTTPS or an explicit loopback HTTP address")


@dataclass(frozen=True)
class ProviderEndpoint:
    provider_id: str
    kind: ProviderKind
    default_model: str
    endpoint: str
    credential: SecretHandle | None = None
    request_timeout_seconds: float = 30.0
    max_output_tokens: int = 4096

    def __post_init__(self) -> None:
        if not self.provider_id or not self.default_model:
            raise ValueError("provider id and default model are required")
        _endpoint(self.endpoint)
        if not math.isfinite(self.request_timeout_seconds) or self.request_timeout_seconds <= 0:
            raise ValueError("provider timeout must be finite and positive")
        if self.max_output_tokens < 1:
            raise ValueError("provider max_output_tokens must be positive")


@dataclass(frozen=True)
class ProviderConfiguration:
    providers: tuple[ProviderEndpoint, ...]
    default_provider: str

    def __post_init__(self) -> None:
        ids = [provider.provider_id for provider in self.providers]
        if not ids or len(ids) != len(set(ids)):
            raise ValueError("provider configuration requires unique providers")
        if self.default_provider not in ids:
            raise ValueError("default provider is not configured")

    def resolve(self, provider_id: str | None = None) -> ProviderEndpoint:
        wanted = provider_id or self.default_provider
        for provider in self.providers:
            if provider.provider_id == wanted:
                return provider
        raise LookupError(f"provider {wanted!r} is not configured")


def provider_configuration_from_mapping(value: Mapping[str, Any]) -> ProviderConfiguration:
    """Parse plain configuration while rejecting raw credential-shaped fields."""

    forbidden = {"api_key", "apikey", "token", "password", "secret", "authorization"}

    def reject_raw(mapping: Mapping[str, Any]) -> None:
        present = forbidden & {str(key).lower() for key in mapping}
        if present:
            raise ValueError(f"raw credential fields are forbidden in provider configuration: {sorted(present)}")

    reject_raw(value)
    providers: list[ProviderEndpoint] = []
    raw_providers = value.get("providers")
    if not isinstance(raw_providers, list):
        raise ValueError("providers must be a list")
    for raw in raw_providers:
        if not isinstance(raw, Mapping):
            raise ValueError("provider entries must be objects")
        reject_raw(raw)
        credential = raw.get("credential")
        handle = None
        if credential is not None:
            if not isinstance(credential, Mapping):
                raise ValueError("credential must be an opaque handle object")
            reject_raw(credential)
            handle = SecretHandle(
                backend=str(credential.get("backend", "")),
                name=str(credential.get("name", "")),
                revision=int(credential.get("revision", 0)),
            )
        providers.append(
            ProviderEndpoint(
                provider_id=str(raw.get("provider_id", "")),
                kind=ProviderKind(str(raw.get("kind", ""))),
                default_model=str(raw.get("default_model", "")),
                endpoint=str(raw.get("endpoint", "")),
                credential=handle,
                request_timeout_seconds=float(raw.get("request_timeout_seconds", 30.0)),
                max_output_tokens=int(raw.get("max_output_tokens", 4096)),
            )
        )
    return ProviderConfiguration(tuple(providers), str(value.get("default_provider", "")))
