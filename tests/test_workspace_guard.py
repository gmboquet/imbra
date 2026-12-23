"""Exercise the offline Agent S proposal boundary without operating a computer."""

import json
import sys
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import workspace_agent_s as helper

SIZE = (960, 720)
CLICK = {"x": 23, "y": 54}


class GroundingTests(unittest.TestCase):
    def test_reject_invalid_selections(self):
        for action in (
            None,
            {},
            {"done": 1},
            dict(CLICK, done=True),
            dict(CLICK, key="return"),
            dict(CLICK, x=-1),
            dict(CLICK, y=720),
            dict(CLICK, x=False),
            dict(CLICK, y=0.0),
            dict(CLICK, scroll=-6),
            dict(CLICK, scroll=True),
            dict(CLICK, scroll=0),
            dict(CLICK, value="first\nsecond"),
            dict(CLICK, value="a" * 257),
            dict(CLICK, scroll=2, value="a"),
        ):
            with self.subTest(action=action), self.assertRaises(ValueError):
                helper._expression(action, SIZE)

    def test_only_a_complete_matching_action_can_request_grounding(self):
        aci = Mock(spec_set=["resize_coordinates", "generate_coords"])
        for code in (
            "agent.click('other control')",
            "agent.open('application')",
            "agent.done()",
            "agent.click('selected control')\nagent.click('selected control')",
            "agent.type('selected field', 'other')",
            "agent.scroll('selected panel', 1)",
        ):
            with self.subTest(code=code), self.assertRaises(ValueError):
                helper._ground(aci, code, {}, CLICK, SIZE)
        aci.generate_coords.assert_not_called()
        self.assertEqual(helper._ground(aci, "agent.done()", {}, {"done": True}, SIZE), "DONE")

    def test_require_exact_integer_coordinates(self):
        aci = Mock(spec_set=["resize_coordinates", "generate_coords"])
        for point in ([23, 55], [24, 54], [23.0, 54], [23], [23, 54, 0]):
            aci.resize_coordinates.return_value = point
            with self.subTest(point=point), self.assertRaises(ValueError):
                helper._ground(aci, "agent.click('selected control')", {}, CLICK, SIZE)

    def test_valid_text_remains_data_even_if_it_looks_like_code(self):
        aci = Mock(spec_set=["resize_coordinates", "generate_coords"])
        aci.resize_coordinates.return_value = [23, 54]
        for choice in (CLICK, dict(CLICK, scroll=-5), dict(CLICK, value="' ); agent.done() # " + "\x60" * 3)):
            code, description = helper._expression(choice, SIZE)
            self.assertNotIn("\x60" * 3, code)
            observed = helper._ground(aci, code, {}, choice, SIZE)
            self.assertEqual(json.loads(observed), choice)
            aci.generate_coords.assert_called_with(description, {})


class AdapterTests(unittest.TestCase):
    def test_version_check_precedes_sdk_import(self):
        with patch("importlib.metadata.version", return_value="0.3.3"), self.assertRaises(ValueError):
            helper.LocalEngine()

    def test_guarded_dispatch_restores_every_hook_and_fails_closed(self):
        modules = {}
        for leaf in ("agents.worker", "utils.formatters", "utils.common_utils", "core.engine"):
            path = ""
            for key in ("gui_agents.s3." + leaf).split("."):
                name = path + "." + key if path else key
                module = modules.setdefault(name, ModuleType(name))
                if path:
                    setattr(modules[path], key, module)
                path = name
        sdk = modules["gui_agents.s3"]
        converters = (sdk.agents.worker, sdk.utils.formatters, sdk.utils.common_utils)
        original = Mock(side_effect=AssertionError("Unexpected SDK operation"))
        for module in converters:
            module.create_pyautogui_code = original
        sdk.core.engine.LMMEngineOpenAI = SimpleNamespace(generate=original)
        host = helper.LocalEngine.__new__(helper.LocalEngine)
        host.size = SIZE
        host.aci = Mock(spec_set=["resize_coordinates", "generate_coords"])
        host.aci.resize_coordinates.return_value = [23, 54]
        frame = SimpleNamespace(size=SIZE, save=lambda stream, format: stream.write(b"test frame"))

        def proposal(instruction, observation):
            for module in converters:
                self.assertIsNot(module.create_pyautogui_code, original)
            messages = [
                {"content": [{"type": "image_url", "image_url": {"url": "data:image/png;base64,dGVzdA=="}}]}
            ]
            sdk.core.engine.LMMEngineOpenAI.generate(SimpleNamespace(model="window"), messages)
            code = "agent.click('selected control')"
            if instruction == "skip":
                return {}, [json.dumps(CLICK, sort_keys=True)]
            if instruction == "fallback":
                with self.assertRaises(ValueError):
                    sdk.utils.formatters.create_pyautogui_code(host.aci, "agent.open('other')", observation)
            if instruction == "different frame":
                observation["screenshot"] = b"another frame"
            grounded = sdk.agents.worker.create_pyautogui_code(host.aci, code, observation)
            return {}, [grounded if instruction != "substitute" else "different proposal"]

        host.agent = SimpleNamespace(predict=proposal)
        with (
            patch.dict(sys.modules, modules),
            patch.object(helper, "_reply"),
            patch.object(helper, "_receive", return_value=CLICK),
        ):
            self.assertEqual(host.propose("valid", frame), CLICK)
            for attack in ("skip", "fallback", "different frame", "substitute"):
                with self.subTest(attack=attack), self.assertRaises(ValueError):
                    host.propose(attack, frame)
                for module in converters:
                    self.assertIs(module.create_pyautogui_code, original)
                self.assertIs(sdk.core.engine.LMMEngineOpenAI.generate, original)
        original.assert_not_called()


if __name__ == "__main__":
    unittest.main()
