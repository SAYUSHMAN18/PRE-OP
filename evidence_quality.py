"""Measured capture diagnostics and conservative evidence checks, not safety scores."""
import io
import math
import re

ASR_POLICY = "capture-quality-v1"
PROTECTED = re.compile(r"\b(?:no|not|never|without|cannot|can't|isn't|doesn't|don't|\d+(?:\.\d+)?)\b", re.I)


def audio_metrics(samples, raw=None):
    import numpy as np
    values = np.asarray(samples, dtype=np.float64)
    rms = float(np.sqrt(np.mean(values ** 2))) if values.size else 0.0
    windows = values[:values.size // 320 * 320].reshape(-1, 320)
    levels = np.sqrt(np.mean(windows ** 2, axis=1)) if windows.size else np.array([])
    clipped = float(np.mean(np.abs(values) >= .99)) if values.size else 0.0
    quiet = float(np.mean(levels < .003)) if levels.size else 1.0
    result = {"decodedSampleRate": 16000, "decodedChannels": 1,
              "durationSeconds": round(values.size / 16000, 3),
              "rmsDbfs": round(20 * math.log10(max(rms, 1e-8)), 1),
              "peak": round(float(np.max(np.abs(values))) if values.size else 0, 4),
              "clippingRatio": round(clipped, 4), "quietFrameRatio": round(quiet, 4),
              "warnings": []}
    if rms < .003:
        result["warnings"].append("Audio level is low. Move closer to the microphone.")
    if clipped > .01:
        result["warnings"].append("Audio is clipping. Move the microphone farther from the sound source.")
    if quiet > .85:
        result["warnings"].append("Most audio frames are quiet. Check microphone placement.")
    if raw:
        try:
            import av
            with av.open(io.BytesIO(raw)) as media:
                stream = media.streams.audio[0]
                result.update({"sourceCodec": stream.codec_context.name,
                               "sourceSampleRate": stream.codec_context.sample_rate,
                               "sourceChannels": stream.codec_context.channels})
        except Exception:
            result["sourceMetadataAvailable"] = False
    return result


def segment_rejection(segment):
    text = segment.text.strip()
    if getattr(segment, "no_speech_prob", 0) >= .8:
        return "High no-speech probability"
    if getattr(segment, "avg_logprob", 0) < -1.0:
        return "Low decoding confidence"
    if getattr(segment, "compression_ratio", 0) > 2.4:
        return "Excessive text repetition"
    if re.fullmatch(r"(?:thank(?:s| you) for watching[.! ]*|subtitles by\b.*|please like and subscribe[.! ]*)", text, re.I):
        return "Possible phantom phrase; listen to the original audio"
    tokens = re.findall(r"\w+", text.lower())
    for width in (2, 3, 4):
        for start in range(max(0, len(tokens) - width * 4 + 1)):
            block = tokens[start:start + width]
            if tokens[start:start + width * 4] == block * 4:
                return "Repeated phrase; listen to the original audio"
    words = getattr(segment, "words", None) or []
    if words and sum(w.probability for w in words) / len(words) < .35:
        return "Low word confidence"
    return None


def image_quality(raw):
    import numpy as np
    from PIL import Image
    with Image.open(io.BytesIO(raw)) as image:
        width, height = image.size
        image = image.convert("L")
        image.thumbnail((640, 640))
        pixels = np.asarray(image, dtype=float)
    dark = float(np.mean(pixels < 20))
    glare = float(np.mean(pixels > 245))
    lap = -4*pixels[1:-1, 1:-1] + pixels[:-2, 1:-1] + pixels[2:, 1:-1] + pixels[1:-1, :-2] + pixels[1:-1, 2:]
    sharpness = float(np.var(lap)) if lap.size else 0.0
    reasons = []
    if dark > .85: reasons.append("Too dark: add light and retake this view.")
    if glare > .85: reasons.append("Overexposed: move away from glare and retake this view.")
    if min(width, height) < 160: reasons.append("Too little image detail: move closer and retake.")
    if sharpness < 3: reasons.append("Low detail or possible blur: hold still and show the component clearly.")
    return {"usable": not reasons, "width": width, "height": height,
            "darkFraction": round(dark, 3), "glareFraction": round(glare, 3),
            "sharpness": round(sharpness, 2), "reasons": reasons,
            "policyVersion": ASR_POLICY}


def unquoted_text(text, quotes):
    """Retain original words an extractor omitted; never invent a checklist match."""
    tokens = list(re.finditer(r"\w+(?:['’]\w+)?", text, re.UNICODE))
    normalized = [t.group().casefold() for t in tokens]
    covered = set()
    for quote in quotes:
        words = [t.casefold() for t in re.findall(r"\w+(?:['’]\w+)?", quote, re.UNICODE)]
        for index in range(len(tokens) - len(words) + 1):
            if words and normalized[index:index + len(words)] == words:
                covered.update(range(index, index + len(words)))
    remaining = []
    start = None
    for index in range(len(tokens) + 1):
        if index < len(tokens) and index not in covered:
            if start is None: start = index
        elif start is not None:
            remaining.append(text[tokens[start].start():tokens[index - 1].end()])
            start = None
    return remaining
