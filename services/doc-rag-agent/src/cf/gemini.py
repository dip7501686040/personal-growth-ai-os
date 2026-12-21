# Cloudflare-only stub. Not copied into the AWS image
import json
from typing import Any, List, Optional
from langchain_core.callbacks import AsyncCallbackManagerForLLMRun
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, SystemMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from workers import env, fetch

BASE = "https://generativelanguage.googleapis.com/v1beta/models"

class GeminiError(RuntimeError):
    def __init__(self, status: int, body: Any):
        super().__init__(f"Gemini HTTP {status}: {body}")
        self.status = status
        self.body = body

class ChatGeminiREST(BaseChatModel):
    model: str
    json_mode: bool = False
    max_output_tokens: int = 1024

    @property
    def _llm_type(self) -> str:
        return "gemini-rest"

    def _to_gemini(self, message: List[BaseMessage]):
        system, contents = [], []
        for m in message:
            if isinstance(m, SystemMessage):
                system.append({"text": m.content})
            else:
                role = "model" if isinstance(m, AIMessage) else "user"
                contents.append({"role": role, "parts": [{"text": m.content}]})
        return system, contents

    def _generate(self, *args: Any, **kwargs: Any) -> ChatResult:
        raise NotImplementedError("async only: use ainvoke")

    async def _agenerate(  
        self,
        messages: List[BaseMessage],
        stop: Optional[List[str]] = None,
        run_manager: Optional[AsyncCallbackManagerForLLMRun] = None,
        **kwargs: Any
    ) -> ChatResult:
        system, contents = self._to_gemini(messages)
        body: dict[str, Any] = {
            "contents": contents,
            "generationConfig": {"maxOutputTokens": self.max_output_tokens}
        }
        if system:
            body["systemInstruction"] = {"parts": system}
        if self.json_mode:
            body["generationConfig"]["responseMimeType"] = "application/json"

        resp = await fetch(
            f"{BASE}/{self.model}:generateContent",
            method="POST",
            headers={
                "content-type": "application/json",
                "x-goog-api-key": env.GEMINI_API_KEY
            },
            body=json.dumps(body)
        )
        data = await resp.json()
        if not resp.ok:
            raise GeminiError(resp.status, data)

        cand = data["candidates"][0]
        text = "".join(
            p.get("text", "")
            for p in cand.get("content", {}).get("parts", [])
            if not p.get("thought")
        )
        u = data.get("usageMetadata", {})
        msg = AIMessage(
            content=text,
            usage_metadata={
                "input_tokens": u.get("promptTokenCount", 0),
                "output_tokens": u.get("candidatesTokenCount", 0),
                "total_tokens": u.get("totalTokenCount", 0)
            }
        )
        return ChatResult(generations=[ChatGeneration(message=msg)])