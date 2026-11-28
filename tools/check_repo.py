"""リポジトリの検査。標準ライブラリだけで動きます。

    python tools/check_repo.py

調べること:
- index.html が読み込むスクリプトとスタイルシートが、リポジトリの中にある
- ページとスクリプトが、外のサイト（CDN など）から何も読み込まない
- スクリプトに、文字列をプログラムとして実行する書き方（eval など）がない
- assets/ のサンプルに、必要なファイルがそろっている
- mouth_track.json が JSON として読めて、必要な項目がある
- 文書の中の、リポジトリ内へのリンクの先がある
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, "assets")

REQUIRED_MOUTH = ("closed.png", "open.png")
TRACK_KEYS = ("fps", "width", "height", "frames")
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
SCRIPTS = ("lipsync.js", "audio-capture.js", "audio-worklet.js")
DOCUMENTS = ("README.md", "CHANGELOG.md", ".github/SECURITY.md", ".github/SUPPORT.md", ".github/CONTRIBUTING.md")

problems = []


def problem(message):
    problems.append(message)


def read(relative):
    with open(os.path.join(ROOT, relative), encoding="utf-8") as f:
        return f.read()


def head(path, size):
    with open(path, "rb") as f:
        return f.read(size)


def check_page():
    html = read("index.html")
    references = re.findall(r'<script[^>]*\ssrc="([^"]+)"', html) + re.findall(r'<link[^>]*\shref="([^"]+)"', html)
    for reference in references:
        if re.match(r"^(https?:)?//", reference):
            problem("index.html: 外のサイトから読み込んでいます: " + reference)
        elif not os.path.isfile(os.path.join(ROOT, reference)):
            problem("index.html: 読み込むファイルがありません: " + reference)
    for tag in re.findall(r"<(?:img|video|audio|iframe|source)[^>]*>", html):
        if re.search(r'\ssrc="(https?:)?//', tag):
            problem("index.html: 外のサイトから読み込んでいます: " + tag)

    for script in SCRIPTS:
        if not os.path.isfile(os.path.join(ROOT, script)):
            problem(script + " がありません")
            continue
        text = read(script)
        if re.search(r"https?://", text):
            problem(script + ": 外のサイトの URL が書いてあります")
        if re.search(r"\beval\s*\(|\bnew\s+Function\s*\(|\bimportScripts\s*\(", text):
            problem(script + ": 文字列をプログラムとして実行する書き方があります")
    if re.search(r"\beval\s*\(|\bnew\s+Function\s*\(", html):
        problem("index.html: 文字列をプログラムとして実行する書き方があります")


def check_sample(name):
    folder = os.path.join(ASSETS, name)
    where = "assets/" + name

    videos = [f for f in os.listdir(folder) if "mouthless" in f and f.endswith(".mp4")]
    if not videos:
        problem(where + ": 口なし動画（*_mouthless_h264.mp4）がありません")
    for video in videos:
        # MP4 は、先頭から 4 バイト目に ftyp が入る
        if head(os.path.join(folder, video), 12)[4:8] != b"ftyp":
            problem(where + "/" + video + ": MP4 のファイルではありません")

    track = os.path.join(folder, "mouth_track.json")
    if not os.path.isfile(track):
        problem(where + ": mouth_track.json がありません")
    else:
        try:
            with open(track, encoding="utf-8") as f:
                data = json.load(f)
        except (ValueError, UnicodeDecodeError) as e:
            problem(where + "/mouth_track.json: JSON として読めません（" + str(e) + "）")
        else:
            for key in TRACK_KEYS:
                if key not in data:
                    problem(where + "/mouth_track.json: 「" + key + "」がありません")
            if not data.get("frames"):
                problem(where + "/mouth_track.json: frames が空です")

    for image in REQUIRED_MOUTH:
        if not os.path.isfile(os.path.join(folder, "mouth", image)):
            problem(where + "/mouth: " + image + " がありません")
    mouth = os.path.join(folder, "mouth")
    if os.path.isdir(mouth):
        for image in os.listdir(mouth):
            if image.endswith(".png") and head(os.path.join(mouth, image), 8) != PNG_SIGNATURE:
                problem(where + "/mouth/" + image + ": PNG のファイルではありません")


def check_links():
    for document in DOCUMENTS:
        path = os.path.join(ROOT, document)
        if not os.path.isfile(path):
            problem(document + " がありません")
            continue
        base = os.path.dirname(path)
        for target in re.findall(r"\]\(([^)\s]+)\)", read(document)):
            if re.match(r"^(https?:|mailto:|#)", target):
                continue
            target = target.split("#", 1)[0]
            if target and not os.path.exists(os.path.normpath(os.path.join(base, target))):
                problem(document + ": リンクの先がありません: " + target)


def main():
    check_page()
    samples = sorted(d for d in os.listdir(ASSETS) if os.path.isdir(os.path.join(ASSETS, d))) if os.path.isdir(ASSETS) else []
    if not samples:
        problem("assets/ に、サンプルのフォルダがありません")
    for name in samples:
        check_sample(name)
    check_links()

    if problems:
        print("NG: %d 件" % len(problems))
        for message in problems:
            print("  - " + message)
        return 1
    print("OK: ページ・スクリプト %d 本・サンプル %d 体・文書 %d 本を調べました" % (len(SCRIPTS), len(samples), len(DOCUMENTS)))
    return 0


if __name__ == "__main__":
    # Windows のコンソールでも、日本語がそのまま出るようにする
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
