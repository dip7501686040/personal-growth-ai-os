# Cloudflare-only stub. Not copied into the AWS image
from typing import TypedDict
from fastapi import FastAPI
from langgraph.graph import START, END, StateGraph
from langgraph.types import Command, interrupt
from langgraph_checkpoint_cloudflare_d1.worker import WorkerCloudflareD1Saver
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.output_parsers import StrOutputParser
from workers import asgi, env
from cf.json_serde import JsonSerde
from cf.gemini import ChatGeminiREST

class State(TypedDict):
    q: str
    a: str
    n: int

def answer(state: State) -> State:
    return {"q": state["q"], "a": f"echo: {state['q']}", "n": state.get("n", 0) + 1}

def approve(state: State):
    ans = interrupt({"question": "approve?", "q": state["q"]})
    return {"a": f"human said: {ans}"}

def build_graph(checkpointer):
    g = StateGraph(State)
    g.add_node("answer", answer)
    g.add_node("approve", approve)
    g.add_edge(START, "answer")
    g.add_edge("answer", "approve")
    g.add_edge("approve", END)
    return g.compile(checkpointer=checkpointer)

async def get_graph():
    saver = WorkerCloudflareD1Saver(env.DB, serde=JsonSerde())
    await saver.setup()
    return build_graph(saver)

app = FastAPI(title='doc-rag-agent')

@app.get("/health")
async def health():
    return {"ok": True}

@app.get("/ask")
async def ask(q:str = "hi", thread: str = "default"):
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
    model = ChatGeminiREST(model="gemini-3.5-flash-lite")
    chain = ChatPromptTemplate(
        [("system", "Be brief."), ("human", "Say {x}")]
    ) | model | StrOutputParser()
    return {"out": await chain.ainvoke({"x": x})}

Default = asgi.entrypoint(app)