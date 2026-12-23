"""Allow python -m imbra in addition to the installed console script."""

from imbra.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
