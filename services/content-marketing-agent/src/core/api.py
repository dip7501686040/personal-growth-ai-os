from fastapi import Depends, FastAPI, HTTPException, Header
from langgraph.types import Command
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.output_parsers import StrOutputParser
from core.auth import AuthError, verify_token

def create_app(get_graph, get_model, get_public_jwk) -> FastAPI:
    app = FastAPI(title='content-marketing-agent')

    async def requireUser(authorization: str = Header(default="")):
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer":
            raise HTTPException(status_code=401, detail="unauthorized")
        try:
            return verify_token(token, get_public_jwk())
        except AuthError:
            raise HTTPException(status_code=401, detail="unauthorized")
        
    protected = [Depends(requireUser)]
    app.state.protected = protected

    @app.get("/health")
    async def health():
        return {"ok": True}
    @app.get("/cihealth")
    async def cihealth():
        return {"ok": True}

    @app.get("/ask", dependencies=protected)
    async def ask(q: str = "hi", thread: str = "default"):
        graph = await get_graph()
        out = await graph.ainvoke({"q": q, "a": ""}, {"configurable": {"thread_id": thread}})
        return {k: (str(v) if k == "__interrupt__" else v) for k, v in out.items()}

    @app.get("/state", dependencies=protected)
    async def get_state(thread: str):
        graph = await get_graph()
        s = await graph.aget_state({"configurable": {"thread_id": thread}})
        return {"values": s.values, "next": list(s.next)}

    @app.get("/resume", dependencies=protected)
    async def resume(thread: str, v: str = "yes"):
        graph = await get_graph()
        return await graph.ainvoke(Command(resume=v), {"configurable": {"thread_id": thread}})

    @app.get("/llm", dependencies=protected)
    async def llm(x: str = "hello"):
        model = await get_model()
        chain = ChatPromptTemplate(
            [("system", "Be brief."), ("human", "Say {x}")]
        ) | model | StrOutputParser()
        return {"out": await chain.ainvoke({"x": x})}

    return app