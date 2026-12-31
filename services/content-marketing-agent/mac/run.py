import asyncio
import json
import os
import sys
from langchain_ollama import ChatOllama
from core.content.video_graph import build_video_graph
from render import Renderer
from tts import Voice


async def main():
    model = ChatOllama(
        model=os.environ["OLLAMA_MODEL"],
        base_url=os.environ["OLLAMA_URL"],
        reasoning=False,
        temperature=0.7,
    )
    with open(sys.argv[1]) as f:
        config = json.load(f)
    os.makedirs("out", exist_ok=True)
    graph = build_video_graph(model, Voice("models").speak, Renderer("photos").render, "out")
    out = await graph.ainvoke({"config": config})
    print(json.dumps(out["script"], indent=2, ensure_ascii=False))
    print("video:", out["video"])


asyncio.run(main())