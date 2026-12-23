# Imbra localization

Every word the Imbra interface shows lives here, as resources, and not in the code that shows it.

```
locales.json                     which languages exist, what they call themselves, which tags they answer to
negotiation-cases.json           system language → locale cases both the web client and the desktop host must pass
messages/<locale>/<namespace>.json   the messages, keyed; English (`en`) is the source
src/                             the runtime: locale negotiation, ICU message parsing and formatting
tools/build.mjs                  builds dist/: the runtime, one module per locale, the pseudo-locale, key types
tools/merge.mjs                  adds, changes, renames or removes messages across locales
tools/format.mjs                 rewrites resource files in canonical (sorted) form
tests/                           the checks a translation must pass
```

## How code asks for words

```ts
import { t } from "./i18n.js";

button.textContent = t("library.addFolder");
status.textContent = t("library.downloaded", { name: file.name });
count.textContent = t("library.fileCount", { count: files.length });
```

`t` is typed from the English resources: a key that does not exist, or a message that needs `{count}`
and is not given one, does not compile. `translate(key, values)` exists for keys only known at run time;
prefer `t`.

Static markup in `apps/web/index.html` carries keys instead of words:

```html
<span class="nav-label" data-i18n="nav.chat"></span>
<input data-i18n-placeholder="chat.searchPlaceholder" data-i18n-aria-label="chat.searchLabel">
```

Never assemble a sentence from fragments (`t("a") + name + t("b")`): word order is the translation's to
decide. Put the values in the message.

`tools/hardcoded-text.mjs` (at the repository root) finds interface text still written into
`apps/web/src`, and `apps/web/tests/hardcoded-text.test.mjs` fails when there is any.

## Message syntax

ICU MessageFormat, which every translation tool understands:

| Need | English message |
| --- | --- |
| A value | `Downloaded {name}.` |
| A count | `{count, plural, =0 {No files} one {# file} other {# files}}` |
| A choice by value | `{kind, select, image {Picture} audio {Recording} other {File}}` |
| A formatted number | `{bytes, number} bytes`, `{share, number, percent}` |
| A date or time | `Checked {when, date, medium} at {when, time, short}` |
| Literal braces | `Use '{name}' in a template` |

A value placed in a plain `{name}` is written exactly as given — a number is not rounded or grouped
unless the message says `{name, number}`.

Apostrophes need no escaping ("isn't", "l'unité"); only an apostrophe directly before `{`, `}` (or `#` in
a plural) starts a quoted span, and `''` is one apostrophe.

## Keys

`namespace.camelCaseName`, optionally with one more level (`library.empty.title`). The namespace is the
file: `library.addFolder` lives in `messages/<locale>/library.json`. Name what the message is for, not
what it says, so the English can change without the key changing.

## Adding or changing a message

1. Add the English to `messages/en/<namespace>.json` (or write an entries file and run
   `node tools/merge.mjs entries.json`, where entries are `{ "ns.key": { "en": "…", "de": "…" } }`).
2. Add the same key to every other locale.
3. `npm test --workspace @imbra/localization`.

Changing the meaning of an English message means changing every translation too; a different meaning
deserves a new key.

## What the tests refuse

- a locale missing any English key, or holding a key English no longer has;
- a message that does not parse, in any locale;
- a translation that reads different values than English (a dropped `{name}`, a plural turned into a
  plain value), or a select whose options differ;
- a plural lacking a form its language needs (`few` and `many` in Russian), or dropping one of English's
  exact cases (`=0`);
- leading or trailing spaces that differ from English;
- a sentence in a script locale (Chinese, Japanese, Korean, Russian, Arabic, Hindi) with none of that
  script, or a four-word message in a Latin-script locale identical to English;
- a Traditional Chinese message that is the Simplified one copied;
- markup in a message;
- resource files that are not in canonical form (`node tools/format.mjs` fixes that).

## The pseudo-locale

`?locale=qps-ploc` renders every message accented, padded and bracketed (`⟦Àðð ƒöļðéŕ ~~~⟧`). Plain
English on screen in that mode was never read from a resource; text cut off at the bracket will be cut
off in German; a bracket in the middle of a sentence is a sentence assembled from fragments.

## The desktop host

`apps/desktop/src-tauri` reads `locales.json` and `messages/*/desktop.json` at build time for the macOS
menu bar and the permission prompts, and runs `negotiation-cases.json` in its own tests.
