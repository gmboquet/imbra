#!/usr/bin/env python3
"""
The panel invariants that seven adversarial reviews kept finding broken.

Every one of these was reported, fixed at the site it was reported from, and then found again in a
sibling branch of the same file — six rounds running. The fix for that is not another round of
reading; it is to state the invariant once, mechanically, so the next edit that breaks it says so.

Each check exists because it was violated in shipped code, and each docstring says where. The seventh
review attacked this file rather than the panels and got past all three checks with code that still
contained the defect; what it found is recorded against the check it defeated, because a checker's
own blind spots are the part most worth writing down.

Imported by `tools/validate.py`, and runnable on its own. The working directory does not matter.
"""

from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

# From this file, not the working directory: `validate.py` imports these checks and CI runs from
# elsewhere, and a cwd-relative path silently checks nothing at all when it is wrong.
SOURCE = Path(__file__).resolve().parent.parent / "apps" / "web" / "src"


# Panels are the surfaces a reader sees; these are the files the reviews were scoped to.
def panel_files() -> list[Path]:
    # The containers too: `research-journey` mounts panels exactly as the dock does, and carried the
    # dock's params bug for a whole review round after the dock's copy was fixed.
    named = [SOURCE / name for name in (
        "case-bar.ts", "dock-view.ts", "selection.ts",
        "research-journey.ts", "workbench-view.ts", "library-graph-view.ts",
        # The modules that read and draw data before any panel exists. `research-run` spread a
        # raster's pixels while parsing the run, so the crash the dock was taught to contain broke the
        # workbench instead — it happens before there is a dock to contain it.
        "research-run.ts", "map-layers.ts", "computation-fit-view.ts", "geo-scene-data.ts",
        "decomposition.ts", "execution-drawer.ts", "project-model.ts", "research-lineage.ts",
    )]
    return sorted(SOURCE.glob("panel-*.ts")) + [p for p in named if p.exists()]


def lines_of(path: Path) -> list[str]:
    return path.read_text(encoding="utf-8").split("\n")


