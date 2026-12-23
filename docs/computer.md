# Local computer control

Start Imbra with a local workspace host and choose a working folder in chat.
Computer tasks use the model selected for the chat. The host supports an
isolated browser and a separate, explicitly approved macOS window session.

## Operate a local HTML form

Save this example as `study.html` inside the approved folder.

```html
<h1>Experiment</h1>
<label><input type="checkbox">Ready</label>
<label>Study <input></label>
```

Send one of the following instructions in chat.

```text
/computer study.html Check Ready
Use Agent S on study.html to check Ready and enter Sensor in Study
/computer {"engine":"agent-s","path":"study.html","task":"Check Ready","max_steps":1,"output":"receipt.json"}
```

The browser opens a disposable view of the form. A text model receives
field labels and values. A vision model also receives a screenshot. Use
`/computer --agent-s` or `"engine":"agent-s"` to route visual proposals
through the installed Agent S3 adapter. The selected model identifies a
field and the browser supplies the current coordinates for grounding.

Only static HTML up to 64 KiB and 40 controls is supported. The view keeps
basic text and form elements. It drops scripts, styles, links, password and
file fields, submission targets and external resources. A CSS rule that hides
ordinary text or values will **not** keep them private. Choose a file without
sensitive data. The helper checks the resulting field values or button focus.
It cannot run a website's submit handler.

Closing the browser discards the form. The original file stays unchanged.
An optional new JSON receipt inside the folder includes the resulting field
values and before and after screenshot digests. The task history can retain
field values. No screenshots are added to the receipt.

## Operate one macOS window

Select a local vision model. Open the target application and bring a test
document to the front. A short request can look like this.

```text
/desktop TextEdit Type "Sensor" in the blank document
/desktop {"application":"com.apple.Preview","task":"Scroll down three lines","max_steps":1}
```

| Application | Bundle ID |
| --- | --- |
| TextEdit | `com.apple.TextEdit` |
| Pages | `com.apple.iWork.Pages` |
| Numbers | `com.apple.iWork.Numbers` |
| Preview | `com.apple.Preview` |
| Calculator | `com.apple.calculator` |

Review the application, model, task and action limit before allowing the
session. **Desktop input can change documents outside the working folder.**
A folder grant or automatic file approval cannot authorize a desktop
session. Durable agents cannot start one. The app must already be running.
The helper can bring it forward and send a screenshot of its front window
to the local model. No other desktop screenshot is requested.

Agent S can propose clicks, scrolling and insertion of short, single-line
text from your request. The helper targets the approved application process
and checks the foreground window, location and visible contents again
before issuing input. A moved or changed window may end the session. The
helper never executes a generated script or writes to the system clipboard.

Sessions default to three actions. Set `max_steps` from 1 through 8. A
desktop session stops issuing actions after five minutes. Stop the task
or disconnect the working folder to cancel remaining steps. An input
already issued cannot be undone by stopping. Inspect the application
yourself to verify the outcome. Receipts report issued actions only.
Task history may retain the request and action coordinates.

## Host setup

Set absolute paths in the trusted launcher. These options cannot be set by
a model, a web page or a workspace document.

| Setting | Dependency |
| --- | --- |
| `IMBRA_BROWSER_NODE` | Node.js 22 or later for the browser helper |
| `IMBRA_PLAYWRIGHT_MODULE` | Installed Playwright entry point, e.g. `node_modules/playwright/index.mjs` |
| `IMBRA_BROWSER_EXECUTABLE` | Optional installed Chromium headless shell. Otherwise Playwright uses its standard browser cache |
| `IMBRA_AGENT_S_PYTHON` | Isolated Python 3.11 with `gui-agents==0.3.2` and Pillow. On macOS add the AppKit and Quartz PyObjC bindings for native sessions. |

For native input, the macOS helper needs Screen Recording and Accessibility
in System Settings. It checks permissions before observing a window.
Browser tasks require neither permission. Agent S needs a registered local
vision model with image support, even for browser tasks. There is no hosted
model fallback.

To exercise the local browser and installed SDK with synthetic form data
and mocked desktop input, set the launcher paths above and run the following
from the source root.

```sh
IMBRA_RUN_COMPUTER_TESTS=1 python3 -B -m unittest discover -s tests -p test_workspace_computer.py
```
