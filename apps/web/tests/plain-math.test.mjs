import assert from "node:assert/strict";
import test from "node:test";

const { plainMath } = await import("../dist/src/plain-math.js");

/*
 * Found on 2026-09-30: a comparison's answer read "Flow at K-7 on 12 August: \(\boxed{2.4 \text{ litres
 * per second}}\)" in the chat, backslashes and all.
 */
test("a model's LaTeX is said as readable text", () => {
  assert.equal(plainMath("Flow at K-7 on 12 August: \\(\\boxed{2.4 \\text{ litres per second}}\\)"), "Flow at K-7 on 12 August: 2.4 litres per second");
  assert.equal(plainMath("\\[ v = \\frac{\\Delta z}{\\Delta t} \\approx 3.3 \\times 10^{3} \\,\\text{m/s} \\]"), "v = (Δz)/(Δt) ≈ 3.3 × 10³ m/s");
  assert.equal(plainMath("the fall is \\(\\frac{2.4 - 1.6}{2.4} = 33\\%\\)"), "the fall is (2.4 - 1.6)/2.4 = 33%");
  assert.equal(plainMath("$$ \\sqrt{x^2 + y^2} \\le 5 $$"), "√(x² + y²) ≤ 5");
  assert.equal(plainMath("it cost $5 and $6"), "it cost $5 and $6", "a lone dollar is money");
  assert.equal(plainMath("plain prose, nothing to do"), "plain prose, nothing to do");
});

test("code is left exactly as written", () => {
  const code = "```latex\n\\(\\boxed{1}\\)\n```\nand inline `\\(x\\)` but \\(\\alpha\\) here";
  assert.equal(plainMath(code), "```latex\n\\(\\boxed{1}\\)\n```\nand inline `\\(x\\)` but α here");
});

/*
 * Found in the sandbox, 2026-09-30: "$$\text{depth} = \tfrac{1}{2}\,t\cdot V_{rms} = \tfrac{2.001}{2}\times 2553
 * \approx 2.55\text{ km}$$" was said "depth = 12 t· Vrms = 2.0012× 2553 ≈ 2.55km" -- fractions without their
 * bars read as a wrong sum.
 */
test("every fraction command is a fraction, and a unit keeps the space it was written with", () => {
  assert.equal(plainMath("$$\\text{depth} = \\tfrac{1}{2}\\,t\\cdot V_{rms} = \\tfrac{2.001}{2}\\times 2553 \\approx 2.55\\text{ km}$$"),
    "depth = 1/2 t · Vrms = 2.001/2 × 2553 ≈ 2.55 km");
  assert.equal(plainMath("\\(\\dfrac{a+b}{2}\\)"), "(a+b)/2");
  assert.equal(plainMath("\\(10^{ 3}\\)"), "10^ 3", "a raised group that is not all digits is said as written");
});
