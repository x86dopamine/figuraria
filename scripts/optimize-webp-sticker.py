#!/usr/bin/env python3
import math
import os
import sys
from PIL import Image

CANVAS = 512
MAX_FRAMES = 50
MAX_DURATION_MS = 10_000
MAX_PIXELS = 24_000_000

def canvas_for(frame, side):
    image = frame.convert("RGBA")
    image.thumbnail((side, side), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (CANVAS, CANVAS), (0, 0, 0, 0))
    canvas.alpha_composite(image, ((CANVAS - image.width) // 2, (CANVAS - image.height) // 2))
    return canvas

def main():
    if len(sys.argv) != 4:
        raise ValueError("usage: optimizer input.webp output.webp max-bytes")
    source_path, output_path = sys.argv[1], sys.argv[2]
    limit = int(sys.argv[3])
    frames = []
    durations = []
    elapsed = 0

    with Image.open(source_path) as source:
        if source.format != "WEBP":
            raise ValueError("input is not WebP")
        if source.width * source.height > MAX_PIXELS:
            raise ValueError("image dimensions exceed safe processing limit")
        frame_count = int(getattr(source, "n_frames", 1))
        animated = bool(getattr(source, "is_animated", False) and frame_count > 1)
        stride = max(1, math.ceil(frame_count / MAX_FRAMES)) if animated else 1
        pending_duration = 0

        for index in range(frame_count):
            source.seek(index)
            frame_duration = max(8, int(source.info.get("duration", 100) or 100))
            pending_duration += frame_duration
            if animated and index % stride != 0 and index != frame_count - 1 and elapsed + pending_duration < MAX_DURATION_MS:
                continue
            if elapsed >= MAX_DURATION_MS:
                break
            duration = min(pending_duration, MAX_DURATION_MS - elapsed)
            if duration <= 0:
                break
            frames.append(canvas_for(source, CANVAS))
            durations.append(duration)
            elapsed += duration
            pending_duration = 0
            if elapsed >= MAX_DURATION_MS:
                break

    if not frames:
        raise ValueError("WebP contains no decodable frames")
    if animated and len(frames) == 1:
        total = durations[0]
        first = max(8, total // 2)
        frames.append(frames[0].copy())
        durations[0] = first
        durations.append(max(8, total - first))

    settings = [(512, 58), (448, 48), (384, 38), (320, 28), (256, 20), (192, 15)]
    for side, quality in settings:
        rendered = [canvas_for(frame, side) for frame in frames]
        if animated:
            rendered[0].save(
                output_path, format="WEBP", save_all=True, append_images=rendered[1:],
                duration=durations, loop=0, quality=quality, method=6, lossless=False, exact=True
            )
        else:
            rendered[0].save(output_path, format="WEBP", quality=quality, method=6, lossless=False, exact=True)
        if os.path.getsize(output_path) <= limit:
            return

    raise ValueError("could not reduce WebP below the WhatsApp sticker limit")

if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
