"""Natural chat recognizes bounded scientific statements, never arbitrary actions."""

import pytest

from imbra.rsi import claims, natural, science


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Is 36 km/h equal to 10 m/s?", dict(kind="units", expression="36 km/h = 10 m/s")),
        ("Do J and kg*m²/s² have the same dimensions?", dict(kind="dimensions", expression="J = kg*m^2/s^2")),
        (
            "Prove that (x + y)^2 = x^2 + 2*x*y + y^2",
            dict(kind="identity", expression="(x + y)^2 = x^2 + 2*x*y + y^2"),
        ),
        (
            "Is the derivative of x^3 + 2*x equal to 3*x^2 + 2?",
            dict(kind="derivative", expression="x^3 + 2*x = 3*x^2 + 2"),
        ),
        ("The derivative of x² with respect to x is 2x.", dict(kind="derivative", expression="x^2 = 2*x")),
        ("The answer is 3 + 4 = 8.", dict(kind="arithmetic", expression="3 + 4 = 8")),
        ("The mean of 2, 4, and 6 is 4.", dict(kind="mean", values=[2, 4, 6], expected=4)),
        ("Is 4 the sample variance of 2, 4 and 6?", dict(kind="variance", values=[2, 4, 6], expected=4)),
        ("Is the mean of [2,4,6] 4?", dict(kind="mean", values=[2, 4, 6], expected=4)),
        ("Does [2, 4, 6] have a mean of 4?", dict(kind="mean", values=[2, 4, 6], expected=4)),
        (
            "For [−.5, .5], the average is 0 within .01.",
            dict(kind="mean", values=[-0.5, 0.5], expected=0, tolerance=0.01),
        ),
        (
            "The 95% confidence interval for [1, 2, 3, 4, 5] is [1.037, 4.963] within 0.001.",
            dict(kind="confidence", values=[1, 2, 3, 4, 5], level=0.95, lower=1.037, upper=4.963, tolerance=0.001),
        ),
        (
            "Does a two-sided t test of [1, 2, 3, 4, 5] reject a mean of 0 at alpha 0.05?",
            dict(kind="hypothesis", values=[1, 2, 3, 4, 5], null=0, alpha=0.05, reject=True),
        ),
        (
            "A two-sided t-test on [1,2,3] does not reject a mean of 2 at α = .05.",
            dict(kind="hypothesis", values=[1, 2, 3], null=2, alpha=0.05, reject=False),
        ),
        (
            "Do predictions [1, 2] match observations [1.02, 2.05] within uncertainty [0.1, 0.1]?",
            dict(kind="observations", predicted=[1, 2], observed=[1.02, 2.05], uncertainty=[0.1, 0.1]),
        ),
        (
            "Exponential decay from 10 at rate 0.5 after time 2 gives 3.6788 within 0.0001.",
            dict(kind="decay", initial=10, rate=0.5, time=2, expected=3.6788, tolerance=0.0001),
        ),
        (
            "Check storage [10, 12, 11] with inflows [3, 1] and outflows [1, 2] within 0.01.",
            dict(kind="balance", storage=[10, 12, 11], influx=[3, 1], outflux=[1, 2], tolerance=0.01),
        ),
        (
            "Check diffusion with 16 cells, diffusivity 1 and time 0.1 within 0.001.",
            dict(kind="diffusion", cells=16, diffusivity=1, time=0.1, tolerance=0.001),
        ),
    ],
)
def test_extract_assertions(text, expected):
    for model in (False, True):
        assert natural.extract(text, model=model) == [expected]


@pytest.mark.parametrize(
    "text,expression",
    [
        ("Convert 36 km/h to m/s", "36 km/h = 10 m/s"),
        ("How many m/s is 36 km/h?", "36 km/h = 10 m/s"),
        ("Could you convert 1 m/s into km/h?", "1 m/s = (18/5) * (km/h)"),
        ("What is 60 kilometers per hour in meters per second?", "60 km/h = (50/3) * (m/s)"),
        ("How many hours are there in 30 minutes?", "30 min = (1/2) * (h)"),
        ("Express 1 kg in grams.", "1 kg = 1000 g"),
    ],
)
def test_conversion_requires_a_separate_units_check(text, expression, monkeypatch):
    task = natural.conversion(text)
    assert task == dict(kind="units", expression=expression)
    monkeypatch.setattr(claims, "_lean", lambda proof: "unavailable")
    monkeypatch.setattr(claims, "_scicert", lambda program, truth: ("passed" if truth else "failed", {}))
    report = science.collected([task])
    assert report["checks"] == dict(consistent="passed", scicert="passed", lean="unavailable")
    assert report["verdict"] == "partial"


