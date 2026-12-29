from typing import TypedDict
from langgraph.graph import START, END, StateGraph
from langgraph.types import interrupt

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