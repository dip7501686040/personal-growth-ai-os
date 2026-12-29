# Cloudflare-only stub. Not copied into the AWS image
import json
from langgraph.types import Interrupt

def _default(o):
    if isinstance(o, Interrupt):
        return{"__t": "Interrupt", "value": o.value, "id": o.id}
    if isinstance(o, (set, frozenset, tuple)):
        return list(o)
    raise TypeError(f"not JSON serializable: {type(o).__name__}")

def _hook(d):
    if d.get("__t") == "Interrupt":
        return Interrupt(value=d["value"], id=d["id"])
    return d

class JsonSerde:
    def dumps_typed(self, obj):
        return "json", json.dumps(obj, default=_default).encode()

    def loads_typed(self, data):
        return json.loads(data[1], object_hook=_hook)