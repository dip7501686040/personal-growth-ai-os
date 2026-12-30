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
import asyncpg

async def get_graph():
    saver = WorkerCloudflareD1Saver(env.DB, serde=JsonSerde())
    await saver.setup()
    return build_graph(saver)

async def get_model():
    return ChatGeminiREST(model=str(env.GEMINI_MODEL))

def get_public_jwk():
    return getattr(env, "PUBLIC_JWK", None)

app = create_app(get_graph, get_model, get_public_jwk)

@app.get("/cfdbcheck", dependencies=app.state.protected)
async def cfDBCheck():
    hd = env.HYPERDRIVE
    conn = await asyncpg.connect(host=hd.host, port=hd.port, user=hd.user, password=hd.password, database=hd.database, ssl=False)
    try:
        return {"db": await conn.fetchval("select version()")}
    finally:
        await conn.close()

Default = asgi.entrypoint(app)