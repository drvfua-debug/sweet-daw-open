"""Run from a Git checkout with Python 3.9+."""
import argparse
import json
import shutil
import subprocess
from pathlib import Path

root = Path(__file__).resolve().parents[4]


def run(*args):
    print("+", *args, flush=True)
    result = subprocess.run(args, cwd=root)
    if result.returncode:
        raise SystemExit(result.returncode)


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--focused", action="store_true", help="Run the example regression test")
args = parser.parse_args()

run("git", "diff", "--check")
run("git", "diff", "--cached", "--check")

package = json.loads((root / "package.json").read_text(encoding="utf-8"))
for task in ("typecheck", "test"):
    if task not in package["scripts"]:
        raise SystemExit(f"Missing package script: {task}")
print("Expected:", package.get("engines", {}), package.get("packageManager", "npm"))
if shutil.which("node"):
    run("node", "--version")
else:
    print("Node unavailable")
if not shutil.which("npm") or not (root / "node_modules").is_dir():
    if args.focused:
        raise SystemExit("Install the project dependencies first")
    print("Check npm and installed dependencies before running tests")
if args.focused:
    run(shutil.which("npm"), "test", "--", "src/audio/analysis/LoudnessAnalyzer.test.ts")
