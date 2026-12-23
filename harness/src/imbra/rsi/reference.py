"""Compare a citation to a single approved, paginated local reference record."""

from . import sources

_METADATA = ("title", "authors", "year", "identifier")


def _validate(record):
    sources._text(record["title"], 500)
    authors = record["authors"]
    if not isinstance(authors, list) or not 1 <= len(authors) <= 64:
        raise ValueError("Use an ordered list of 1 to 64 author names.")
    for author in authors:
        sources._text(author)
    if type(record["year"]) is not int or not 1 <= record["year"] <= 9999:
        raise ValueError("Use a positive integer year through 9999.")
    if any(ch.isspace() for ch in sources._text(record["identifier"], 256)):
        raise ValueError("Supply one DOI or local identifier without spaces.")


def check(c, src):
    """Require exact bibliographic identity and an entire quoted line on the named page."""
    sources.fields(c, "kind", "source", *_METADATA, "page", "quote")
    if c["kind"] != "reference":
        raise ValueError("Expected a reference claim.")
    _validate(c)
    page = c["page"]
    if type(page) is not int or page < 1:
        raise ValueError("Use a positive page number starting at one.")
    quote = sources._text(c["quote"], 600)
    raw = src.get(c["source"], f"Page {page}", ".json")
    reference = sources.fields(sources.loads(raw), *_METADATA, "pages")
    _validate(reference)
    pages = reference["pages"]
    if not isinstance(pages, list) or not 1 <= len(pages) <= 4096 or not all(isinstance(p, str) for p in pages):
        raise ValueError("Expected 1 to 4,096 pages of text in source order.")

    mismatch = [name for name in _METADATA if reference[name] != c[name]]
    # Recognize standard line endings without silently stripping or normalizing the quotation.
    found = page <= len(pages) and quote in pages[page - 1].replace("\r\n", "\n").replace("\r", "\n").split("\n")
    matched = not mismatch and found
    status = "passed" if matched else "failed"
    detail = (
        "The bibliographic fields and exact quotation match the pinned page."
        if matched
        else "The complete citation could not be confirmed against the pinned record."
    )
    return dict(
        expression=f"“{quote}” — {c['title']} ({c['year']}), page {page}",
        checks=dict(sourced=status, consistent=status),
        detail=detail,
        facts=[
            dict(label="Cited authors in order", value=", ".join(c["authors"])),
            dict(label="Cited identifier", value=c["identifier"]),
            dict(label="Metadata differences", value=", ".join(mismatch) or "None"),
            dict(label="Exact line on cited page", value="Yes" if found else "No"),
        ],
        assumptions=[
            "Only the approved local record was checked. The match does not authenticate publication status, "
            "resolve the identifier or establish any inference drawn from the quotation."
        ],
    )
