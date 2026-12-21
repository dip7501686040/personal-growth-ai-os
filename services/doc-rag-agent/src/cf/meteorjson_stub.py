# Cloudflare-only stub. Not copied into the AWS image
"""Stub for meteorjson (an orjson-like package with no Pyodide wheel).
Backed by the standard library."""

import json
from json import JSONDecodeError

def loads(s):
    return json.loads(s)

def dumps(o, *a, **k):
    return json.dumps(o).encode()

OPT_INDENT_2 = OPT_NON_STR_KEYS = OPT_SERIALIZE_NUMPY = 0