def in_comment(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("*") or stripped.startswith("//") or stripped.startswith("/*")


def line_of(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def statement_from(text: str, start: int) -> str:
    """
    The rest of the expression beginning at `start`, up to where its brackets close.

    Scanned forward, rather than walked back to a guessed anchor. The walk-back version took the line
    above a `.catch(` and called that the statement, so a chain written on one line —
    `void load().then((r) => { subtitle = …; }).catch(() => {…});` — anchored to the enclosing arrow
    function, found no `.then(` in what it had, and skipped the chain entirely. A check that silently
    skips is worse than one that shouts, because nothing ever tells you it stopped looking.

    Counting from `start` also fixes the truncation the old brace-counter had: it measured a whole
    line, so `}).catch(() => {` came out balanced at zero and the catch body was read as one line.
    """
    depth = 0
    for at in range(start, len(text)):
        char = text[at]
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
            if depth < 0:
                return text[start:at]
        elif char == ";" and depth == 0:
            return text[start:at]
    return text[start:]


def block_from(text: str, brace: int) -> str:
    """
    A `{ … }` block, from its opening brace through the one that matches it.

    Separate from `statement_from`, which stops at the first `;` at depth zero — right for an
    expression, wrong for a body, where it truncated `releaseMounted` to its first statement and
    reported the method for not doing the second one.
    """
    depth = 0
    for at in range(brace, len(text)):
        if text[at] == "{":
            depth += 1
        elif text[at] == "}":
            depth -= 1
            if depth == 0:
                return text[brace:at + 1]
    return text[brace:]


def assigns(region: str, names: set[str]) -> bool:
    """
    Whether this region writes any of `names`, and means the outer one when it does.

    Two ways past the earlier version, both found by the seventh review. `count += r.n` was not an
    assignment to a `=(?!=)` regex, so a chain that advanced a counter read as settling nothing and
    was skipped — which is the `panel-sources` defect exactly, invisible to the check written for it.
    And `const subtitle = "for the log line"` inside a `.catch` satisfied a bare name match, so a
    shadowing local declared the outer subtitle settled while it was never touched.
    """
    for name in names:
        escaped = re.escape(name)
        # A re-declaration in this region is a different variable; what it does says nothing about ours.
        if re.search(rf"\b(?:const|let|var)\s+{escaped}\b", region):
            continue
        if re.search(rf"\b{escaped}\s*(?:=(?!=)|\+=|-=|\*=|/=|\?\?=|\|\|=)", region):
            return True
        if re.search(rf"(?:\+\+|--)\s*{escaped}\b|\b{escaped}\s*(?:\+\+|--)", region):
            return True
    return False


def subtitle_inputs(lines: list[str], text: str) -> set[str]:
    """
    The mutable state the panel's subtitle is computed from.

    A panel either keeps `let subtitle` and assigns it, or returns `subtitle: () => …` over a counter.
    Both are the title bar, and both go stale the same way — so the check has to know the counter's
    name. Intersecting the closure's identifiers with the file's `let` declarations picks out exactly
    the mutable inputs and leaves template-literal noise behind.
    """
    declared = set(re.findall(r"\blet\s+(\w+)", text))
    inputs = {"subtitle"} & declared
    for n, line in enumerate(lines):
        if "subtitle:" not in line:
            continue
        closure = "\n".join(lines[n:n + 5])
        inputs |= {w for w in re.findall(r"\b[a-zA-Z_]\w*\b", closure) if w in declared}
    return inputs


def settlers(lines: list[str], inputs: set[str]) -> set[str]:
    """Local functions that settle the subtitle on their caller's behalf — `paint`, `show`, `times`."""
    found: set[str] = set()
    text = "\n".join(lines)
    offsets: list[int] = []
    at = 0
    for line in lines:
        offsets.append(at)
        at += len(line) + 1
    for n, line in enumerate(lines):
        named = re.match(r"\s*(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(", line) or \
            re.match(r"\s*(?:export\s+)?function\s+(\w+)\s*\(", line)
        if named is None:
            continue
        if assigns(statement_from(text, offsets[n]), inputs):
            found.add(named.group(1))
    return found


def check_a_failed_request_unsettles_the_subtitle(path: Path, lines: list[str]) -> list[str]:
    """
    If a request's `.then` settles the subtitle, its `.catch` has to settle it too.

    Round six, across eight panels: a first request succeeded and set the subtitle to "comparable"; a
    second rejected, the body read "They could not be compared" and the title bar still said
    "comparable". The dock puts both on screen at once, so the panel contradicted itself.

    Stated this way rather than as "every error sets a subtitle", because the weaker rule flags the
    four panels where it is right to leave the subtitle alone — `panel-waveform`'s spectrum fails
    while the envelope it describes is still drawn and still accurate. A check that cries wolf four
    times out of six gets suppressed, and then it is not a check.

    **What this does not see.** A refusal that returns early without a promise at all — the seventh
    review found two in one `panel-inversion` handler, where a blank uncertainty box left the previous
    run's "consistent" in the title bar. Catching those mechanically means deciding which early
    returns are refusals, which is a reading job. The gap is written down rather than assumed away.
    """
    problems: list[str] = []
    text = "\n".join(lines)
    inputs = subtitle_inputs(lines, text)
    if not inputs:
        return problems
    settles = settlers(lines, inputs)
    calls = re.compile("|".join(rf"\b{re.escape(name)}\s*\(" for name in settles)) if settles else None

    def settled(region: str) -> bool:
        return assigns(region, inputs) or (calls is not None and calls.search(region) is not None)

    seen: set[int] = set()
    for match in re.finditer(r"\.then\s*\(", text):
        chain = statement_from(text, match.start())
        found = chain.find(".catch")
        if found < 0:
            continue
        at = match.start() + found
        if at in seen:
            continue
        seen.add(at)
        if not settled(chain[:found]):
            continue  # nothing was settled, so there is nothing to go stale
        if not settled(chain[found:]):
            problems.append(
                f"{path.name}:{line_of(text, at)} handles a rejection without unsettling the "
                "subtitle its .then() set")
    return problems


def check_teardown_unobserves(path: Path, lines: list[str]) -> list[str]:
    """
    Destroying a panel must also stop observing its frame.

    Round six: three teardown paths in dock-view paired `handle.destroy?.()` with
    `observer.unobserve(frame)` and two did not, so every frame ever mounted stayed reachable from
    the live ResizeObserver — fifteen observes against three unobserves after three layout changes.

    The five copies of that pair are now one `releaseMounted`, which moved where the check has to
    look. Collapsing them made an earlier version of this check pass with nothing left to examine:
    no `handle.destroy?.()` remained outside the helper, so it reported the invariant held without
    having read a line of it. A check that goes quiet when the code is refactored under it is the
    same failure as a test that survives its module being broken, so both halves are asserted — the
    helper does the pairing, and nobody tears a panel down behind its back.

    Only the dock is checked, and the reason is narrower than this once claimed. There are eight
    `new ResizeObserver` sites in the client; the dock's is the only *shared* one, holding many frames
    against a single observer, which is the only arrangement where destroying a panel without
    releasing it retains anything. The others give one body its own observer and `disconnect()` it, so
    there is nothing to accumulate. The seventh review checked all eight and could not build a leak
    outside the dock.
    """
    problems: list[str] = []
    if path.name != "dock-view.ts":
        return problems
    text = "\n".join(lines)

    helper = re.search(r"private\s+releaseMounted\s*\([^)]*\)[^{]*\{", text)
    if helper is None:
        problems.append(f"{path.name}: releaseMounted is gone; the teardown pairing is unenforced")
    else:
        body = block_from(text, helper.end() - 1)
        if "destroy" not in body or "unobserve" not in body:
            problems.append(
                f"{path.name}:{line_of(text, helper.start())} releaseMounted no longer both "
                "destroys the handle and unobserves the frame")

    # The helper's own lines, so its body is not reported as a path that bypasses itself.
    inside: set[int] = set()
    if helper is not None:
        first = line_of(text, helper.start())
        last = first + block_from(text, helper.end() - 1).count("\n")
        inside = set(range(first, last + 1))

    # Nobody tears a panel down without going through it.
    for n, line in enumerate(lines):
        if in_comment(line) or "handle.destroy?.()" not in line or n + 1 in inside:
            continue
        window = "\n".join(lines[n:n + 4])
        if "unobserve" not in window:
            problems.append(
                f"{path.name}:{n + 1} destroys a panel without unobserving its frame; "
                "call releaseMounted")
    return problems


# Every way a panel turns text into a number. Only `Number(x.value)` was matched at first, and
# `Number(x.value.trim())`, `parseFloat(x.value)`, `+x.value` and an aliased `const raw = x.value`
# all walked past it. A dotted path is matched too, so `Number(row.box.value)` is not a way through.
READS_A_NUMBER = re.compile(
    r"\b(?:Number|parseFloat|parseInt)\s*\(\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.value\b"
    r"|\b(?:Number|parseFloat|parseInt)\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]"
    r"|(?<![\w$+])\+\s*([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\.value\b")

# The only controls that cannot hand back an empty string: both always carry one of the values the
# panel itself supplied. Everything else is checked, INCLUDING a control this file cannot identify —
# see the docstring. This is a deny-list on purpose; an allow-list is what let two panels through.
CONSTRAINED = {"select", "range"}


def check_numbers_come_from_the_reader(path: Path, lines: list[str]) -> list[str]:
    """
    A number typed into a box goes through `read-number`, never through `Number`.

    `Number("")` is 0 and 0 is finite, so every guard written as `Number.isFinite(Number(text))`
    passes on a box nobody filled in. That produced a fabricated observation, a phantom parameter, a
    coordinate at the origin, a cell size meaning "not gridded" and a prior asserting an explanation
    is impossible — each found in a different round.

    **`type="number"` is not exempt, and used to be.** The exemption reasoned that the browser
    constrains such a box to a number or to the empty string — and the empty string is precisely the
    unreadable case. The seventh review drove it: clearing `panel-map`'s hillshade azimuth gave `""`,
    `Number("")` is 0, 0 sits inside the 0..360 guard, so the relief silently relit from due north and
    a 0 nobody typed was written back into the box.

    A name is bound to its nearest preceding declaration, not to a file-wide set, because
    `panel-project` builds a text field in its intent rows and a numeric one in its budget rows and
    calls both `field`; a file-wide set makes the second a false positive.

    **Unknown means checked, and this is a deny-list for that reason.** An allow-list listing the
    types that can come back blank skipped every name it could not identify, so a control built by a
    local `field()` helper — which is how `panel-spatial` and `panel-inversion` build every input —
    was silently exempt. Both original defects could be reinstated verbatim with the checker saying
    nothing, in the two panels whose defects this file was written for. Only `<select>` and `range`
    are skipped now: both always carry one of the values the panel itself supplied.

    A bare `Number(total)` is arithmetic, not a control, so only a `.value` read or a name aliased
    from one is considered.
    """
    problems: list[str] = []
    kind: dict[str, str] = {}
    alias: dict[str, str] = {}
    builders: dict[str, str] = {}
    for n, line in enumerate(lines):
        if in_comment(line):
            continue
        # Any assignment, not just one led by `const`: `panel-seismic` declares three elements on one
        # comma-separated line, and only the first carries the keyword.
        for name, tag in re.findall(
                r"(\w+)\s*=\s*(?:document\.createElement|element|el)\(\"(\w+)\"", line):
            kind[name] = tag if tag in {"select", "textarea"} else "text"
        for name, typed in re.findall(r"(\w+)\.type\s*=\s*\"(\w+)\"", line):
            kind[name] = typed
        # A local builder that declares what it returns is stating a fact, not being guessed at:
        # `const pick = (name: string): HTMLSelectElement => {…}` makes every `pick(…)` a select.
        for name, returns in re.findall(
                r"(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\([^)]*\)\s*:\s*(HTML\w+Element)", line):
            builders[name] = "select" if returns == "HTMLSelectElement" else "text"
        for name, built in re.findall(r"(?:const|let)\s+(\w+)\s*=\s*(\w+)\(", line):
            if built in builders:
                kind[name] = builders[built]
        # `const raw = box.value` then `Number(raw)`: the alias carries the box's kind with it.
        for name, source in re.findall(r"(?:const|let)\s+(\w+)\s*=\s*(\w+)\.value\b", line):
            alias[name] = source
        for match in READS_A_NUMBER.finditer(line):
            read, bare, plus = match.groups()
            path_read = read or plus
            if path_read is not None:
                name = path_read.split(".")[-1]
            elif bare in alias:
                name = alias[bare]
            else:
                continue  # `Number(total)` is arithmetic, not a control being read
            if kind.get(name) in CONSTRAINED:
                continue
            how = match.group(0).split("(")[0].strip() or "+"
            problems.append(
                f"{path.name}:{n + 1} reads {name} with {how}; use numberOrNull from read-number.ts")
    return problems


def check_ranges_are_folded_not_spread(path: Path, lines: list[str]) -> list[str]:
    """
    A range over data comes from `extent.ts`, never from spreading an array into `Math.max`.

    `Math.max(...values)` passes every element as a separate argument, and the engine has a limit.
    Measured on this machine: 108,542 elements fine, 110,101 throwing. A 240-trace seismic section at
    4 ms sampling is 180,000 samples — modest for this data — and a 120,000-reading log is ordinary,
    so the spread does not fail on pathological input. It fails on real input and passes on every
    fixture here, which is how it survived to an eighth review.

    What it cost was the whole window, not one panel: `render()` builds the tree and only then calls
    `replaceChildren`, so the throw escaped before anything was attached. The dock now isolates a
    panel that throws, and this stops the throw being written in the first place.

    Every spread is flagged, including one over four numbers, because nothing at the call site says
    how long the array is — that is the property being checked. `spanOf`, `peakOf` and `largestOf`
    read the same and cannot explode.
    """
    problems: list[str] = []
    text = "\n".join(lines)

    def report(index: int, how: str) -> None:
        if in_comment(lines[line_of(text, index) - 1]):
            return
        problems.append(
            f"{path.name}:{line_of(text, index)} {how}; use spanOf, peakOf or largestOf from extent.ts")

    # `Math.max(`, and `Math["max"](`, which is the same function reached another way.
    reference = r"\bMath\s*(?:\.\s*(?:max|min)\b|\[\s*[\"'](?:max|min)[\"']\s*\])"
    for match in re.finditer(reference + r"\s*\(", text):
        # Anywhere in the arguments, not only the first: `Math.max(3, ...finite)` spreads just as far,
        # and matching `(...` alone let it through. Read across lines, because a spread written on
        # the next line is the same call.
        if "..." in statement_from(text, match.end()):
            report(match.start(), "spreads an array into Math.max/min")
    # `.apply(null, values)` hands the whole array over as arguments, which is the same limit with no
    # spread to see; `.call(null, ...values)` spreads.
    for match in re.finditer(reference + r"\s*\.\s*(apply|call)\s*\(", text):
        if match.group(1) == "apply" or "..." in statement_from(text, match.end()):
            report(match.start(), "passes an array to Math.max/min as arguments")
    for match in re.finditer(r"\bReflect\s*\.\s*apply\s*\(\s*" + reference, text):
        report(match.start(), "passes an array to Math.max/min as arguments")
    # The function under another name: `const { max } = Math`, `const { max: top } = Math`,
    # `const biggest = Math.max`. Each is a call to Math.max that none of the patterns above can see.
    aliases: set[str] = set()
    for match in re.finditer(r"\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*Math\b", text):
        for part in match.group(1).split(","):
            name, _, renamed = part.partition(":")
            if name.strip() in ("max", "min"):
                aliases.add((renamed or name).strip())
    for match in re.finditer(r"\b(?:const|let|var)\s+(\w+)\s*=\s*" + reference + r"(?!\s*[(.\w])", text):
        aliases.add(match.group(1))
    for alias in aliases:
        for match in re.finditer(r"(?<![\w.])" + re.escape(alias) + r"\s*\(", text):
            if "..." in statement_from(text, match.end()):
                report(match.start(), f"spreads an array into Math.max/min under the name {alias}")
    return problems


def check_canvas_colours_come_from_the_theme(path: Path, lines: list[str]) -> list[str]:
    """
    A colour a panel draws with is read from the theme, never written into the draw call.

    A canvas cannot resolve a CSS `var()` — assigning one to `fillStyle` paints black — so every drawn
    colour has to be looked up at draw time, and four panels never were. `panel-well`,
    `panel-section`, `panel-crossplot` and `panel-seismic` hard-coded the light palette, so in dark
    mode the log track is a white rectangle with near-black labels inside an otherwise dark panel:
    it reads as a rendering failure rather than as a log. Reproduced in the browser under an emulated
    `prefers-color-scheme: dark`.

    The theme has three states — `data-theme="dark"`, `data-theme="light"`, and unset, which follows
    the operating system — and the third changes under a page that is already open, so the lookup
    belongs in the draw rather than in a value cached at mount.

    A literal is flagged only where it is assigned straight into a draw call. A named constant passes,
    which is how `panel-map`'s PNG export keeps a fixed palette on purpose: an export carrying the
    viewer's dark theme would arrive as white text on black in a document that is neither.
    """
    problems: list[str] = []
    for n, line in enumerate(lines):
        if in_comment(line):
            continue
        # A literal inside `themeColour(root, "--warning", "#9a6100")` is the fallback, which is
        # exactly where one belongs: it is what gets drawn when the theme defines no such token.
        if "themeColour(" in line:
            continue
        # A literal colour in any form: `"#9a6100"`, and `rgb(…)` / `rgba(…)` with fixed channels — the
        # crossplot's points were `rgba(13,122,90,${opacity})`, which a hex-only match walked past.
        for match in re.finditer(
                r"(?:fillStyle|strokeStyle)\s*=\s*[^;\n]*?(\"#[0-9a-fA-F]{3,8}\"|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+)", line):
            problems.append(
                f"{path.name}:{n + 1} draws with {match.group(1)}; read it from the theme with "
                "palette() from panel-render.ts, or name the constant if it is deliberately fixed")
    return problems


def without_comments(text: str) -> str:
    """The source with comments blanked to spaces, keeping every offset and line where it was."""
    def blank(match: re.Match[str]) -> str:
        return re.sub(r"[^\n]", " ", match.group(0))
    # Strings first, so a `//` inside a URL is not taken for a comment; they are kept as they are.
    pattern = r"(\"(?:\\.|[^\"\\\n])*\"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(/\*.*?\*/|//[^\n]*)"
    return re.sub(pattern, lambda m: m.group(1) if m.group(1) else blank(m), text, flags=re.S)


def members_of(body: str) -> list[str]:
    """The top-level members of an object literal's body, split on commas outside any bracket or string."""
    members: list[str] = []
    depth = 0
    quote: str | None = None
    current = ""
    for at, char in enumerate(body):
        if quote is not None:
            current += char
            if char == quote and body[at - 1] != "\\":
                quote = None
            continue
        if char in "\"'`":
            quote = char
        elif char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif char == "," and depth == 0:
            members.append(current.strip())
            current = ""
            continue
        current += char
    if current.strip():
        members.append(current.strip())
    return members


def enclosing_object(text: str, index: int) -> tuple[int, int] | None:
    """The span of the object literal whose top level holds `index`, braces included."""
    depth = 0
    for at in range(index - 1, -1, -1):
        char = text[at]
        if char in ")]}":
            depth += 1
        elif char in "([{":
            if depth == 0:
                if char != "{":
                    return None
                close = at + 1 + len(statement_from(text, at + 1))
                return (at, close)
            depth -= 1
    return None


def check_containers_give_live_params(path: Path, lines: list[str]) -> list[str]:
    """
    A context that stores what a panel sets must give the panel its parameters live.

    Twice now. `Dock.mount` handed a panel `params` copied once at mount while `setParams` wrote
    somewhere else, so a panel setting two parameters in turn lost the first — in decision setup,
    choosing a case and then editing anything dropped the choice. That was fixed in the dock. The
    guided workbench in `research-journey` mounts the same panels the same way and kept the bug for a
    full review round: in the cross-section, hang on a marker, pick one, and the hang reverted.

    Read from the context object itself, wherever it is built. The first version read only the
    arguments of a call spelled `.mount(`, so reverting the dock's own getter was never flagged — the
    dock builds `const context` and passes the variable — and neither was shorthand `params,`, a
    `...base` spread of an object holding the getter (a spread calls the getter once, which is the
    snapshot again), a storing `setParams` written between two comments, or `mountCaseBar(...)`.

    A `setParams` that stores nothing may pass a fixed `params` — nothing is written that could go
    stale, and `workbench-view` mounts the project editor and the progress strip that way on purpose.
    What is flagged is the combination: parameters that are stored, read back from a copy.
    """
    problems: list[str] = []
    original = "\n".join(lines)
    text = without_comments(original)
    seen: set[int] = set()
    for match in re.finditer(r"(?<![\w.$])setParams\s*[:(]", text):
        span = enclosing_object(text, match.start())
        if span is None or span[0] in seen:
            continue
        seen.add(span[0])
        members = members_of(text[span[0] + 1:span[1]])
        setter = next((m for m in members if re.match(r"setParams\s*[:(]", m)), None)
        if setter is None:
            continue
        if any(re.match(r"get\s+params\s*\(", m) for m in members):
            continue
        copied = any(re.match(r"params\s*(?::|$)", m) or m.startswith("...") for m in members)
        if not copied:
            continue
        # What the setter does: a block that holds nothing, once comments are gone, stores nothing.
        body = re.match(r"setParams\s*(?:\([^)]*\)\s*|:\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*)\{(.*)\}\s*$", setter, re.S)
        if body is not None and body.group(1).strip() == "":
            continue
        problems.append(
            f"{path.name}:{line_of(text, match.start())} gives a panel a setParams that stores and params "
            "copied once; read them in a getter, as Dock.mount does")
    return problems


def check_panels_outside_the_dock_are_contained(path: Path, lines: list[str]) -> list[str]:
    """
    A panel mounted anywhere but the dock is mounted through `mountContained`.

    The dock guards every call into a panel. The guided workbench, the pinned progress strip, the
    project editor beside the dock and the Library's graph mounted panels bare, so a panel that threw
    there took its container with it: the Data stage click threw and left the stage empty, a throwing
    `react` escaped `bus.publish` and silenced every subscriber after it, a throwing `destroy` made
    leaving the workbench throw. `mountContained` is the dock's guard for places without a dock.

    The dock itself is exempt — it is the one place that contains its panels with its own records.
    """
    if path.name == "dock-view.ts":
        return []
    text = "\n".join(lines)
    spans = []
    for match in re.finditer(r"\bmountContained\s*\(", text):
        spans.append((match.end(), match.end() + len(statement_from(text, match.end()))))
    problems: list[str] = []
    for match in re.finditer(r"[\w$\]\)]\s*\.\s*mount\s*\(", text):
        if in_comment(lines[line_of(text, match.start()) - 1]):
            continue
        if any(start <= match.start() < end for start, end in spans):
            continue
        problems.append(
            f"{path.name}:{line_of(text, match.start())} mounts a panel outside the dock without "
            "mountContained; a throw from it would take this container with it")
    return problems


CHECKS = (
    check_a_failed_request_unsettles_the_subtitle,
    check_teardown_unobserves,
    check_numbers_come_from_the_reader,
    check_ranges_are_folded_not_spread,
    check_canvas_colours_come_from_the_theme,
    check_containers_give_live_params,
)

# The rules that are not about panels at all, and so hold over every source file. The range rule was
# read only in panel files, and `knowledge-graph.ts` kept `Math.min(...sequences)` beside a check that
# said the codebase had none.
SOURCE_CHECKS = (
    check_ranges_are_folded_not_spread,
    check_panels_outside_the_dock_are_contained,
    check_containers_give_live_params,
)


def source_files() -> list[Path]:
    """
    Every committed TypeScript file under the web source.

    Committed, because a file another piece of work has not finished is not yet code this repository
    holds; when it is committed, it is checked. Without git — an exported tree — every file is.
    """
    try:
        listed = subprocess.run(
            ["git", "ls-files", "--", "*.ts"], cwd=SOURCE, capture_output=True, text=True, timeout=20, check=True,
        ).stdout.split()
        return sorted(SOURCE / name for name in listed if (SOURCE / name).exists())
    except (OSError, subprocess.SubprocessError):
        return sorted(SOURCE.glob("*.ts"))


def violations() -> tuple[list[str], int, int]:
    """Every invariant over the files it holds for: problems, panel files read, source files read."""
    problems: list[str] = []
    panels = panel_files()
    held = set(panels)
    sources = [path for path in source_files() if path not in held]
    for path in panels + sources:
        lines = lines_of(path)
        for check in rules_for(path, held):
            problems.extend(check(path, lines))
    return problems, len(panels), len(panels) + len(sources)


def rules_for(path: Path, panels: set[Path] | None = None) -> tuple:
    """The rules a file holds: a panel file both sets, each rule once; any other source the source rules."""
    if path in (set(panel_files()) if panels is None else panels):
        return CHECKS + tuple(check for check in SOURCE_CHECKS if check not in CHECKS)
    return SOURCE_CHECKS


def main() -> int:
    problems, panels, sources = violations()
    if problems:
        print(f"{len(problems)} invariant violation(s):")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print(f"OK: {panels} panel files hold {len(CHECKS)} invariants; {sources} source files hold {len(SOURCE_CHECKS)} more")
    return 0


if __name__ == "__main__":
    sys.exit(main())
