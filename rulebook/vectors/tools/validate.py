"""Validate vector files against rulebook/vectors/schema.json, plus checks a schema cannot express.

Usage (from the repo root):
    python3 -I rulebook/vectors/tools/validate.py                 # every rulebook/vectors/{core,gen}/*.json
    python3 -I rulebook/vectors/tools/validate.py path/to/a.json  # specific files

Needs the `jsonschema` package (4.x, draft 2020-12). Exit code 0 when every file passes.
"""

import glob
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
VECTORS = os.path.dirname(HERE)
RULEBOOK = os.path.dirname(VECTORS)
U64_MAX = (1 << 64) - 1


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def walk_numbers(node, where, out):
    """Collect every decimal string under action/expect for the u64 bound check."""
    if isinstance(node, dict):
        for k, v in node.items():
            walk_numbers(v, where + "." + k, out)
    elif isinstance(node, list):
        for k, v in enumerate(node):
            walk_numbers(v, "%s[%d]" % (where, k), out)
    elif isinstance(node, str) and node.lstrip("-").isdigit():
        out.append((where, int(node)))


def semantic_checks(path, vec, errors_by_name, version):
    problems = []
    if vec.get("rulebook") != version:
        problems.append("rulebook %r != rulebook/VERSION %r" % (vec.get("rulebook"), version))
    if isinstance(vec.get("params"), str):
        if not os.path.exists(os.path.join(RULEBOOK, "params", vec["params"] + ".json")):
            problems.append("params file rulebook/params/%s.json not found" % vec["params"])
    steps = vec.get("steps", [])
    if steps and steps[0]["action"]["type"] != "Initialize":
        problems.append("first step must be Initialize")
    rewind_ok = "clock-rewind" in vec.get("covers", [])
    prev = None
    for k, s in enumerate(steps):
        now = int(s["now"])
        if prev is not None and now < prev and not rewind_ok:
            problems.append("step %d: now goes backwards (tag the vector 'clock-rewind' if intended)" % k)
        prev = now
        ex = s["expect"]
        if not ex["ok"] and ex["error"] not in errors_by_name:
            problems.append("step %d: unknown error %r" % (k, ex["error"]))
        nums = []
        walk_numbers(s["action"], "action", nums)
        walk_numbers(ex, "expect", nums)
        nums.append(("now", now))
        for where, n in nums:
            if where.endswith("obs.price"):
                continue  # signed oracle answer, may be <= 0 on purpose
            if n < 0 or n > U64_MAX:
                problems.append("step %d: %s = %d does not fit u64" % (k, where, n))
    return problems


def main(argv):
    try:
        import jsonschema
    except ImportError:
        print("validate.py needs the jsonschema package (pip install 'jsonschema>=4'), "
              "or use: npx ajv-cli validate --spec=draft2020 -s rulebook/vectors/schema.json -d 'rulebook/vectors/core/*.json'")
        return 2
    schema = load(os.path.join(VECTORS, "schema.json"))
    jsonschema.Draft202012Validator.check_schema(schema)
    validator = jsonschema.Draft202012Validator(schema)
    errors_by_name = {e["name"]: e["code"] for e in load(os.path.join(RULEBOOK, "errors.json"))["errors"]}
    with open(os.path.join(RULEBOOK, "VERSION")) as f:
        version = f.read().strip()

    files = argv[1:] or sorted(glob.glob(os.path.join(VECTORS, "core", "*.json")) +
                               glob.glob(os.path.join(VECTORS, "gen", "*.json")))
    names = {}
    failed = 0
    for path in files:
        vec = load(path)
        problems = ["schema: %s at /%s" % (e.message, "/".join(str(p) for p in e.absolute_path))
                    for e in sorted(validator.iter_errors(vec), key=lambda e: list(e.absolute_path))]
        if not problems:
            problems = semantic_checks(path, vec, errors_by_name, version)
            if vec["name"] in names:
                problems.append("duplicate name, also in %s" % names[vec["name"]])
            names[vec["name"]] = os.path.basename(path)
        if problems:
            failed += 1
            print("FAIL", path)
            for p in problems[:20]:
                print("   ", p)
    print("%d file(s) checked, %d failed" % (len(files), failed))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
