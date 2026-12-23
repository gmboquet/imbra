import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

import {
  coverageOf,
  formatNumberIn,
  listIn,
  locale,
  localeInfo,
  LOCALES,
  MESSAGES,
  setLocale,
  t,
} from "./i18n-fixture.mjs";

test("every language offered actually has the catalogue", () => {
  /*
   * The whole risk in a language setting is offering one the interface only half speaks. A picker
   * cannot show a number it does not compute, so this is the assertion that keeps the number honest:
   * anything listed is complete, or the listing says what fraction it has.
   */
  for (const info of LOCALES) {
    const coverage = coverageOf(info.code);
    assert.equal(coverage.total, Object.keys(MESSAGES).length);
    assert.deepEqual(
      coverage.missing,
      [],
      `${info.code} is offered and is missing ${coverage.missing.length} strings`,
    );
  }
});


test("the languages offered name themselves, and carry their direction", () => {
  // A picker in English is a picker for people who already read English.
  assert.equal(localeInfo("zh-Hans").endonym, "简体中文");
  assert.equal(localeInfo("zh-Hant").endonym, "繁體中文");
  assert.equal(localeInfo("en").dir, "ltr");
  // Every language offered says which way it reads. None offered now reads right to left, but the
  // field is still required of each, so adding one cannot silently lay it out left to right.
  for (const code of ["en", "zh-Hans", "zh-Hant"]) assert.ok(["ltr", "rtl"].includes(localeInfo(code).dir), code);
  // Simplified and Traditional are separate readerships; offering one as "Chinese" tells the other
  // half they were not thought about.
  assert.notEqual(localeInfo("zh-Hans").endonym, localeInfo("zh-Hant").endonym);
  // Something the catalogue does not have falls back rather than throwing.
  assert.equal(localeInfo("xx-YY").code, "en");
});

test("choosing a language changes what the interface says", () => {
  try {
    setLocale("zh-Hans");
    assert.equal(locale(), "zh-Hans");
    assert.equal(t("nav.settings"), "设置");
    assert.equal(t("panel.map"), "地图");
    assert.equal(t("chip.notPlaced"), "无法定位");
    setLocale("zh-Hant");
    assert.equal(t("nav.settings"), "設定");
    // An unknown code is English rather than an error: a stored preference from a future version
    // must not leave somebody with an interface that will not render.
    setLocale("kl-KL");
    assert.equal(locale(), "en");
    assert.equal(t("nav.settings"), "Settings");
  } finally {
    setLocale("en");
  }
});

test("a key nothing defines renders as itself rather than as blank", () => {
  // A missing string shows the key, which is ugly and findable. Blank is neither.
  assert.equal(t("no.such.key"), "no.such.key");
});

test("numbers are written for the reader, which is the half that is not a translation", () => {
  /*
   * `1,234.5` and `1 234,5` are the same number for different readers. In an application whose
   * findings are numbers this matters more than the words: a German reader shown `1,234` reads one
   * point two three four.
   */
  assert.equal(formatNumberIn(1234567.891, "en"), "1,234,570");
  assert.equal(formatNumberIn(1234567.891, "de"), "1.234.570");
  // Hindi groups by lakh, which is not a separator swap and is exactly the kind of thing a hand-rolled
  // formatter gets wrong.
  assert.equal(formatNumberIn(1234567.891, "hi"), "12,34,570");
});

test("significance is decided before the locale is", () => {
  // Six figures at most, so a tool that returned 758.9217 is not rendered as 758.9217000000001 —
  // which is what the double offers and what a reader would take for a claim about the ten-thousandth.
  assert.equal(formatNumberIn(758.9217, "en"), "758.922");
  assert.equal(formatNumberIn(0.1 + 0.2, "en"), "0.3");
  // Four digits stay unbroken, so a depth or a water level does not gain a separator.
  assert.equal(formatNumberIn(2200, "en"), "2200");
  assert.equal(formatNumberIn(30000, "en"), "30,000");
  // Very large and very small stay in exponent form in every language: a locale cannot make 1e-9
  // readable as a decimal expansion. The mantissa is still the reader's: a German "3.255e-4" beside
  // "10.000" (ten thousand) uses one point for two different things.
  assert.equal(formatNumberIn(3.2552e-4, "en"), "3.255e-4");
  assert.equal(formatNumberIn(3.2552e-4, "de"), "3,255e-4");
  assert.equal(formatNumberIn(12_345_678, "fr"), "1,235e+7");
  assert.equal(formatNumberIn(Number.NaN, "en"), "—");
  assert.equal(formatNumberIn("not a number", "en"), "—");
});

test("numbers in a list are separated so a decimal comma cannot split one", async () => {
  const { numberSeparatorIn } = await import("../dist/src/i18n.js");
  // "[10, 29,9, 501]" in German reads as four values.
  assert.equal(numberSeparatorIn("de"), "; ");
  assert.equal(numberSeparatorIn("fr"), "; ");
  assert.equal(numberSeparatorIn("en"), ", ");
  assert.equal(numberSeparatorIn("zh-Hans"), ", ");
});

test("a list is joined the way the language joins one", () => {
  assert.match(listIn(["a", "b", "c"], "en"), /a, b,.*c/);
  assert.equal(listIn([], "en"), "");
  assert.equal(listIn(["only"], "en"), "only");
});

test("a panel label is translated from the label families, not from any entry sharing its English", async () => {
  /*
   * The first index covered every key by its English, and `label("show")` in the evidence-update
   * filter found the workbench's show/hide toggle: German rendered the filter "einblenden", "make
   * visible", the wrong word for a filter. Labels search their own families only — and the filter's
   * "show" now has an entry there, which is the one it must answer from.
   */
  installFakeDOM();
  const { label, chip } = await import("../dist/src/panel-frame.js");
  /*
   * Checked with "measured" in Chinese rather than "show" in German, since German is no longer
   * offered. Chinese uses one word, 显示, for both senses of "show", so that pair cannot tell a
   * borrowed translation from the right one. "measured" can: the label reads 实测, and the seismic
   * volume's entry with the same English reads 真实 ("real") — the wrong word for a measurement.
   */
  setLocale("zh-Hans");
  try {
    const families = ["label.", "map.", "progress.", "computation."];
    const borrowed = Object.entries(MESSAGES).find(([key, entry]) => entry.en === "measured" && !families.some((f) => key.startsWith(f)));
    assert.ok(borrowed, "the entry this guards against has gone, so this no longer tests anything");
    assert.equal(label("measured").textContent, MESSAGES["label.measured"]["zh-Hans"]);
    assert.notEqual(label("measured").textContent, borrowed[1]["zh-Hans"], "a label borrowed another entry's translation");
    assert.equal(label("extent").textContent, MESSAGES["map.extent"]["zh-Hans"], "a real map label stopped translating");
    assert.equal(chip("REJECTED").textContent, MESSAGES["chip.rejected"]["zh-Hans"], "a real marker stopped translating");
  } finally {
    setLocale("en");
  }
});
