"""リポジトリの検査。標準ライブラリだけで動きます。

    python tools/check_repo.py

調べること:
- index.html が読み込むスクリプトとスタイルシートが、リポジトリの中にある（大文字小文字も同じ）
- ページ（index.html のタグ・インラインのスクリプトとスタイル）・スクリプト（*.js・*.mjs）・スタイルシート（*.css）が、
  外のサイト（CDN など）から何も読み込まない（スクリプトとスタイルシートは、ページから読まない物も、フォルダの中まで調べる）
- index.html に、外への読み込み・通信をブラウザに止めさせる設定（CSP）がある
- スクリプトに、文字列をプログラムとして実行する書き方（eval など）がない
- assets/ のサンプルに、必要なファイルがそろっていて、ほかのファイルやリンクがない
- mouth_track.json が JSON として読めて（ブラウザの JSON.parse が読めない NaN・Infinity もない）、項目の型が正しい
- 文書の中の、リポジトリ内へのリンクの先がある（大文字小文字も同じ）
"""
import html.parser
import json
import math
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

PAGE = "index.html"
SCRIPTS = ("lipsync.js", "audio-capture.js", "audio-worklet.js")  # 無いといけないスクリプト
REQUIRED_MOUTH = ("closed.png", "open.png")
OPTIONAL_MOUTH = ("half.png", "e.png", "u.png")
TRACK_KEYS = ("fps", "width", "height", "frames")
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
DOCUMENTS = ("README.md", "CHANGELOG.md", ".github/SECURITY.md", ".github/SUPPORT.md", ".github/CONTRIBUTING.md")
SCRIPT_EXTENSIONS = (".js", ".mjs")
STYLE_EXTENSIONS = (".css",)
# スクリプト・スタイルシートを探す時に見ないフォルダ（ページでは使わない物）。どこにあっても見ない物と、一番上なら見ない物
NOT_SERVED_ANYWHERE = {".git", ".venv", "venv", "node_modules", "__pycache__"}
NOT_SERVED_AT_TOP = {".github", "tests", "tools"}

# 外のサイトを指す書き方（http・https・ws・wss・ftp。コメントの中も含めて、厳しめに見る）
EXTERNAL_SCHEME = re.compile(r"\b(?:https?|wss?|ftp):", re.IGNORECASE)
# 文字列の中の、プロトコルを省いた //host（JavaScript のコメントの // とは区別する）
PROTOCOL_RELATIVE_STRING = re.compile(r"""["'`]\s*//[^/\s"'`]""")
# 文字列をプログラムとして実行する書き方
EVAL_LIKE = re.compile(
    r"\beval\s*\(|\bnew\s+Function\s*\(|\bimportScripts\s*\(|\bimport\s*\(|\bset(?:Timeout|Interval)\s*\(\s*[\"'`]"
)
# CSS の url(...) と @import の先
CSS_REFERENCE = re.compile(r"""url\(\s*["']?([^"')\s]*)|@import\s+["']([^"']*)""", re.IGNORECASE)
# URL を書く属性
URL_ATTRIBUTES = {
    "src", "href", "srcset", "imagesrcset", "poster", "data", "action", "formaction", "background", "cite",
    "longdesc", "manifest", "ping", "icon", "codebase", "archive", "xlink:href",
}
# CSP に書いてよい許可の先（この PC の中のファイルと、選んだフォルダのファイル（blob:）だけ）
CSP_ALLOWED_SOURCES = {"'self'", "'none'", "'unsafe-inline'", "blob:", "data:"}
CSP_REQUIRED = {
    "default-src": "'self'",
    "connect-src": "'self'",
    "object-src": "'none'",
    "base-uri": "'self'",
}


def is_external(url):
    """リポジトリの外（ほかのサイト）を指す URL か。"""
    value = url.strip()
    if value.startswith("//") or value.startswith("\\\\"):
        return True
    match = re.match(r"([a-zA-Z][a-zA-Z0-9+.-]*):", value)
    return bool(match) and match.group(1).lower() not in ("data", "blob")


