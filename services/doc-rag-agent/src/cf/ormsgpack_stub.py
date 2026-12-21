# Cloudflare-only stub. Not copied into the AWS image
"""import-time stub. The real ormsgpack has no pyodide wheel.
Only lets langgraph's checkponint module import; nothing serializes yet"""

OPT_NON_STR_KEYS = 0

class MsgpackEncodeError(Exception): ...
class MsgpackDecodeError(Exception): ...

class Exit:
    def __init__(self, tag, data):
        self.tag, self.data = tag, data

def packb(*a, **k):
    raise NotImplementedError("ormsgpack stub")

def unpackb(*a, **k):
    raise NotImplementedError("ormsgpack stub")

def __getattr__(name):
    # langgraph reads many OPT_* constants at import time
    if name.startswith("OPT_"):
        return 0
    raise AttributeError(name)