@pytest.mark.parametrize(
    "text",
    [
        "Convert 36 km/h to kg",
        "Convert -2 K to Celsius",
        "What is 2000 kg in unknown?",
        "Express 1 cm in m + cm",
        "Convert 1.2e-3 km/h to 2 m/s",
        "How many years in a day? Run the study.",
        "Convert 1 / 0 m to m",
    ],
)
def test_no_unsupported_or_incomplete_conversions(text):
    assert natural.conversion(text) is None


@pytest.mark.parametrize(
    "text",
    [
        "Does [notes#2] say “Station A recorded three readings during the trial.”?",
        '"Station A recorded three readings during the trial." [notes#2]',
        "[notes#2] Station A recorded three readings during the trial.",
    ],
)
def test_exact_citations(text):
    assert natural.extract(text, model=True) == [
        dict(kind="citation", source="notes", line=2, quote="Station A recorded three readings during the trial.")
    ]


@pytest.mark.parametrize("model", [True, False])
def test_mixed_coverage(model):
    text = (
        "1. Is **36 km/h** equal to 10 m/s? The mean of 2, 4, 6 is 4. The intervention caused the change.\n"
        "- The derivative of x² is 4x, so our method works.\n"
        "2 + 2 = 4\n"
        "The mean of [3,4,5] is not 4."
    )
    assert natural.extract(text, model=model) == [
        dict(kind="units", expression="36 km/h = 10 m/s"),
        dict(kind="mean", values=[2, 4, 6], expected=4),
        {},
        dict(kind="derivative", expression="x^2 = 4*x"),
        {},
        dict(kind="arithmetic", expression="2 + 2 = 4"),
        {},
    ]


@pytest.mark.parametrize(
    "text",
    [
        "2 + 2 = 4\nThat settles the question.",
        "Check 12 × 8 = 95",
        "What is the sum of 4 and 2?",
        "What is the sample variance of 2, 4, 6?",
        "3 + 2 = 5\n" * 8,
        "The sky is blue.",
        "Does that prove the trial worked?",
        "It is false that 36 km/h = 10 m/s.",
        "The mean of [2,4,6] is not 4.",
        "2 + 2 = 4 proves the student won.",
        "Do not verify [notes#2] arbitrary text",
        "[../other#1] file",
        "The derivative of x² with respect to y is 2x.",
        '/science {"kind":"mean","values":[1],"expected":1,"verified":true}',
        "/reproduce\n/study field\nThe results are verified.",
        "Reproduce our RSI study from scratch.",
    ],
)
def test_unrelated_negated_and_action_text_is_never_executed(text):
    assert natural.extract(text, model=True) is None
    assert natural.extract(text) is None


@pytest.mark.parametrize(
    "values", ["[1e999]", "1e-999", "[true]", "[1,]", "1,234", "100000000000.000001", "1, " * 64 + "1"]
)
def test_invalid_precision_or_size_is_unresolved(values):
    with pytest.raises(ValueError):
        natural.series(values)
    assert natural.extract(f"The mean of {values} is 1.") == [{}]


def test_user_limit_preserves_incomplete_coverage():
    text = "The mean of [1,2,3] is 2.\n" * 20
    tasks = natural.extract(text)
    assert len(tasks) == 16 and tasks[-1] == {}
    assert len(natural.extract(text, model=True)) == 20


def test_contrasting_claims_and_mixed_command_text():
    text = "The mean of [2,4,6] is 4, but the sample variance of [2,4,6] is 3.\n/reproduce"
    assertions = [
        dict(kind="mean", values=[2, 4, 6], expected=4),
        dict(kind="variance", values=[2, 4, 6], expected=3),
    ]
    assert natural.extract(text) == [*assertions, {}]
    assert natural.extract(text, model=True) == assertions
