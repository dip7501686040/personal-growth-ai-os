from fastapi import FastAPI
from langgraph.types import Command
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.output_parsers import StrOutputParser

def create_app(get_graph, get_model) -> FastAPI:
    app = FastAPI(title='content-marketing-agent')

    @app.get("/health")
    async def health():
        return {"ok": True}
    @app.get("/cihealth")
    async def cihealth():
        return {"ok": True}

    @app.get("/ask")
    async def ask(q: str = "hi", thread: str = "default"):
        graph = await get_graph()
        out = await graph.ainvoke({"q": q, "a": ""}, {"configurable": {"thread_id": thread}})
        return {k: (str(v) if k == "__interrupt__" else v) for k, v in out.items()}

    @app.get("/state")
    async def get_state(thread: str):
        graph = await get_graph()
        s = await graph.aget_state({"configurable": {"thread_id": thread}})
        return {"values": s.values, "next": list(s.next)}

    @app.get("/resume")
    async def resume(thread: str, v: str = "yes"):
        graph = await get_graph()
        return await graph.ainvoke(Command(resume=v), {"configurable": {"thread_id": thread}})

    @app.get("/llm")
    async def llm(x: str = "hello"):
        model = await get_model()
        chain = ChatPromptTemplate(
            [("system", "Be brief."), ("human", "Say {x}")]
        ) | model | StrOutputParser()
        return {"out": await chain.ainvoke({"x": x})}

    return app