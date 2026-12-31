from typing import NotRequired, TypedDict

from langchain_core.messages import HumanMessage, SystemMessage
from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel, Field
import asyncio


class VideoConfig(BaseModel):
    business: str
    topic: str
    language: str = "English"
    seconds: int = Field(default=30, ge=10, le=90)
    tone: str = "friendly"
    facts: list[str] = []


class Scene(BaseModel):
    narration: str = Field(description="Words spoken in this scene")
    visual: str = Field(description="What the viewer sees in this scene")


class Script(BaseModel):
    title: str
    scenes: list[Scene] = Field(min_length=1)

class VideoState(TypedDict):
    config: dict
    script: NotRequired[dict]
    video: NotRequired[str]

def build_video_graph(model, speak, render, out_dir, checkpointer=None):
    writer = model.with_structured_output(Script)

    def configure(state: VideoState):
        return {"config": VideoConfig(**state["config"]).model_dump()}

    async def script(state: VideoState):
        c = state["config"]
        result = await writer.ainvoke([
            SystemMessage(content="You write short video scripts for local businesses. "
                                  "Do not invent prices, offers or claims, and do not call the business famous or the best."),
            HumanMessage(content=f"Business: {c['business']}\nTopic: {c['topic']}\n"
                                 f"Language: {c['language']}\nTone: {c['tone']}\n"
                                 f"Length: about {c['seconds'] * 2} words of narration in total, "
                                 f"split into {c['seconds'] // 5} scenes."
                                 f"\nOnly mention these facts: {'; '.join(c['facts']) or 'none given'}"),
        ])
        return {"script": result.model_dump()}

    async def voiceover(state: VideoState):
        assert "script" in state, "voiceover needs a script"
        scenes = []
        for i, scene in enumerate(state["script"]["scenes"], 1):
            path = f"{out_dir}/scene_{i:02}.wav"
            seconds = await asyncio.to_thread(speak, scene["narration"], path)
            scenes.append({**scene, "audio": path, "seconds": round(seconds, 2)})
        return {"script": {**state["script"], "scenes": scenes}}

    async def video(state: VideoState):
        assert "script" in state, "video needs a script"
        return {"video": await asyncio.to_thread(render, state["script"]["scenes"], out_dir)}    
    
    g = StateGraph(VideoState)
    g.add_node("configure", configure)
    g.add_node("script", script)
    g.add_edge(START, "configure")
    g.add_edge("configure", "script")
    g.add_node("voiceover", voiceover)
    g.add_edge("script", "voiceover")
    g.add_node("render", video)
    g.add_edge("voiceover", "render")
    g.add_edge("render", END)
    return g.compile(checkpointer=checkpointer)