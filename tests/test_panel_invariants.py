"""
The panel invariant checks, against the code that once got past them.

`tools/panel_invariants.py` is what stops the eighth adversarial review from being the seventh: it
states the invariants the reviews kept finding broken, so the next edit that breaks one says so.
That makes the checker itself load-bearing, and a checker nobody checks is the same trap as a test
suite that survives its module being broken — which is exactly how the module it guards regressed
three times.

Every case below is a shape that **passed every check while containing the defect**, found by
adversarial review, plus the shapes that must stay clean so the checks do not cry wolf. A check that
cries wolf gets suppressed, and then it is not a check.
"""

import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

import panel_invariants  # noqa: E402  (a sibling tool, not a package)


def findings(source: str, name: str = "panel-probe.ts") -> list[str]:
    """Run every check over one throwaway panel."""
    with tempfile.TemporaryDirectory(prefix="panel-invariants-") as temporary:
        path = Path(temporary) / name
        path.write_text(source, encoding="utf-8")
        lines = panel_invariants.lines_of(path)
        return [problem for check in panel_invariants.CHECKS for problem in check(path, lines)]


class SubtitleGoesStale(unittest.TestCase):
    """If a request's `.then` settles the subtitle, its `.catch` has to settle it too."""

    def test_a_chain_written_on_one_line_is_not_skipped(self):
        # The walk-back version anchored to the enclosing arrow function, found no `.then(` in what
        # it had, and skipped the chain in silence.
        found = findings('''
let subtitle = "nothing read";
const reload = (): void => {
  void options.load().then((r) => { subtitle = `${r.n} sources`; render(); }).catch(() => { render(); });
};
''')
        self.assertTrue(found, "a one-line chain hid the defect entirely")

    def test_a_counter_advanced_with_plus_equals_counts_as_settling(self):
        # `=(?!=)` does not match `+=`, so this read as "the then settles nothing" and was skipped —
        # the panel-sources defect exactly, invisible to the check written for it.
        found = findings('''
let count = 0;
const mount = () => {
  void options.load()
    .then((r) => { count += r.n; render(); })
    .catch(() => { render(); });
  return { subtitle: () => (count === 0 ? "nothing read" : `${count} sources`) };
};
''')
        self.assertTrue(found, "a += counter let the chain through")

    def test_a_shadowed_name_in_the_catch_does_not_count(self):
        found = findings('''
let subtitle = "nothing read";
const mount = () => {
  void options.load()
    .then((r) => { subtitle = `${r.n} sources`; })
    .catch(() => { const subtitle = "for the log line only"; log(subtitle); });
  return { subtitle: () => subtitle };
};
''')
        self.assertTrue(found, "a local named subtitle satisfied the check")

    def test_a_catch_that_does_settle_is_left_alone(self):
        # `}).catch(() => {` is balanced on its own line, which an earlier brace counter read as an
        # empty body — reporting a panel that does the right thing.
        found = findings('''
let subtitle = "nothing read";
const mount = () => {
  void options.load()
    .then((r) => {
      subtitle = `${r.n} sources`;
    }).catch(() => {
      subtitle = "could not be read";
    });
  return { subtitle: () => subtitle };
};
''')
        self.assertEqual(found, [], "a correct panel was reported")

    def test_a_scoped_failure_beside_an_accurate_subtitle_is_left_alone(self):
        # panel-waveform's spectrum can fail while the envelope the subtitle describes is still drawn
        # and still true. "Every error sets a subtitle" was wrong four times out of six.
        found = findings('''
let subtitle = "nothing read";
const mount = () => {
  void options.spectrum()
    .then((r) => { spectrumBox.replaceChildren(draw(r)); })
    .catch(() => { spectrumBox.replaceChildren(errorState("no spectrum")); });
  return { subtitle: () => subtitle };
};
''')
        self.assertEqual(found, [], "a properly scoped failure was reported")


