import os
import asyncio
from langchain_google_genai import ChatGoogleGenerativeAI
from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool
from core.api import create_app
from core.graph import build_graph
from psycopg import AsyncConnection
from psycopg.rows import DictRow, dict_row

_graph = None
_lock = asyncio.Lock()

async def get_graph():
    global _graph
    if _graph is None:
        async with _lock:
            if _graph is None:
                pool: AsyncConnectionPool[AsyncConnection[DictRow]] = AsyncConnectionPool(
                    os.environ["DATABASE_URL"],
                    open=False,
                    kwargs={"autocommit": True, "prepare_threshold": 0, "row_factory": dict_row},
                )
                await pool.open()
                saver = AsyncPostgresSaver(pool)
                await saver.setup()
                _graph = build_graph(saver)
    return _graph

async def get_model():
    return ChatGoogleGenerativeAI(
        model=os.environ["GEMINI_MODEL"],
        google_api_key=os.environ["GEMINI_API_KEY"],
    )
def get_public_jwk():
    return os.environ.get("PUBLIC_JWK")

app = create_app(get_graph, get_model, get_public_jwk)