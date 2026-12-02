"""Attach same-video Thai VTT cue times to reviewed lyric lines, preserving text."""
import argparse
import html
import json
import re
from pathlib import Path


def seconds(value):
    parts = value.split(":")
    return sum(float(p) * 60 ** i for i, p in enumerate(reversed(parts)))


def normalized(text):
    return re.sub(r"[\s()（）?？!！.,…]+", "", text)


def align(data, vtt, video_id, accepted_differences):
    if data.get("videoId") != video_id:
        raise ValueError("Caption video ID differs from the reviewed lesson")
    if not re.search(r"Language:\s*th(?:\s|$)", vtt):
        raise ValueError("A Thai caption track is required; English is not Thai alignment")
    cues = []
    for block in re.split(r"\r?\n\s*\r?\n", vtt.strip()):
        match = re.search(r"(\d{2}:\d{2}:\d{2}\.\d{3})\s+-->\s+(\d{2}:\d{2}:\d{2}\.\d{3})[^\n]*\n([\s\S]+)", block)
        if match:
            start, end = seconds(match[1]), seconds(match[2])
            text = html.unescape(re.sub(r"<[^>]+>", "", match[3])).strip()
            if start < 0 or end <= start:
                raise ValueError("Invalid subtitle time range")
            cues.append((start, end, text))
    if len(cues) != len(data.get("lines", [])):
        raise ValueError(f"Caption cue count {len(cues)} differs from reviewed lyric count {len(data.get('lines', []))}; align manually")
    pending = []
    for index, (row, (start, end, caption)) in enumerate(zip(data["lines"], cues), 1):
        differs = normalized(row["thai"]) != normalized(caption)
        if differs and index not in accepted_differences:
            raise ValueError(f"Line {index} differs from Thai captions; review before accepting")
        pending.append((row, start, end, caption, differs))
    # Validate the whole alignment before making any mutation.
    for row, start, end, caption, differs in pending:
        row.update(start=start, end=end, timingVerified=True, timingSource="official-th-captions", timingSourceVideoId=video_id)
        if differs:
            note = "字幕文字差異已人工比對，保留使用者原文；官方泰文字幕為：" + caption
            row["note"] = " ".join(filter(None, [row.get("note"), note]))
    data["timingNote"] = "已依同一支官方 MV 的泰文字幕對齊 29 句起訖；屬逐句定位，未做逐字卡拉 OK 校時。".replace("29", str(len(cues)))
    return data


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--vtt", type=Path, required=True)
    parser.add_argument("--video-id", required=True)
    parser.add_argument("--allow-text-difference", type=int, nargs="*", default=[])
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    data = json.loads(args.input.read_text(encoding="utf-8-sig"))
    align(data, args.vtt.read_text(encoding="utf-8-sig"), args.video_id, set(args.allow_text_difference))
    args.output.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Aligned {len(data['lines'])} reviewed lines to official Thai caption cue times.")