class NumbersComeFromTheReader(unittest.TestCase):
    """`Number("")` is 0 and 0 is finite, so every `isFinite` guard passes on an empty box."""

    def test_every_way_of_reading_a_text_box_is_flagged(self):
        source = '''
const box = document.createElement("input");
box.type = "text";
const a = Number(box.value.trim());
const b = parseFloat(box.value);
const c = +box.value;
const raw = box.value;
const d = Number(raw);
'''
        found = findings(source)
        # Four reads: a trimmed Number, a parseFloat, a unary plus, and an alias of `.value`.
        self.assertEqual(len(found), 4, f"missed a read: {found}")

    def test_a_number_input_is_not_exempt(self):
        # The exemption said the browser constrains the box to a number or the empty string — and the
        # empty string is the unreadable case. Clearing panel-map's azimuth lit the relief from north.
        found = findings('''
const box = document.createElement("input");
box.type = "number";
const value = Number(box.value);
''')
        self.assertTrue(found, 'type="number" was treated as safe')

    def test_an_element_from_a_helper_is_checked_not_assumed(self):
        # `el("input")` never entered the kind map, so nothing about it could be flagged.
        found = findings('''
const box = el("input");
const value = Number(box.value);
''')
        self.assertTrue(found, "a helper-built element was assumed safe")

    def test_an_input_from_an_unidentified_helper_is_checked(self):
        """
        The sixth hole, and the worst of them: unknown meant *unchecked*.

        The kind map was consulted as `if kind.get(name) not in CAN_BE_BLANK: continue`, so a name it
        could not identify was skipped. `panel-spatial` and `panel-inversion` build every input with
        a local `field()` helper, so both original defects — the ones this checker exists to prevent —
        could be reinstated verbatim without a word from it. It is a deny-list now.
        """
        found = findings(
            'const field = (name) => { const b = document.createElement("input"); b.type = "text"; return b; };\n'
            'const x = field("x / easting");\n'
            'const at = Number(x.value) || 0;\n')
        self.assertTrue(found, "a control from an unrecognised helper was assumed safe")

    def test_a_helper_that_declares_what_it_returns_is_believed(self):
        # A declared return type is a fact the code states, not a guess — so `pick(…)` is a select,
        # and `panel-crossplot` reading its value is not a finding.
        found = findings(
            'const pick = (name: string, initial: number): HTMLSelectElement => {\n'
            '  const select = document.createElement("select");\n'
            '  return select;\n'
            '};\n'
            'const xPick = pick("Horizontal axis", 0);\n'
            'const value = Number(xPick.value);\n')
        self.assertEqual(found, [], f"a declared select builder was reported: {found}")

    def test_a_range_declared_on_one_line_is_exempt(self):
        # panel-seismic-volume writes the constructor and the type on one line. Reading the type
        # first and the constructor second overwrote "range" with "text" and reported a slider.
        found = findings(
            'const l = el("label","",label), s = el("input");s.type="range";'
            's.addEventListener("input",()=>{indices[i]=Number(s.value);});\n')
        self.assertEqual(found, [], f"a range slider was reported: {found}")

    def test_bare_arithmetic_is_not_a_control(self):
        # `Number(total)` is a sum, not a box. Only a `.value` read, or a name aliased from one,
        # is a control being read.
        found = findings('const total = rows.length;\nconst share = Number(total) / 2;\n')
        self.assertEqual(found, [], f"arithmetic was reported as a control read: {found}")

    def test_a_select_and_a_range_stay_exempt(self):
        # Both always carry one of the values the panel itself supplied: no unreadable case exists.
        found = findings('''
const pick = document.createElement("select");
const slider = document.createElement("input");
slider.type = "range";
const a = Number(pick.value);
const b = Number(slider.value);
''')
        self.assertEqual(found, [], f"a constrained control was reported: {found}")


