"""Private Agent S worker. Only the host can grant an application session."""

import base64
import io
import json
import subprocess
import sys
import time
from contextlib import ExitStack, contextmanager
from pathlib import Path
from threading import Lock

_SDK_LOCK = Lock()


def _require(ok, error="Agent S could not validate this action."):
    if not ok:
        raise ValueError(error)


def _reply(**values):
    print(json.dumps(values), file=sys.__stdout__, flush=True)


def _receive():
    line = sys.stdin.buffer.readline(8 * 1024 * 1024 + 1)
    if not line:
        raise SystemExit
    _require(len(line) <= 8 * 1024 * 1024)
    return json.loads(line)


def _hit_owner(point, *, target=None, action=None):
    """Resolve the process that receives mouse events, excluding transparent overlays."""
    import ctypes as c
    api = c.CDLL("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
    core = c.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
    api.AXUIElementCreateSystemWide.restype = c.c_void_p
    api.AXUIElementCopyElementAtPosition.argtypes = [c.c_void_p, c.c_float, c.c_float, c.POINTER(c.c_void_p)]
    api.AXUIElementGetPid.argtypes = [c.c_void_p, c.POINTER(c.c_int)]
    core.CFRelease.argtypes = [c.c_void_p]
    core.CFRelease.restype = None
    system = api.AXUIElementCreateSystemWide()
    _require(system, "Accessibility is unavailable.")
    hit, pid = c.c_void_p(), c.c_int()
    try:
        _require(api.AXUIElementCopyElementAtPosition(system, *point, c.byref(hit)) == 0 and hit.value
                 and api.AXUIElementGetPid(hit, c.byref(pid)) == 0, "Cannot verify the target control.")
        if target is not None:
            _require(pid.value == target, "The control changed application.")
            api.AXUIElementPerformAction.argtypes = [c.c_void_p, c.c_void_p]
            api.AXUIElementSetAttributeValue.argtypes = [c.c_void_p, c.c_void_p, c.c_void_p]
            core.CFStringCreateWithCString.argtypes = [c.c_void_p, c.c_char_p, c.c_uint32]
            core.CFStringCreateWithCString.restype = c.c_void_p
            strings = []
            def string(text):
                ref = core.CFStringCreateWithCString(None, text.encode(), 0x08000100)
                _require(ref, "Cannot encode desktop text.")
                strings.append(ref)
                return ref
            try:
                if "value" in action:
                    focus = c.c_void_p.in_dll(core, "kCFBooleanTrue")
                    write = api.AXUIElementSetAttributeValue
                    _require(write(hit, string("AXFocused"), focus) == 0 and
                             write(hit, string("AXSelectedText"), string(action["value"])) == 0,
                             "Choose a text field that accepts insertion.")
                else:
                    _require(api.AXUIElementPerformAction(hit, string("AXPress")) == 0,
                             "Choose a control with an accessible press action.")
            finally:
                for ref in strings:
                    core.CFRelease(ref)
        return pid.value
    finally:
        if hit.value:
            core.CFRelease(hit)
        core.CFRelease(system)


class Window:
    """Constrain input to one verified running application and its front window."""

    def __init__(self, name):
        _require(sys.platform == "darwin", "Agent S desktop sessions require macOS.")
        import Quartz
        from AppKit import NSApplicationActivateIgnoringOtherApps, NSWorkspace
        from Foundation import NSDate, NSRunLoop

        def foreground_application():
            NSRunLoop.currentRunLoop().runUntilDate_(NSDate.dateWithTimeIntervalSinceNow_(0.01))
            app = NSWorkspace.sharedWorkspace().frontmostApplication()
            if app is None or app.processIdentifier() != self.pid:
                return None
            return app.bundleIdentifier()

        _require(Quartz.CGPreflightScreenCaptureAccess() and Quartz.CGPreflightPostEventAccess(),
                 "Grant Screen Recording and Accessibility to the computer helper in System Settings.")
        self.q = Quartz
        self.foreground = foreground_application
        self.name = name
        matches = [app for app in NSWorkspace.sharedWorkspace().runningApplications()
                   if app.bundleIdentifier() == name]
        _require(len(matches) == 1, "Open the approved application and its document first.")
        self.pid = matches[0].processIdentifier()
        if self.foreground() != name:
            matches[0].activateWithOptions_(NSApplicationActivateIgnoringOtherApps)
            for _ in range(20):
                if self.foreground() == name:
                    break
                time.sleep(.05)
        self.window, self.bounds = self._front()

    def _front(self, point=None):
        q = self.q
        _require(self.foreground() == self.name, "The foreground application changed. Start a new session.")
        session = q.CGSessionCopyCurrentDictionary()
        _require(session and session.get(q.kCGSessionOnConsoleKey) and not session.get("CGSSessionScreenIsLocked"),
                 "An active, unlocked desktop is required.")
        if point:
            _require(_hit_owner(point) == self.pid, "The visible control belongs to a different application.")
        windows = q.CGWindowListCopyWindowInfo(q.kCGWindowListOptionOnScreenOnly, q.kCGNullWindowID)
        for item in windows:
            b = item[q.kCGWindowBounds]
            x, y, width, height = (int(b[k]) for k in ("X", "Y", "Width", "Height"))
            if width <= 0 or height <= 0 or item.get(q.kCGWindowAlpha, 1) <= 0:
                continue
            if point:
                if item[q.kCGWindowLayer] != 0 and item[q.kCGWindowOwnerPID] != self.pid:
                    continue
                if not (x <= point[0] < x + width and y <= point[1] < y + height):
                    continue
            elif item[q.kCGWindowLayer] != 0 or item[q.kCGWindowOwnerPID] != self.pid:
                # Only the foreground application's own window is captured.
                # A different app may have a visible window elsewhere.
                continue
            _require(item[q.kCGWindowOwnerPID] == self.pid and item[q.kCGWindowLayer] == 0,
                     "Bring the approved window to the front without overlapping panels.")
            return int(item[q.kCGWindowNumber]), (x, y, width, height)
        raise ValueError("Open a document in the approved application first.")

    def _verify(self, point=None):
        _require(self._front(point) == (self.window, self.bounds),
                 "The approved window moved or changed. Start a new session.")

    def observe(self):
        from PIL import Image
        self._verify()
        # The process has a new private temporary home. Capture only this window,
        # never the entire monitor or a different application's pixels.
        image = Path.cwd() / "frame.png"
        try:
            subprocess.run(["/usr/sbin/screencapture", "-x", "-o", "-l" + str(self.window), str(image)],
                           stdin=subprocess.DEVNULL, timeout=5, check=True)
            with Image.open(image) as frame:
                frame.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
                result = frame.convert("RGB")
        finally:
            image.unlink(missing_ok=True)
        self._verify()
        return result

    def apply(self, action, frame):
        from PIL import ImageChops
        newer = self.observe()
        _require(newer.size == frame.size, "The window changed. Start a new session.")
        distance = ImageChops.difference(newer, frame).convert("L")
        _require(sum(distance.histogram()[32:]) < frame.width * frame.height * .002,
                 "The window content changed. Start a new session.")
        x, y, width, height = self.bounds
        point = x + int(action["x"] * width / frame.width), y + int(action["y"] * height / frame.height)
        _require(y + 26 < point[1] < y + height - 3 and x + 3 < point[0] < x + width - 3,
                 "Window borders and the title bar cannot be controlled.")
        self._verify(point)
        q = self.q
        if action.get("scroll"):
            event = q.CGEventCreateScrollWheelEvent(None, q.kCGScrollEventUnitLine, 1, action["scroll"])
            q.CGEventSetLocation(event, point)
            q.CGEventPostToPid(self.pid, event)
            return
        _require(distance.crop((max(0, action["x"]-8), max(0, action["y"]-8),
                                action["x"]+9, action["y"]+9)).getextrema()[1] < 48,
                 "The target changed. Start a new session.")
        _hit_owner(point, target=self.pid, action=action)


@contextmanager
def _bind(owner, name, handler):
    original = getattr(owner, name)
    setattr(owner, name, handler)
    try:
        yield
    finally:
        setattr(owner, name, original)


def _expression(action, size):
    """Only the exact selection on this pipe may become an Agent S proposal."""
    _require(isinstance(action, dict))
    if set(action) == {"done"}:
        _require(action["done"] is True)
        return "agent.done()", None
    _require(set(action) in ({"x", "y"}, {"x", "y", "value"}, {"x", "y", "scroll"}))
    for key, limit in zip(("x", "y"), size, strict=True):
        _require(type(action[key]) is int and 0 <= action[key] < limit)
    if "value" in action:
        value = action["value"]
        _require(isinstance(value, str) and len(value) <= 256 and (not value or value.isprintable()))
        # Keep literal backticks out of the SDK's fenced-code delimiter.
        text = repr(value).replace("\x60", "\\x60")
        return f"agent.type('selected field', {text})", "selected field"
    if "scroll" in action:
        n = action["scroll"]
        _require(type(n) is int and 1 <= abs(n) <= 5)
        return f"agent.scroll('selected panel', {n})", "selected panel"
    return "agent.click('selected control')", "selected control"


def _ground(aci, code, observation, choice, size):
    """Return inert data. Never evaluate generated text or invoke SDK actions."""
    expression, description = _expression(choice, size)
    _require(type(code) is str and len(code) <= 4096 and code.strip() == expression)
    if description is None:
        return "DONE"
    point = aci.resize_coordinates(aci.generate_coords(description, observation))
    _require(len(point) == 2 and all(type(n) is int for n in point))
    _require(tuple(point) == (choice["x"], choice["y"]))
    return json.dumps(choice, sort_keys=True)


class LocalEngine:
    """Agent S3's generation and grounding requests stay on the host's private pipe."""

    def __init__(self):
        from importlib.metadata import version

        _require(version("gui-agents") == "0.3.2", "Install gui-agents 0.3.2 in the Agent S environment.")
        self.agent = None

    def _create(self):
        from gui_agents.s3.agents.agent_s import AgentS3
        from gui_agents.s3.agents.grounding import OSWorldACI

        proposal = {"engine_type": "openai", "model": "window", "base_url": "stdio://proposal"}
        point = {"engine_type": "openai", "model": "point", "base_url": "stdio://grounding",
                 "grounding_width": 10000, "grounding_height": 10000}
        self.aci = OSWorldACI(env=None, platform=sys.platform, engine_params_for_generation=proposal,
                              engine_params_for_grounding=point, width=self.size[0], height=self.size[1])
        self.agent = AgentS3(proposal, self.aci, platform=sys.platform, max_trajectory_length=8,
                             enable_reflection=False)

    def propose(self, task, frame):
        from gui_agents.s3.agents import worker
        from gui_agents.s3.core.engine import LMMEngineOpenAI
        from gui_agents.s3.utils import common_utils, formatters

        if self.agent is None:
            self.size = frame.size
        _require(self.size == frame.size, "The screen dimensions changed.")
        stream = io.BytesIO()
        frame.save(stream, format="PNG")
        snapshot = stream.getvalue()
        choice = grounded = None
        rejected = False

        def generate(engine, messages, **kwargs):
            nonlocal choice
            if engine.model == "point":
                _require(choice is not None and not choice.get("done"))
                return json.dumps([round(10000 * choice[key] / limit)
                                   for key, limit in zip(("x", "y"), self.size)])
            _require(engine.model == "window" and choice is None)
            pixels = [part["image_url"]["url"] for part in messages[-1]["content"]
                      if part["type"] == "image_url"]
            _require(len(pixels) == 1 and pixels[0].startswith("data:image/png;base64,"))
            _reply(choose=True, width=self.size[0], height=self.size[1], png=pixels[0].split(",", 1)[1])
            choice = _receive()
            expression, _ = _expression(choice, self.size)
            fence = "\x60" * 3
            return f"{fence}python\n{expression}\n{fence}"

        def dispatch(aci, code, observation):
            # The SDK checks the format and later requests the same proposal.
            # A failed attempt cannot be converted to a successful fallback.
            nonlocal grounded, rejected
            try:
                _require(not rejected and aci is self.aci and observation["screenshot"] == snapshot)
                _require(type(code) is str and len(code) <= 4096)
                if grounded is None:
                    grounded = _ground(aci, code, observation, choice, self.size)
                else:
                    _require(code.strip() == _expression(choice, self.size)[0])
                return grounded
            except Exception:
                rejected = True
                raise

        # The SDK imports its converter in both the formatter and the worker.
        # Replace every reference for this turn in the serial, isolated child.
        with _SDK_LOCK, ExitStack() as hooks:
            for module in (common_utils, formatters, worker):
                hooks.enter_context(_bind(module, "create_pyautogui_code", dispatch))
            hooks.enter_context(_bind(LMMEngineOpenAI, "generate", generate))
            if self.agent is None:
                self._create()
            _, proposals = self.agent.predict(instruction=task, observation={"screenshot": snapshot})
        _require(not rejected and grounded is not None and proposals == [grounded])
        if choice.get("done"):
            _require(grounded == "DONE")
        else:
            _require(grounded == json.dumps(choice, sort_keys=True))
        return choice


def _main():
    # Neither the SDK nor the image adapter may connect to outside services.
    def deny_network(name, args):
        if name in ("socket.connect", "socket.getaddrinfo", "socket.sendto"):
            raise PermissionError("Offline session")
    sys.addaudithook(deny_network)
    sys.stdout = sys.stderr
    from PIL import Image
    from workspace_computer import APPLICATIONS
    engine = LocalEngine()
    window = None
    for step in range(8):
        args = _receive()
        desktop = args["operation"] == "observe"
        if step == 0:
            task = args["task"]
            if desktop:
                _require(args["application"] in APPLICATIONS)
                window = Window(args["application"])
        _require(args["task"] == task and desktop == (window is not None))
        if desktop:
            _require(args["application"] == window.name)
            frame = window.observe()
        else:
            _require(args["operation"] == "browser")
            frame = Image.open(io.BytesIO(base64.b64decode(args["png"], validate=True)))
            _require(frame.size == (960, 720))
        proposal = engine.propose(task, frame)
        start = time.monotonic()
        _reply(**proposal)
        if proposal.get("done"):
            return
        if desktop:
            _require(_receive() == {"operation": "apply"} and time.monotonic() - start < 30)
            window.apply(proposal, frame)
            time.sleep(.25)
            _reply(issued=True)


if __name__ == "__main__":
    # Isolated interpreter (-I), only the released companion may be imported.
    sys.path.append(str(Path(__file__).resolve().parent))
    try:
        _main()
    except (ImportError, ModuleNotFoundError):
        _reply(error="Install gui-agents 0.3.2 and Pillow in the Agent S environment. Desktop sessions also require PyObjC.")
    except ValueError as error:
        _reply(error=str(error) if str(error).isprintable() and 0 < len(str(error)) < 130
               else "Invalid Agent S response.")
    except Exception:  # noqa: BLE001 — keep SDK diagnostics and window data inside the worker.
        _reply(error="Agent S stopped. Check the installation, foreground window and system permissions.")
