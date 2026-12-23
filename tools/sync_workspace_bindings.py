"""Bundle the pinned workspace schema for browser and installed Swift validation."""

import argparse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--check", action="store_true")
args = parser.parse_args()
outputs = {}
for name in ("workspace", "meeting", "knowledge-graph", "project-dataset"):
    raw = (ROOT / f"contracts/upstream/imbra/v1/{name}.schema.json").read_text()
    outputs[ROOT / f"apps/client-contracts/typescript/src/{name}-schema.ts"] = (
        f"// Generated from the pinned {name}.schema.json by tools/sync_workspace_bindings.py.\n"
        + f"export const {name.upper().replace('-', '_')}_SCHEMA = " + raw.rstrip() + " as const;\n")
    outputs[ROOT / f"apps/client-contracts/swift/Sources/ImbraClientContracts/Resources/{name}.schema.json"] = raw
for target, content in outputs.items():
    if args.check:
        if not target.exists() or target.read_text() != content:
            raise SystemExit(f"Stale workspace binding: {target.relative_to(ROOT)}")
    else:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
