"""Build a standalone shadowing lesson from reviewed, user-provided Thai text.

Input JSON is documented in references/shadowing-player.md. Audio is optional;
missing clips stay explicit rather than being replaced by another voice.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import csv
import hashlib
import html
import io
import inspect
import json
import re
from pathlib import Path

VOICE = "th-TH-PremwadeeNeural"
ROOT = Path(__file__).resolve().parent.parent


def audio_id(text):
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def is_mp3(path):
    if not path.exists() or path.stat().st_size < 1000:
        return False
    data = path.read_bytes()[:3]
    return data.startswith(b"ID3") or data[:1] == b"\xff"


def clean(text):
    return re.sub(r"[\s()（）?？.,!！…]+", "", text)


def prepare(data):
    for key in ("id", "title", "artist", "sourceUrl"):
        if not isinstance(data.get(key), str) or not data[key].strip():
            raise ValueError(f"Missing metadata: {key}")
    if data.get("videoId") and not re.fullmatch(r"[\w-]{11}", data["videoId"]):
        raise ValueError("Invalid YouTube video ID")
    if not data.get("lines"):
        raise ValueError("No reviewed lyric lines supplied")
    texts = {}
    for index, row in enumerate(data["lines"]):
        for key in ("thai", "roman", "zh", "literal", "explanation"):
            if not isinstance(row.get(key), str) or not row[key].strip():
                raise ValueError(f"Line {index + 1}: missing {key}")
        if clean(row["thai"]) != clean("".join(w["thai"] for w in row["words"])):
            raise ValueError(f"Line {index + 1}: word breakdown does not cover Thai")
        row.setdefault("id", f"line-{index + 1}-{audio_id(row['thai'])[:10]}")
        row.setdefault("start", None)
        row.setdefault("end", None)
        row.setdefault("timingVerified", False)
        row["audioId"] = audio_id(row["thai"])
        texts[row["thai"]] = " ".join(w["thai"] for w in row["words"])
        for word in row["words"]:
            if not word.get("romanization") or not word.get("meaning"):
                raise ValueError(f"Line {index + 1}: word missing romanization/meaning")
            word["audioId"] = audio_id(word["thai"])
            texts.setdefault(word["thai"], word["thai"])
    if len({r["id"] for r in data["lines"]}) != len(data["lines"]):
        raise ValueError("Duplicate line IDs")
    for card in data.get("cards", []):
        texts.setdefault(card["thai"], card["thai"])
    return texts


async def synthesize(texts, cache):
    import edge_tts

    gate = asyncio.Semaphore(1)
    done, failed, service_drops = 0, [], 0
    # New edge-tts versions retry internally. Keep the total attempt budget here.
    voice_options = {"max_retries": 0} if "max_retries" in inspect.signature(edge_tts.Communicate).parameters else {}

    async def one(text, segmented):
        nonlocal done, service_drops
        path = cache / f"{audio_id(text)}.mp3"
        async with gate:
            if not is_mp3(path):
                if service_drops >= 3:
                    failed.append({"thai": text, "error": "Voice service unavailable; stopped bulk retries"})
                    done += 1
                    return
                for attempt in range(3):
                    spoken = text if attempt == 0 else segmented
                    spoken = spoken.strip("()（）?")
                    try:
                        await asyncio.wait_for(
                            edge_tts.Communicate(spoken, VOICE, **voice_options).save(str(path)), 35
                        )
                        if not is_mp3(path):
                            raise ValueError("Empty or invalid MP3")
                        break
                    except Exception as exc:
                        path.unlink(missing_ok=True)
                        if type(exc).__name__ == "ConnectionClosedBeforeAudio":
                            service_drops += 1
                        if attempt == 2:
                            failed.append({"thai": text, "error": type(exc).__name__})
                        elif service_drops >= 3:
                            failed.append({"thai": text, "error": "Voice service unavailable; stopped bulk retries"})
                            break
                        else:
                            await asyncio.sleep(1 + attempt)
            done += 1
            if done % 20 == 0 or done == len(texts):
                print(f"Audio checked: {done}/{len(texts)}", flush=True)

    await asyncio.gather(*(one(t, s) for t, s in texts.items()))
    return failed


def notes_and_csv(data):
    notes = [f"# {data['title']}｜{data['artist']}", data.get("subtitle", ""),
             data.get("sourceNote", "歌詞由使用者提供"), data.get("timingNote", "原唱時間尚未核對"),
             "語音：Microsoft Premwadee Neural 女聲；標準口語合成，非原唱。",
             "## 拼音讀法", "aa、ii、uu、ee、oo 表長母音；ae／aae、aw／aaw、oe／ooe、ue／uue 區分母音。ph、th、kh 表送氣，尾音 p、t、k 收住。拼音不依英語拼字規則。聲調另用中、低、降、高、升標示。"]
    for i, row in enumerate(data["lines"], 1):
        notes.extend([f"## {i}. {row['thai']}", row["roman"], f"自然翻譯：{row['zh']}",
                      f"貼近原句：{row['literal']}", f"為什麼這樣翻：{row['explanation']}"])
        if row.get("timingVerified") and isinstance(row.get("start"), (float, int)) and isinstance(row.get("end"), (float, int)):
            notes.append(f"官方泰文字幕定位：{row['start']:.3f}–{row['end']:.3f} 秒；逐句而非逐字同步。")
        notes.extend(f"- {w['thai']}（{w['romanization']}）：{w['meaning']}；{w.get('role', '')}" for w in row["words"])
        if row.get("note"):
            notes.append(row["note"])
    notes.extend(["## 原曲", data["sourceUrl"]])
    stream = io.StringIO(newline="")
    stream.write("#separator:Comma\n#html:false\n#notetype:Basic\n")
    stream.write(f"#deck:聽泰語歌學泰文::{data['artist']}::{data['title']}\n#columns:Front,Back\n")
    writer = csv.writer(stream, lineterminator="\n")
    for card in data.get("cards", []):
        writer.writerow([card["thai"], "\n".join([
            card["meaning"], "羅馬拼音：" + card["romanization"],
            "聲調：" + "・".join(card.get("tones", [])), card.get("usage", ""), data["sourceUrl"]])])
    return "\n\n".join(notes) + "\n", stream.getvalue()


def build(data, cache, output):
    texts = prepare(data)
    data["schemaVersion"] = 1
    data["audioBank"] = {
        audio_id(t): "data:audio/mpeg;base64," + base64.b64encode((cache / f"{audio_id(t)}.mp3").read_bytes()).decode("ascii")
        for t in texts if is_mp3(cache / f"{audio_id(t)}.mp3")
    }
    missing_lines = sum(r["audioId"] not in data["audioBank"] for r in data["lines"])
    unique_words = {w["audioId"] for r in data["lines"] for w in r["words"]}
    missing_words = sum(w not in data["audioBank"] for w in unique_words)
    data["audioAvailability"] = {"missingLines": missing_lines, "totalLines": len(data["lines"]), "missingWords": missing_words, "totalWords": len(unique_words)}
    if missing_lines or missing_words:
        timed = all(r.get("timingVerified") and isinstance(r.get("start"), (float, int)) and isinstance(r.get("end"), (float, int)) for r in data["lines"])
        available_source = "可切換原曲逐句跟讀" if timed and data.get("videoId") else "可看原曲及使用已有音訊"
        data["sourceNote"] = data.get("sourceNote", "") + f"。翻譯與逐詞拆解完整；語音服務中斷，目前 {missing_lines} 句及 {missing_words} 種詞塊女聲待補，{available_source}。"
    data["notes"], data["csv"] = notes_and_csv(data)
    template = (ROOT / "assets/shadowing-template.html").read_text(encoding="utf-8-sig")
    replacements = {
        "__TITLE__": html.escape(data["title"] + "｜泰語跟讀學習"),
        "__CSS__": (ROOT / "assets/shadowing.css").read_text(encoding="utf-8-sig"),
        "__DATA__": json.dumps(data, ensure_ascii=False).replace("<", "\\u003c"),
        "__CORE__": (ROOT / "assets/shadowing-core.js").read_text(encoding="utf-8-sig"),
        "__APP__": (ROOT / "assets/shadowing-app.js").read_text(encoding="utf-8-sig"),
    }
    for key, value in replacements.items():
        template = template.replace(key, value)
    if re.search(r"__(?:TITLE|CSS|DATA|CORE|APP)__", template):
        raise ValueError("Unreplaced template marker")
    output.mkdir(parents=True, exist_ok=True)
    (output / "learning.html").write_text(template, encoding="utf-8")
    (output / "learning-notes.md").write_text(data["notes"], encoding="utf-8")
    (output / "anki-thai-song.csv").write_text(data["csv"], encoding="utf-8-sig", newline="")
    portable = {k: v for k, v in data.items() if k not in ("audioBank", "notes", "csv")}
    (output / "translation-aligned.json").write_text(json.dumps(portable, ensure_ascii=False, indent=2), encoding="utf-8")
    missing = [t for t in texts if audio_id(t) not in data["audioBank"]]
    print(f"Built {len(data['lines'])} lines; {sum(len(r['words']) for r in data['lines'])} word positions; {len(data['audioBank'])} clips; missing {len(missing)}.", flush=True)
    return missing


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--audio-cache", type=Path, required=True)
    parser.add_argument("--synthesize", action="store_true")
    parser.add_argument("--audio-only", action="store_true")
    args = parser.parse_args()
    data = json.loads(args.input.read_text(encoding="utf-8-sig"))
    texts = prepare(data)
    args.audio_cache.mkdir(parents=True, exist_ok=True)
    print(f"Reviewed input: {len(data['lines'])} lines, {len(texts)} distinct spoken texts.", flush=True)
    if args.synthesize:
        failed = asyncio.run(synthesize(texts, args.audio_cache))
        if failed:
            print("Missing audio: " + json.dumps(failed, ensure_ascii=False), flush=True)
    if not args.audio_only:
        missing = build(data, args.audio_cache, args.output)
        if missing:
            print("Some clips unavailable; generated UI must report this.", flush=True)


if __name__ == "__main__":
    main()