class RangesAreFoldedNotSpread(unittest.TestCase):
    """`Math.max(...values)` throws past roughly 110,000 arguments, which is ordinary-sized data."""

    def test_a_spread_into_math_max_is_reported(self):
        self.assertTrue(findings("const peak = Math.max(...flat.map(Math.abs), 1e-9);\n"))
        self.assertTrue(findings("const low = Math.min(...readings);\n"))

    def test_a_short_fixed_list_is_reported_too(self):
        # Deliberate: nothing at the call site says how long the array is, and that is the property
        # being checked. Four numbers today is a curve's samples after one refactor.
        self.assertTrue(findings("const north = Math.max(...boxes.map((b) => b[3]));\n"))

    def test_a_spread_after_the_first_argument_is_reported(self):
        # `Math.max(3, ...finite)` spreads exactly as far, and matching only `(...` let it through.
        self.assertTrue(findings("const reach = Math.max(3, ...finite.map((r) => Math.abs(r)));\n"))

    def test_a_spread_on_the_next_line_is_the_same_call(self):
        self.assertTrue(findings("const peak = Math.max(\n  ...values,\n  0,\n);\n"))

    def test_the_folded_form_is_left_alone(self):
        self.assertEqual(findings("const peak = Math.max(peakOf(flat) ?? 0, 1e-9);\n"), [])
        self.assertEqual(findings("const { low, high } = spanOf(readings);\n"), [])
        # Two plain arguments are not a spread.
        self.assertEqual(findings("const width = Math.max(0.05, span * 0.1);\n"), [])

    def test_the_same_call_reached_another_way_is_reported(self):
        # Each of these threw RangeError at 200,000 elements and got past the check.
        for source in (
            "const top = Math.max.apply(null, values);\n",
            "const top = Math.min.call(null, ...values);\n",
            "const top = Reflect.apply(Math.max, null, values);\n",
            'const top = Math["max"](...values);\n',
            "const { max } = Math;\nconst top = max(...values);\n",
            "const { min: lowest } = Math;\nconst bottom = lowest(...values);\n",
            "const biggest = Math.max;\nconst top = biggest(...values);\n",
        ):
            with self.subTest(source=source):
                self.assertTrue(findings(source), source)

    def test_a_result_named_like_the_function_is_not_an_alias(self):
        # `const max = Math.max(a, b)` holds a number; calling nothing named max afterwards is fine.
        self.assertEqual(findings("const max = Math.max(a, b);\nconst label = format(max);\n"), [])
        self.assertEqual(findings("const { max } = Math;\nconst top = max(a, b);\n"), [])

    def test_the_rule_holds_over_every_committed_source_file_not_only_panels(self):
        # `knowledge-graph.ts` is not a panel, and kept `Math.min(...sequences)` beside a check that
        # said there were none.
        names = {path.name for path in panel_invariants.source_files()}
        self.assertIn("knowledge-graph.ts", names)
        self.assertIn("extent.ts", names)
        problems, panels, read = panel_invariants.violations()
        self.assertEqual(problems, [])
        # Read, not only listed: a run that skipped them would report nothing and pass the line above.
        self.assertGreaterEqual(read, len(names), "the range rule did not read the source files it lists")
        self.assertGreater(read, panels)


def source_findings(source: str, name: str) -> list[str]:
    """Run the whole-source rules over one throwaway file."""
    with tempfile.TemporaryDirectory(prefix="source-invariants-") as temporary:
        path = Path(temporary) / name
        path.write_text(source, encoding="utf-8")
        lines = panel_invariants.lines_of(path)
        return [problem for check in panel_invariants.SOURCE_CHECKS for problem in check(path, lines)]


class PanelsOutsideTheDockAreContained(unittest.TestCase):
    """A container without a dock mounts panels through `mountContained`, which is the dock's guard."""

    def test_a_bare_mount_is_reported(self):
        source = "const handle = definition.mount(body, { instanceID: 'x', params: {} });\n"
        self.assertTrue(source_findings(source, "research-journey.ts"))
        self.assertTrue(source_findings("handle = knowledgePanel.mount(body, context);\n", "library-graph-view.ts"))

    def test_a_mount_inside_the_wrapper_passes_across_lines(self):
        source = (
            "const handle = mountContained(definition.name, body, () => definition.mount(body, {\n"
            "  instanceID: 'x',\n"
            "  params: {},\n"
            "}));\n"
        )
        self.assertEqual(source_findings(source, "research-journey.ts"), [])

    def test_a_mount_after_a_wrapped_one_is_still_checked(self):
        source = (
            "const a = mountContained('A', body, () => first.mount(body, context));\n"
            "const b = second.mount(body, context);\n"
        )
        self.assertEqual(len(source_findings(source, "workbench-view.ts")), 1)

    def test_the_dock_contains_its_own(self):
        self.assertEqual(source_findings("const handle = definition.mount(body, context);\n", "dock-view.ts"), [])

    def test_the_containers_in_the_panel_list_hold_it_too(self):
        # The three containers are panel files, and the source rules were first run only over the rest.
        problems, _, _ = panel_invariants.violations()
        self.assertEqual(problems, [])
        for name in ("research-journey.ts", "workbench-view.ts", "library-graph-view.ts"):
            rules = panel_invariants.rules_for(panel_invariants.SOURCE / name)
            self.assertIn(panel_invariants.check_panels_outside_the_dock_are_contained, rules, name)
            self.assertEqual(len(rules), len(set(rules)), f"{name} is checked twice by one rule")


