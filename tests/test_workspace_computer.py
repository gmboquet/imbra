"""Control tests exercise a synthetic page and mock all native desktop input."""

from contextlib import nullcontext
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import workspace_computer as computer
from workspace_agent_s import Window
from workspace_folder import Folder

APP = "com.apple.TextEdit"
ARGS = dict(application=APP, task='Type "Sensor"', max_steps=1)
FRAME = dict(choose=True, width=960, height=720, png="private")
POINT = dict(x=40, y=100)
CLICK = dict(action="click", **POINT)


class Controls(unittest.TestCase):
    def setUp(self):
        self.ask = Mock()
        self.workspace = Mock()
        self.workspace.read.return_value = "<input>"
        self.channel = Mock()
        helper = patch.object(computer, "_helper", return_value=nullcontext(self.channel))
        self.start = helper.start()
        self.addCleanup(helper.stop)

    def desktop(self, **changes):
        return computer.run("desktop", {**ARGS, **changes}, self.workspace, self.ask)

    def test_no_ambient_application_or_file_authority(self):
        for options in [dict(application="com.apple.Terminal"), dict(application=""),
                        dict(max_steps=0), dict(max_steps=True), dict(max_steps=9),
                        dict(task=" "), dict(engine="browser"), dict(command="open")]:
            with self.subTest(options=options), self.assertRaises(ValueError):
                self.desktop(**options)
        for path in ["settings.js", "input.txt", "https://example.org", "data"]:
            with self.assertRaises(ValueError):
                computer.run("computer", dict(path=path, task="Inspect"), self.workspace, self.ask)
        self.ask.vision = None
        with self.assertRaisesRegex(ValueError, "vision"):
            self.desktop()
        with self.assertRaisesRegex(ValueError, "vision"):
            computer.run("computer", dict(path="task.html", task="Inspect", engine="agent-s"),
                         self.workspace, self.ask)
        self.start.assert_not_called()
        self.workspace.read.assert_not_called()

    def test_reject_unsafe_actions_before_effects(self):
        for unsupported in [
            {**CLICK, "x": -1}, {**CLICK, "x": 960}, {**CLICK, "y": 720}, {**CLICK, "y": True},
            {**CLICK, "hotkey": "return"}, {**CLICK, "action": "type", "value": "other"},
            {**CLICK, "action": "type", "value": "Sensor\n"}, {**CLICK, "action": "scroll", "scroll": 6},
            dict(action="open", application=APP), dict(action="paste"), dict(action="command"),
        ]:
            with self.subTest(choice=unsupported), self.assertRaises(ValueError):
                self.channel.reset_mock()
                self.channel.return_value = FRAME
                self.ask.vision.return_value = json.dumps(unsupported)
                self.desktop()
            self.assertEqual(self.channel.call_count, 1)

    def test_receipt_never_claims_success_or_records_pixels_or_text(self):
        action = dict(**POINT, value="Sensor")
        self.channel.side_effect = [FRAME, action, dict(issued=True)]
        self.ask.vision.return_value = json.dumps(dict(action="type", **action))
        result = self.desktop()
        self.assertEqual(result["actions"], [dict(action="type", **POINT)])
        self.assertFalse(result["result_verified"])
        self.assertNotIn("private", json.dumps(result))
        self.assertNotIn("Sensor", json.dumps(result))
        self.workspace.write.assert_not_called()
        self.channel.assert_called_with(dict(operation="apply"))

    def test_revocation_between_observation_and_action(self):
        self.channel.side_effect = [FRAME, POINT]
        self.ask.vision.return_value = json.dumps(CLICK)
        self.workspace.check.side_effect = [None, ValueError("Revoked")]
        with self.assertRaisesRegex(ValueError, "Revoked"):
            self.desktop()
        self.assertEqual(self.channel.call_count, 2)

    def test_reject_mismatched_grounding(self):
        self.channel.side_effect = [FRAME, {**POINT, "x": 50}]
        self.ask.vision.return_value = json.dumps(CLICK)
        with self.assertRaises(ValueError):
            self.desktop()
        self.assertEqual(self.channel.call_count, 2)

    def test_no_retry_or_execution_on_done(self):
        self.channel.return_value = FRAME
        self.ask.vision.return_value = '{"action":"done"}'
        result = self.desktop(max_steps=8)
        self.assertEqual(result["actions"], [])
        self.assertEqual(self.channel.call_count, 1)

    def test_window_change_stops_input(self):
        window = Window.__new__(Window)
        window.window = 123
        window.bounds = (0, 0, 960, 720)
        window._front = Mock(return_value=(321, window.bounds))
        with self.assertRaisesRegex(ValueError, "changed"):
            window._verify()
        window._front.return_value = (123, (100, 0, 960, 720))
        with self.assertRaisesRegex(ValueError, "changed"):
            window._verify((200, 200))

    def test_stop_after_requested_field(self):
        state = dict(controls=[dict(id=1, kind="checkbox", label="Ready", value=True),
                               dict(id=2, kind="text", label="Study", value="")], png="test")
        self.assertIsNone(computer._browser_choice(self.ask, "Check Ready", state, [1]))
        self.ask.vision.assert_not_called()
        self.ask.vision.return_value = '{"id":2,"value":"0"}'
        self.assertIsNone(computer._browser_choice(self.ask, "Type Sensor in Study", state, []))

    def test_no_arbitrary_selectors_navigation_or_second_toggle(self):
        state = dict(controls=[dict(id=1, kind="checkbox", label="Ready", value=False)], png="private")
        for answer in ['{"id":2}', '{"id":1,"url":"outside"}', '{"id":true}',
                       '{"id":1,"value":"text"}', 'not a choice']:
            self.ask.vision.return_value = answer
            with self.assertRaises(ValueError):
                computer._browser_choice(self.ask, "Check Ready", state, [])
        self.assertIsNone(computer._browser_choice(self.ask, "Check Ready", state, [1]))


