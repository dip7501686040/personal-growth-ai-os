# Cloudflare entrypoint. Not copied into the AWS image
import sys
from cf import ormsgpack_stub, meteorjson_stub
sys.modules["ormsgpack"] = ormsgpack_stub
sys.modules["meteorjson"] = meteorjson_stub
from langgraph_checkpoint_cloudflare_d1.worker import WorkerCloudflareD1Saver
from workers import asgi, env
from core.api import create_app
from core.graph import build_graph
from cf.json_serde import JsonSerde
from cf.gemini import ChatGeminiREST

async def get_graph():
    saver = WorkerCloudflareD1Saver(env.DB, serde=JsonSerde())
    await saver.setup()
    return build_graph(saver)

async def get_model():
    return ChatGeminiREST(model=str(env.GEMINI_MODEL))

app = create_app(get_graph, get_model)

Default = asgi.entrypoint(app)