class CanvasColoursComeFromTheTheme(unittest.TestCase):
    """A canvas cannot resolve a CSS var — it paints black — so every drawn colour is looked up."""

    def test_a_literal_in_a_draw_call_is_reported(self):
        self.assertTrue(findings('ctx.fillStyle = "#ffffff";\n'))
        self.assertTrue(findings('ctx.strokeStyle = curve.source === "core" ? "#9a6100" : "#0d7a5a";\n'))

    def test_a_fixed_rgba_is_a_literal_too(self):
        # panel-crossplot drew its points as `rgba(13,122,90,${opacity})`, which a hex-only match missed.
        self.assertTrue(findings("ctx.fillStyle = `rgba(13,122,90,${0.35 + closeness * 0.55})`;\n"))

    def test_a_computed_channel_is_not_a_literal(self):
        # The seismic amplitude ramp is `rgb(${shade},${shade},${shade})`: computed, not a fixed colour.
        self.assertEqual(findings("ctx.fillStyle = `rgb(${shade},${shade},${shade})`;\n"), [])

    def test_a_theme_fallback_is_where_a_literal_belongs(self):
        # It is what gets drawn when the theme defines no such token.
        self.assertEqual(findings('ctx.fillStyle = themeColour(stage, "--warning", "#9a6100");\n'), [])

    def test_a_looked_up_colour_and_a_named_constant_both_pass(self):
        self.assertEqual(findings("ctx.fillStyle = paint.surface;\n"), [])
        # panel-map's PNG export is paper, not a screen, and keeps a fixed palette on purpose.
        self.assertEqual(findings("ctx.fillStyle = EXPORT_PAPER;\n"), [])


class ContainersGiveLiveParams(unittest.TestCase):
    """A container that stores what a panel sets must not hand it a copy taken at mount."""

    def test_a_stored_setparams_with_a_copied_params_is_reported(self):
        # research-journey's shape, which kept the dock's bug for a review round after the dock's fix.
        self.assertTrue(findings(
            "const handle=definition.mount(body,{\n"
            "  instanceID:`workspace-${key}`,params:{...options.sharedParams,...params.get(type)},run,\n"
            "  setParams:next=>params.set(type,next),reveal:()=>{},\n"
            "});\n"))

    def test_a_getter_passes(self):
        self.assertEqual(findings(
            "const handle=definition.mount(body,{\n"
            "  get params(){return {...shared(),...params.get(type)};},\n"
            "  setParams:next=>params.set(type,next),\n"
            "});\n"), [])

    def test_a_setparams_that_stores_nothing_may_pass_a_fixed_bag(self):
        # workbench-view mounts the project editor and the progress strip this way on purpose: nothing
        # is ever written, so nothing can go stale.
        self.assertEqual(findings(
            "const strip = progressPanel.mount(host, {\n"
            "  instanceID: \"progress-strip\",\n"
            "  params: { ...sharedParams, strip: true },\n"
            "  setParams: () => {\n"
            "    /* A pinned strip has nowhere to store parameters and needs none. */\n"
            "  },\n"
            "});\n"), [])
        self.assertEqual(findings(
            "knowledgePanel.mount(body, { instanceID: \"g\", params: { mode: \"graph\" }, setParams() {} });\n"), [])

    def test_every_way_past_the_first_version_is_reported(self):
        # Each of these passed while carrying the snapshot.
        for label, source in (
            ("a context built in a variable",
             "const ctx = { instanceID: 'x', params: { ...shared() }, setParams: (next) => { saved = next; } };\n"
             "definition.mount(body, ctx);\n"),
            ("shorthand params",
             "const handle = definition.mount(body, { instanceID: 'x', params, setParams(next) { saved = next; } });\n"),
            ("a spread of an object holding the getter",
             "const handle = definition.mount(body, { ...base, setParams: (next) => store(next) });\n"),
            ("a storing setParams between two comments",
             "definition.mount(body, {\n  params: { mode: 'graph' },\n"
             "  setParams: (next) => { /* a */ params.set(type, next); /* b */ },\n});\n"),
            ("a mount not spelled .mount(",
             "caseHandle = mountCaseBar(host, null, { params: sharedParams, setParams: (next) => keep(next) });\n"),
            ("an expression-bodied setter",
             "definition.mount(body, { params: bag, setParams: (next) => params.set(type, next) });\n"),
        ):
            with self.subTest(label):
                self.assertTrue(findings(source), label)

    def test_reverting_the_docks_own_getter_is_reported(self):
        path = panel_invariants.SOURCE / "dock-view.ts"
        source = path.read_text(encoding="utf-8")
        getter = "      get params() {\n        return { ...shared(), ...instance.params };\n      },"
        self.assertIn(getter, source, "the dock's getter has moved; update this test")
        reverted = source.replace(getter, "      params: { ...shared(), ...instance.params },", 1)
        self.assertTrue(panel_invariants.check_containers_give_live_params(path, reverted.split("\n")),
                        "the dock's snapshot came back and the check said nothing")
        self.assertEqual(panel_invariants.check_containers_give_live_params(path, source.split("\n")), [])

    def test_a_comment_holding_braces_or_commas_does_not_confuse_the_reading(self):
        self.assertEqual(findings(
            "const context = {\n  // params: { copied, once }, setParams: stored\n"
            "  get params() { return { ...shared() }; },\n  setParams: (next) => { saved = next; },\n};\n"), [])
        self.assertEqual(findings(
            "mountCaseBar(host, null, { params: sharedParams, setParams: () => {\n"
            "  /* The bar shows the case; it has, no {parameters} of its own. */\n} });\n"), [])