@unittest.skipUnless(os.environ.get("IMBRA_RUN_COMPUTER_TESTS") == "1",
                     "Enable the optional offline browser and installed Agent S SDK tests")
class IsolatedBrowser(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Folder(Path(directory.name).resolve())
        self.folder.write("form.html", """
            <h1>Local study</h1>
            <form action="https://example.invalid/submit">
              <label><input type="checkbox" onclick="throw 0">Ready</label>
              <label>Study<input type="text"></label>
              <input type="password" value="excluded"><input type="file">
              <label hidden>Excluded<input></label>
            </form>
            <script>document.body.innerHTML = 'excluded'</script>
            <img src="https://example.invalid/picture">
            <iframe src="file:///"></iframe>""")

    def test_local_map_and_no_active_markup(self):
        model = Mock(vision=None)
        model.choose.return_value = "1"
        result = computer.run("computer", dict(path="form.html", task="Check Ready", max_steps=1),
                              self.folder, model)
        self.assertEqual(result["acted_on"], [1])
        self.assertTrue(result["controls"][0]["value"])
        self.assertEqual(len(result["controls"]), 2)
        self.assertNotIn("excluded", str(model.choose.call_args))
        self.assertNotEqual(result["before"], result["after"])

    def test_actual_sdk_with_synthetic_visual_responses(self):
        model = Mock()
        model.vision.side_effect = ['{"id":1}', '{"id":2,"value":"Sensor"}']
        result = computer.run("computer", dict(path="form.html", task="Check Ready and type Sensor",
                                               engine="agent-s", output="receipt.json", max_steps=2),
                              self.folder, model)
        self.assertTrue(result["controls"][0]["value"])
        self.assertEqual(result["controls"][1]["value"], "Sensor")
        calls = model.vision.call_args_list
        self.assertTrue(calls[0].args[1].startswith("iVBOR"))
        self.assertNotEqual(calls[0].args[1], calls[1].args[1])
        report = self.folder.read("receipt.json")
        self.assertEqual(json.loads(report)["acted_on"], [1, 2])
        self.assertNotIn("iVBOR", report)
        self.assertNotIn("Sensor", self.folder.read("form.html"))


if __name__ == "__main__":
    unittest.main()
