import base64
from unittest.mock import Mock

import pytest

from imbra.rsi import writer


def test_only_local_tags_can_be_selected(monkeypatch):
    data = {
        "models": [
            {"name": "a:1"},
            {"name": "remote:2"},
            {"name": "a:1"},
            {"name": "wrong", "model": "other"},
            {"name": "b", "remote_host": "server"},
            None,
            {"name": "/c"},
            {"name": "b:2"},
        ]
    }
    monkeypatch.setattr(writer, "_call", lambda *_: data)
    assert writer.LocalWriter.available() == ["a:1", "b:2"]


def test_only_an_installed_vision_model_receives_a_computer_observation(monkeypatch):
    model = writer.LocalWriter("local-vision:1")
    service = Mock()
    monkeypatch.setattr(writer, "_call", service)
    with pytest.raises(ValueError):
        model.describe_png("check", "invalid")
    assert not service.called
    tags = {"models": [{"name": model.name}]}
    service.side_effect = [tags, {"capabilities": ["completion"]}]
    image = base64.b64encode(b"\x89PNG\r\n\x1a\n").decode()
    with pytest.raises(ValueError, match="vision"):
        model.describe_png("check", image)
    assert all(call.args[0] != "/api/chat" for call in service.call_args_list)
    service.side_effect = [
        tags,
        {"capabilities": ["vision"]},
        tags,
        dict(
            model=model.name,
            message=dict(role="assistant", content="ok"),
            done=True,
            done_reason="stop",
            eval_count=1,
            prompt_eval_count=10,
        ),
    ]
    assert model.describe_png("check", image) == "ok"
    assert image.encode() in service.call_args.args[-1]
