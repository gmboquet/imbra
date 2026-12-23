"""One model selection for chat, goal drafts and approved workspace requests."""

import json
import os
import tempfile
import threading

from imbra.harness import run_agent
from imbra.ops import ArtifactStore
from imbra.rsi.chat_model import LocalModel
from imbra.rsi.writer import LocalWriter
from imbra.runtime.provider_session import SessionStatus
from workspace_inference import Model


class Models:
    def __init__(self, home, snapshot, preferred=None):
        self.lock = threading.RLock()
        self.path = home / "models.json"
        self.store = ArtifactStore(home / "task-receipts")
        self.base = LocalModel(snapshot) if snapshot else None
        saved = json.loads(self.path.read_bytes()) if self.path.is_file() else {}
        self.enabled = set(saved.get("enabled", []))
        self.vision = {}
        self.selected = preferred or saved.get("selected") or (self.base.name if self.base else "")
        if self.selected:
            self.enabled.add(self.selected)
        if self.base:
            self.enabled.add(self.base.name)
        self.provider = self._provider(self.selected) if self.selected else None

    def _provider(self, name):
        if self.base and name == self.base.name:
            return self.base
        if name not in self.enabled:
            raise ValueError("Add the installed local model before using it.")
        return LocalWriter(name)

    def _save(self):
        with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as f:
            f.write(json.dumps({"selected": self.selected, "enabled": sorted(self.enabled)}).encode())
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name, self.path)

    def apply(self, chat, name=None):
        # Never change the provider in the middle of an attempt.
        with chat.lock, self.lock:
            if name is not None:
                if not isinstance(name, str) or not name:
                    raise ValueError("Select an available model.")
                provider = self._provider(name)
                if provider is not self.base and name not in self.installed():
                    raise ValueError("Start the local model service or select an installed model.")
                self.selected, self.provider = name, provider
                self._save()
            chat.provider = self.provider
            chat.model = self.selected or "Local arithmetic"
            chat.writer = self.provider if isinstance(self.provider, LocalWriter) else None

    def installed(self):
        try:
            return set(LocalWriter.available())
        except (ValueError, OSError):
            return set()

    def catalog(self):
        names = self.installed()
        if self.base:
            names.add(self.base.name)
        choices = sorted(names | self.enabled, key=lambda n: (n != self.selected, n))
        return [
            {
                "id": n,
                "label": n,
                "enabled": n in self.enabled,
                "available": n in names,
                "vision": self.vision.get(n, False),
            }
            for n in choices
        ]

    def model(self, model, check):
        provider = self._provider(model)
        if isinstance(provider, LocalWriter) and model not in self.vision:
            try:
                self.vision[model] = provider.supports_vision()
            except (ValueError, OSError):
                self.vision.pop(model, None)
        return Model(self, model, check)

    def request(self, operation, **args):
        name = args.get("model")
        if operation in ("catalog", "add"):
            with self.lock:
                if operation == "add":
                    if name not in self.installed():
                        raise ValueError("Select an installed local model. No downloads are performed.")
                    self.enabled.add(name)
                    self._save()
                return {"models": self.catalog()}
        if operation != "complete":
            raise ValueError("Unsupported inference request.")
        with self.lock:
            provider = self._provider(name)
        if "image" in args:
            if not isinstance(provider, LocalWriter):
                raise ValueError("Select a local vision model.")
            return {"answer": provider.describe_png(args["prompt"], args["image"])}
        run = run_agent(
            provider,
            name,
            args["prompt"],
            store=self.store,
            max_steps=1,
            max_output_tokens=1200,
            timeout_seconds=120,
        )
        if run.status != SessionStatus.COMPLETED or not run.text.strip():
            raise ValueError("The selected local model did not complete the request.")
        answer = run.text.strip()
        if args.get("choices") and answer not in args["choices"]:
            raise ValueError("The model did not select an allowed choice.")
        return {"answer": answer}