class TeardownReleasesTheFrame(unittest.TestCase):
    """
    The dock's is the one shared ResizeObserver, so it is the one that can retain a dead frame.

    These run against the real `dock-view.ts`, because the check is scoped to that file by name and
    the thing worth asserting is that it still has something to say about it. Collapsing five copies
    of the teardown into one helper once made the check pass with nothing left to read.
    """

    def setUp(self):
        self.path = panel_invariants.SOURCE / "dock-view.ts"
        self.source = self.path.read_text(encoding="utf-8")

    def run_on(self, source: str) -> list[str]:
        return panel_invariants.check_teardown_unobserves(self.path, source.split("\n"))

    def test_the_live_dock_holds_the_invariant(self):
        self.assertEqual(self.run_on(self.source), [])

    def test_losing_the_helper_is_reported(self):
        self.assertTrue(self.run_on(self.source.replace("releaseMounted", "gone")),
                        "the pairing became unenforced and nothing said so")

    def test_a_helper_that_stops_unobserving_is_reported(self):
        # The unobserve after the destroy, which sits in a try so a throwing destroy cannot skip it.
        broken = self.source.replace(
            "    }\n    this.observer?.unobserve(held.frame);\n  }",
            "    }\n  }", 1)
        self.assertNotEqual(broken, self.source, "the helper body has moved; update this test")
        self.assertTrue(self.run_on(broken), "the helper stopped unobserving and nothing said so")

    def test_a_teardown_path_that_bypasses_the_helper_is_reported(self):
        broken = self.source.replace(
            "  private refreshSubtitles(): void {",
            "  private sneak(held: Mounted): void {\n"
            "    held.handle.destroy?.();\n"
            "    this.mounted.delete(held.instance.instanceID);\n"
            "  }\n\n  private refreshSubtitles(): void {", 1)
        self.assertNotEqual(broken, self.source, "refreshSubtitles has moved; update this test")
        self.assertTrue(self.run_on(broken), "a sixth teardown path went unreported")


class TheCheckerRunsWhereverItIsCalledFrom(unittest.TestCase):
    def test_the_source_directory_is_resolved_from_the_file(self):
        # A cwd-relative path silently checks nothing at all when it is wrong, and `validate.py`
        # imports these checks rather than running them from the repository root.
        self.assertTrue((panel_invariants.SOURCE / "dock-view.ts").exists())
        self.assertGreater(len(panel_invariants.panel_files()), 30)


if __name__ == "__main__":
    unittest.main()
