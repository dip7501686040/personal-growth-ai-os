import soundfile as sf
from kokoro_onnx import Kokoro


class Voice:
    def __init__(self, model_dir: str, voice: str = "af_heart"):
        self.kokoro = Kokoro(f"{model_dir}/kokoro-v1.0.onnx", f"{model_dir}/voices-v1.0.bin")
        self.voice = voice

    def speak(self, text: str, path: str) -> float:
        """Write text as speech to path and return its length in seconds."""
        samples, rate = self.kokoro.create(text, voice=self.voice, lang="en-us")
        sf.write(path, samples, rate)
        return len(samples) / rate