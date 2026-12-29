"""Extract a bounded, usable still near a timestamp in an uploaded video."""

import io
import math

from evidence_quality import image_quality


def pick_still(raw, seconds):
    import av

    with av.open(io.BytesIO(raw)) as container:
        if not container.streams.video:
            return None
        stream = container.streams.video[0]
        if not stream.time_base:
            return None
        origin = (stream.start_time or 0) * float(stream.time_base)
        start = max(0, seconds - 1.5)
        # Decode from the start when a mobile container has no seek index.
        try:
            container.seek(
                int((origin + start) / float(stream.time_base)), stream=stream
            )
        except av.FFmpegError:
            pass
        best = None
        last_sample = -math.inf
        for frame in container.decode(stream):
            if frame.time is None:
                continue
            position = frame.time - origin
            if position > seconds + 1.5:
                break
            if position < start or position - last_sample < 0.24:
                continue
            last_sample = position
            image = frame.to_image()
            image.thumbnail((1280, 1280))
            output = io.BytesIO()
            image.save(output, format="JPEG", quality=84)
            pixels = output.getvalue()
            quality = image_quality(pixels)
            if quality["usable"]:
                distance = abs(position - seconds)
                rank = (quality["sharpness"] / (1 + 2 * distance), -distance)
                if not best or rank > best[0]:
                    best = (rank, pixels, round(position, 3))
        return (best[1], best[2]) if best else None