def reject_constant(name):
    """json の parse_constant に渡す。NaN・Infinity・-Infinity を、JSON として読めない物にする。

    Python の json は、これらを既定で書き、読みもするが、JSON の値ではない。プレイヤー（lipsync.js の JSON.parse）は、
    1 つでもあると、ファイル全体を読めない。
    """
    raise ValueError(name + " は JSON の値ではなく、ブラウザで読めません")


def is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def is_quad(quad):
    return (
        isinstance(quad, list)
        and len(quad) == 4
        and all(isinstance(point, list) and len(point) == 2 and all(is_number(v) for v in point) for point in quad)
    )


class PageParser(html.parser.HTMLParser):
    """index.html のタグと、インラインのスクリプト・スタイルを集める（大文字・引用符の違いも読める）。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tags = []  # (タグ, {属性: 値})
        self.inline_scripts = []
        self.inline_styles = []
        self._collecting = None
        self._buffer = []

    def handle_starttag(self, tag, attrs):
        attributes = {name: (value or "") for name, value in attrs}
        self.tags.append((tag, attributes))
        if tag == "style" or (tag == "script" and "src" not in attributes):
            self._collecting = tag
            self._buffer = []

    def handle_startendtag(self, tag, attrs):
        self.tags.append((tag, {name: (value or "") for name, value in attrs}))

    def handle_endtag(self, tag):
        if tag == self._collecting:
            text = "".join(self._buffer)
            (self.inline_scripts if tag == "script" else self.inline_styles).append(text)
            self._collecting = None

    def handle_data(self, data):
        if self._collecting:
            self._buffer.append(data)


class Checker:
    def __init__(self, root):
        self.root = os.path.abspath(root)
        self.problems = []
        self.scripts = []
        self.styles = []
        self.samples = []

    def problem(self, message):
        self.problems.append(message)

    def path(self, relative):
        return os.path.join(self.root, *relative.split("/"))

    def read(self, relative):
        with open(self.path(relative), encoding="utf-8") as f:
            return f.read()

    def exists_exact(self, relative):
        """リポジトリの中にあるか（大文字小文字も同じか。Windows でも区別する）。外を指す時は False。"""
        full = os.path.normpath(os.path.join(self.root, relative))
        try:
            rest = os.path.relpath(full, self.root)
        except ValueError:  # Windows で、別のドライブを指している
            return False
        if rest == ".":
            return True
        current = self.root
        # 名前を 1 つずつ、フォルダの中の一覧と比べる。リポジトリの外（..）は、一覧に無いので見つからない
        for part in rest.split(os.sep):
            try:
                names = os.listdir(current)
            except OSError:
                return False
            if part not in names:
                return False
            current = os.path.join(current, part)
        return True

    # ---- ページ・スクリプト・スタイルシート ----

    def check_js(self, where, text):
        if EXTERNAL_SCHEME.search(text):
            self.problem(where + ": 外のサイトの URL が書いてあります")
        if PROTOCOL_RELATIVE_STRING.search(text):
            self.problem(where + ": 外のサイトを指す //… の URL が書いてあります")
        if EVAL_LIKE.search(text):
            self.problem(where + ": 文字列をプログラムとして実行する書き方があります")

    def check_css(self, where, text):
        if EXTERNAL_SCHEME.search(text):
            self.problem(where + ": 外のサイトの URL が書いてあります")
        for match in CSS_REFERENCE.finditer(text):
            target = match.group(1) or match.group(2) or ""
            if target and is_external(target):
                self.problem(where + ": 外のサイトから読み込んでいます: " + target)

    def check_csp(self, content):
        directives = {}
        for part in content.split(";"):
            words = part.split()
            if not words:
                continue
            name = words[0].lower()
            # 同じ指定が 2 回ある時も、全部の許可の先を見る（ブラウザは最初の物を使うので、後の物だけを見ると見逃す）
            for source in words[1:]:
                if source.lower() not in CSP_ALLOWED_SOURCES:
                    self.problem(PAGE + ": CSP の " + name + " に、許可しない先があります: " + source)
            if name in directives:
                self.problem(PAGE + ": CSP に " + name + " が 2 回あります（ブラウザは最初の物だけを使います）")
                continue
            directives[name] = words[1:]
        for name, source in CSP_REQUIRED.items():
            if directives.get(name) != [source]:
                self.problem(PAGE + ": CSP に「" + name + " " + source + "」がありません")

    def check_page(self):
        if not os.path.isfile(self.path(PAGE)):
            self.problem(PAGE + " がありません")
            return
        parser = PageParser()
        parser.feed(self.read(PAGE))
        parser.close()

        csp = [a.get("content", "") for tag, a in parser.tags if tag == "meta" and a.get("http-equiv", "").lower() == "content-security-policy"]
        if len(csp) != 1:
            self.problem(PAGE + ": 外への読み込み・通信を止める CSP（<meta http-equiv=\"Content-Security-Policy\">）が 1 つありません")
        else:
            self.check_csp(csp[0])

        for tag, attributes in parser.tags:
            for name, value in attributes.items():
                # <a href> は読み込みではなく、押した時の移動なので、外のサイトでもよい（javascript: は見る）
                if tag in ("a", "area") and name == "href" and not value.strip().lower().startswith("javascript:"):
                    continue
                if name in URL_ATTRIBUTES:
                    urls = [c.strip().split()[0] for c in value.split(",") if c.strip()] if name.endswith("srcset") else [value]
                    for url in urls:
                        if is_external(url) and not url.strip().lower().startswith("javascript:"):
                            self.problem(PAGE + ": 外のサイトから読み込んでいます: <" + tag + " " + name + "=" + url + ">")
                        if url.strip().lower().startswith("javascript:"):
                            self.problem(PAGE + ": javascript: の URL があります: <" + tag + " " + name + ">")
                elif name == "style":
                    self.check_css(PAGE + " の <" + tag + " style>", value)
                elif name.startswith("on"):
                    self.check_js(PAGE + " の <" + tag + " " + name + ">", value)
            if tag == "meta" and attributes.get("http-equiv", "").lower() == "refresh":
                self.problem(PAGE + ": <meta http-equiv=\"refresh\"> は使いません")
            if tag == "script" and "src" in attributes:
                self.check_local_reference(attributes["src"], self.scripts)
            if tag == "link" and "href" in attributes and not is_external(attributes["href"]):
                rel = attributes.get("rel", "").lower().split()
                self.check_local_reference(attributes["href"], self.styles if "stylesheet" in rel else [])

        for i, text in enumerate(parser.inline_scripts, 1):
            self.check_js(PAGE + " の中のスクリプト（%d 個目）" % i, text)
        for i, text in enumerate(parser.inline_styles, 1):
            self.check_css(PAGE + " の中のスタイル（%d 個目）" % i, text)

        # .js・.mjs・.css は、ページから読んでいなくても、フォルダの中まで全部調べる（後から足した物や、
        # audio-worklet.js のように、スクリプトが URL で読む物も見逃さない。前は、リポジトリの一番上の物しか見ていなかった）
        for relative in self.served_files():
            extension = os.path.splitext(relative)[1].lower()
            if extension in SCRIPT_EXTENSIONS and relative not in self.scripts:
                self.scripts.append(relative)
            if extension in STYLE_EXTENSIONS and relative not in self.styles:
                self.styles.append(relative)
        for script in SCRIPTS:
            if script not in self.scripts:
                self.problem(script + " がありません")
        for script in self.scripts:
            self.check_js(script, self.read(script))
        for style in self.styles:
            self.check_css(style, self.read(style))

    def served_files(self):
        """ページと一緒に置くファイル（検査・ツール・設定のフォルダの物を除く）。リポジトリからの / 区切りのパスで、名前順。"""
        found = []
        for folder, dirs, files in os.walk(self.root):
            at_top = folder == self.root
            dirs[:] = sorted(d for d in dirs if d not in NOT_SERVED_ANYWHERE and not (at_top and d in NOT_SERVED_AT_TOP))
            for name in sorted(files):
                found.append(os.path.relpath(os.path.join(folder, name), self.root).replace(os.sep, "/"))
        return found

    def check_local_reference(self, reference, found):
        reference = reference.split("#", 1)[0].split("?", 1)[0]
        if is_external(reference):
            return  # 上で「外のサイト」として数えた
        if not reference or not self.exists_exact(reference):
            self.problem(PAGE + ": 読み込むファイルがありません（大文字小文字も見ます）: " + reference)
        else:
            # フォルダの中のファイルも、中身を調べる対象に入れる
            reference = os.path.normpath(reference).replace(os.sep, "/")
            if reference not in found:
                found.append(reference)

    # ---- サンプル ----

    def check_assets(self):
        assets = self.path("assets")
        if not os.path.isdir(assets):
            self.problem("assets/ に、サンプルのフォルダがありません")
            return
        for name in sorted(os.listdir(assets)):
            full = os.path.join(assets, name)
            if os.path.islink(full):
                self.problem("assets/" + name + ": シンボリックリンクは置けません")
            elif os.path.isdir(full):
                self.samples.append(name)
                self.check_sample(name)
            elif not re.match(r"^(LICENSE|README)(\.[A-Za-z0-9]+)?$", name):
                self.problem("assets/" + name + ": assets/ の直下には、サンプルのフォルダと LICENSE・README だけを置けます")
        if not self.samples:
            self.problem("assets/ に、サンプルのフォルダがありません")

    def check_sample(self, name):
        folder = self.path("assets/" + name)
        where = "assets/" + name
        videos = []
        for entry in sorted(os.listdir(folder)):
            full = os.path.join(folder, entry)
            if os.path.islink(full):
                self.problem(where + "/" + entry + ": シンボリックリンクは置けません")
            elif entry == "mouth" and os.path.isdir(full):
                pass
            elif entry == "mouth_track.json" and os.path.isfile(full):
                pass
            elif os.path.isfile(full) and "mouthless" in entry and entry.endswith(".mp4"):
                videos.append(entry)
            else:
                self.problem(where + "/" + entry + ": サンプルに置けるのは *_mouthless_h264.mp4・mouth_track.json・mouth/ だけです")

        if not videos:
            self.problem(where + ": 口なし動画（*_mouthless_h264.mp4）がありません")
        for video in videos:
            # MP4 は、先頭から 4 バイト目に ftyp が入る
            with open(os.path.join(folder, video), "rb") as f:
                if f.read(12)[4:8] != b"ftyp":
                    self.problem(where + "/" + video + ": MP4 のファイルではありません")

        track = os.path.join(folder, "mouth_track.json")
        if not os.path.isfile(track):
            self.problem(where + ": mouth_track.json がありません")
        else:
            self.check_track(track, where + "/mouth_track.json")

        mouth = os.path.join(folder, "mouth")
        if not os.path.isdir(mouth) or os.path.islink(mouth):
            self.problem(where + ": mouth/ がありません")
            return
        names = os.listdir(mouth)
        for image in REQUIRED_MOUTH:
            if image not in names:
                self.problem(where + "/mouth: " + image + " がありません")
        for image in sorted(names):
            full = os.path.join(mouth, image)
            if os.path.islink(full):
                self.problem(where + "/mouth/" + image + ": シンボリックリンクは置けません")
            elif image not in REQUIRED_MOUTH + OPTIONAL_MOUTH or not os.path.isfile(full):
                self.problem(where + "/mouth/" + image + ": 口の画像は closed・open・half・e・u の .png（小文字）だけです")
            else:
                with open(full, "rb") as f:
                    if f.read(8) != PNG_SIGNATURE:
                        self.problem(where + "/mouth/" + image + ": PNG のファイルではありません")

    def check_track(self, path, where):
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f, parse_constant=reject_constant)
        except (ValueError, UnicodeDecodeError) as e:
            self.problem(where + ": JSON として読めません（" + str(e) + "）")
            return
        if not isinstance(data, dict):
            self.problem(where + ": { } で囲んだデータではありません")
            return
        for key in TRACK_KEYS:
            if key not in data:
                self.problem(where + ": 「" + key + "」がありません")
        if "fps" in data and not (is_number(data["fps"]) and data["fps"] > 0):
            self.problem(where + ": fps は正の数にします")
        for key in ("width", "height"):
            value = data.get(key)
            if key in data and not (isinstance(value, int) and not isinstance(value, bool) and value > 0):
                self.problem(where + ": " + key + " は正の整数にします")
        if "frames" in data:
            frames = data["frames"]
            if not isinstance(frames, list) or not frames:
                self.problem(where + ": frames は、空でない配列にします")
            else:
                bad = [
                    i
                    for i, frame in enumerate(frames)
                    if not isinstance(frame, dict)
                    or not isinstance(frame.get("valid"), bool)
                    or (frame["valid"] and not is_quad(frame.get("quad")))
                ]
                if bad:
                    shown = ", ".join(str(i) for i in bad[:5]) + (" …" if len(bad) > 5 else "")
                    self.problem(where + ": 形の正しくないフレームが %d 個あります（%s 番目）" % (len(bad), shown))
        if "calibration" in data:
            calibration = data["calibration"]
            if not (
                isinstance(calibration, dict)
                and isinstance(calibration.get("offset"), list)
                and len(calibration["offset"]) == 2
                and all(is_number(v) for v in calibration["offset"])
                and is_number(calibration.get("scale"))
                and is_number(calibration.get("rotation"))
            ):
                self.problem(where + ": calibration は { offset: [x, y], scale, rotation } の数にします")
        if "calibrationApplied" in data and not isinstance(data["calibrationApplied"], bool):
            self.problem(where + ": calibrationApplied は true か false にします")
        if "refSpriteSize" in data:
            size = data["refSpriteSize"]
            if not (isinstance(size, list) and len(size) == 2 and all(is_number(v) and v > 0 for v in size)):
                self.problem(where + ": refSpriteSize は [幅, 高さ] の正の数にします")

    # ---- 文書のリンク ----

    def check_links(self):
        for document in DOCUMENTS:
            if not os.path.isfile(self.path(document)):
                self.problem(document + " がありません")
                continue
            base = os.path.dirname(document)
            for target in re.findall(r"\]\(([^)\s]+)\)", self.read(document)):
                if re.match(r"^(https?:|mailto:|#)", target):
                    continue
                target = target.split("#", 1)[0]
                if not target:
                    continue
                # GitHub では、/ で始まるリンクは、リポジトリの一番上から数える
                relative = target.lstrip("/") if target.startswith("/") else os.path.normpath(os.path.join(base, target))
                if not self.exists_exact(relative):
                    self.problem(document + ": リンクの先がありません（大文字小文字も見ます・リポジトリの外は指せません）: " + target)

    def run(self):
        self.check_page()
        self.check_assets()
        self.check_links()
        return self.problems


def main():
    checker = Checker(ROOT)
    problems = checker.run()
    if problems:
        print("NG: %d 件" % len(problems))
        for message in problems:
            print("  - " + message)
        return 1
    print(
        "OK: ページ・スクリプト %d 本・スタイルシート %d 本・サンプル %d 体・文書 %d 本を調べました"
        % (len(checker.scripts), len(checker.styles), len(checker.samples), len(DOCUMENTS))
    )
    return 0


if __name__ == "__main__":
    # Windows のコンソールでも、日本語がそのまま出るようにする
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
