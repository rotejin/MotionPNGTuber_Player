"""tools/check_repo.py の検査。標準ライブラリだけで動きます。

    python -B -m unittest discover -s tests -p "test_*.py"

一時フォルダにリポジトリの写し（サンプルは小さな偽物）を作り、違反を 1 つずつ入れて、
check_repo.py がそれを見つけることを確かめます。
"""
import importlib.util
import json
import os
import shutil
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
_spec = importlib.util.spec_from_file_location("check_repo", os.path.join(REPO, "tools", "check_repo.py"))
check_repo = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check_repo)

STUB_MP4 = b"\x00\x00\x00\x18ftypisom" + b"\x00" * 16  # check_repo.py は先頭だけを見る
STUB_PNG = check_repo.PNG_SIGNATURE + b"\x00" * 16
QUAD = [[10, 10], [40, 10], [40, 30], [10, 30]]
TRACK = {
    "fps": 30,
    "width": 100,
    "height": 100,
    "refSpriteSize": [128, 85],
    "calibration": {"offset": [0, 0], "scale": 1, "rotation": 0},
    "calibrationApplied": False,
    "frames": [{"quad": QUAD, "valid": True}, {"valid": False}],
}
SKIP = {".git", ".venv", "venv", "__pycache__", "assets", "tests", "tools", "node_modules"}
STYLESHEET_LINK = '<link rel="stylesheet" href="style.css">'
INLINE_SCRIPT_START = "document.addEventListener('DOMContentLoaded', () => {"


class CheckRepoTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="check_repo_test_")
        self.root = os.path.join(self.tmp, "repo")
        os.makedirs(self.root)
        for name in os.listdir(REPO):
            if name in SKIP:
                continue
            source = os.path.join(REPO, name)
            if os.path.isdir(source):
                shutil.copytree(source, os.path.join(self.root, name), ignore=shutil.ignore_patterns("__pycache__"))
            elif os.path.isfile(source):
                shutil.copyfile(source, os.path.join(self.root, name))
        # サンプルは小さな偽物にする。assets/ の直下のファイル（LICENSE など。文書からリンクしている）は写す
        os.makedirs(os.path.join(self.root, "assets"))
        assets = os.path.join(REPO, "assets")
        for name in os.listdir(assets) if os.path.isdir(assets) else []:
            if os.path.isfile(os.path.join(assets, name)):
                shutil.copyfile(os.path.join(assets, name), os.path.join(self.root, "assets", name))
        self.make_sample("sample1")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    # ---- 写しを書き換える ----

    def path(self, relative):
        return os.path.join(self.root, *relative.split("/"))

    def write(self, relative, data):
        path = self.path(relative)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        if isinstance(data, bytes):
            with open(path, "wb") as f:
                f.write(data)
        else:
            with open(path, "w", encoding="utf-8", newline="\n") as f:
                f.write(data)

    def read(self, relative):
        with open(self.path(relative), encoding="utf-8", newline="") as f:
            return f.read()

    def edit(self, relative, old, new):
        text = self.read(relative)
        self.assertIn(old, text)
        self.write(relative, text.replace(old, new, 1))

    def append(self, relative, text):
        self.write(relative, self.read(relative) + text)

    def reset(self, relative):
        shutil.copyfile(os.path.join(REPO, *relative.split("/")), self.path(relative))

    def make_sample(self, name):
        self.write("assets/%s/a_mouthless_h264.mp4" % name, STUB_MP4)
        self.write("assets/%s/mouth_track.json" % name, json.dumps(TRACK))
        for image in ("closed.png", "open.png", "half.png"):
            self.write("assets/%s/mouth/%s" % (name, image), STUB_PNG)

    def track(self, **changes):
        data = json.loads(json.dumps(TRACK))
        data.update(changes)
        self.write("assets/sample1/mouth_track.json", json.dumps(data))

    # ---- 調べる ----

    def problems(self):
        return check_repo.Checker(self.root).run()

    def assertFinds(self, fragment):
        problems = self.problems()
        self.assertTrue(
            any(fragment in message for message in problems),
            "「%s」が見つからない:\n  %s" % (fragment, "\n  ".join(problems) or "（問題なし）"),
        )

    def assertClean(self):
        self.assertEqual(self.problems(), [])

    # ---- 元のまま ----

    def test_repository_passes(self):
        self.assertEqual(check_repo.Checker(REPO).run(), [])

    def test_copy_passes(self):
        self.assertClean()

    # ---- ページ ----

    def test_tags_that_load_from_outside(self):
        for tag in (
            "<script src='https://cdn.example.com/x.js'></script>",
            '<SCRIPT SRC="https://cdn.example.com/x.js"></SCRIPT>',
            "<script src=https://cdn.example.com/x.js></script>",
            '<script src="//cdn.example.com/x.js"></script>',
            "<link rel=stylesheet href=https://cdn.example.com/x.css>",
            "<img src='https://example.com/a.png'>",
            '<video poster="https://example.com/p.png"></video>',
            '<embed src="https://example.com/e">',
            '<object data="https://example.com/o"></object>',
            '<base href="https://example.com/">',
            '<img srcset="a.png 1x, https://example.com/b.png 2x">',
        ):
            with self.subTest(tag=tag):
                self.reset("index.html")
                self.edit("index.html", STYLESHEET_LINK, STYLESHEET_LINK + "\n    " + tag)
                self.assertFinds("外のサイトから読み込んでいます")

    def test_styles_and_handlers_in_page(self):
        for tag, fragment in (
            ('<div style="background:url(https://example.com/b.png)"></div>', "<div style>"),
            ("<style>body{background:url(//example.com/b.png)}</style>", "の中のスタイル"),
            ("<button onclick=\"fetch('https://example.com/')\"></button>", "<button onclick>"),
            ('<a href="javascript:alert(1)">x</a>', "javascript:"),
            ('<meta http-equiv="refresh" content="0; url=https://example.com/">', "refresh"),
        ):
            with self.subTest(tag=tag):
                self.reset("index.html")
                self.edit("index.html", STYLESHEET_LINK, STYLESHEET_LINK + "\n    " + tag)
                self.assertFinds(fragment)

    def test_link_to_outside_is_not_a_load(self):
        self.edit("index.html", STYLESHEET_LINK, STYLESHEET_LINK + '\n    <a href="https://github.com/rotejin">GitHub</a>')
        self.assertClean()

    def test_inline_script(self):
        for code, fragment in (
            ('fetch("https://example.com/collect");', "外のサイトの URL"),
            ('fetch("//example.com/collect");', "外のサイトを指す //…"),
            ('new WebSocket("wss://example.com/ws");', "外のサイトの URL"),
            ('eval("1");', "文字列をプログラムとして実行"),
            ('import("./x.js");', "文字列をプログラムとして実行"),
            ('setTimeout("alert(1)", 0);', "文字列をプログラムとして実行"),
        ):
            with self.subTest(code=code):
                self.reset("index.html")
                self.edit("index.html", INLINE_SCRIPT_START, code + "\n    " + INLINE_SCRIPT_START)
                self.assertFinds("index.html の中のスクリプト（1 個目）: " + fragment)

    def test_missing_or_wrong_case_script(self):
        for name in ("missing.js", "Lipsync.js"):
            with self.subTest(name=name):
                self.reset("index.html")
                self.edit("index.html", STYLESHEET_LINK, STYLESHEET_LINK + '\n    <script src="%s"></script>' % name)
                self.assertFinds("読み込むファイルがありません（大文字小文字も見ます）: " + name)

    def test_csp(self):
        page = self.read("index.html")
        start = page.index('<meta http-equiv="Content-Security-Policy"')
        end = page.index(">", start) + 1
        csp = page[start:end]
        for label, replacement, fragment in (
            ("無い", "", "CSP"),
            ("外の先を許す", csp.replace("connect-src 'self'", "connect-src 'self' https://example.com"), "許可しない先があります: https://example.com"),
            ("何でも許す", csp.replace("img-src 'self' blob:", "img-src *"), "許可しない先があります: *"),
            ("eval を許す", csp.replace("script-src 'self' 'unsafe-inline'", "script-src 'self' 'unsafe-inline' 'unsafe-eval'"), "'unsafe-eval'"),
            ("default-src が無い", csp.replace("default-src 'self'; ", ""), "default-src 'self'"),
            # ブラウザは最初の connect-src を使う（後の 'self' で上書きされない）
            ("同じ指定が 2 回（前に外の先）", csp.replace("connect-src 'self'", "connect-src *; connect-src 'self'"), "許可しない先があります: *"),
            ("同じ指定が 2 回", csp.replace("img-src 'self' blob:", "img-src 'self'; img-src 'self' blob:"), "img-src が 2 回あります"),
        ):
            with self.subTest(label=label):
                self.write("index.html", page.replace(csp, replacement))
                self.assertFinds(fragment)

    # ---- スクリプト・スタイルシート ----

    def test_scripts_and_styles(self):
        for relative, text, fragment in (
            ("lipsync.js", '\nfetch("https://example.com/x");\n', "lipsync.js: 外のサイトの URL"),
            ("lipsync.js", '\nfetch("//example.com/x");\n', "lipsync.js: 外のサイトを指す //…"),
            ("audio-capture.js", '\nnew WebSocket("wss://example.com/ws");\n', "audio-capture.js: 外のサイトの URL"),
            ("audio-worklet.js", "\nimportScripts('x.js');\n", "audio-worklet.js: 文字列をプログラムとして実行"),
            ("style.css", '\n@import url("https://example.com/x.css");\n', "style.css: 外のサイト"),
            ("style.css", "\nbody { background: url(//example.com/b.png); }\n", "style.css: 外のサイトから読み込んでいます: //example.com/b.png"),
        ):
            with self.subTest(relative=relative, text=text.strip()):
                self.reset(relative)
                self.append(relative, text)
                self.assertFinds(fragment)

    def test_new_files_are_checked(self):
        self.write("extra.js", 'fetch("https://example.com/x");\n')
        self.write("extra.css", "body { background: url(https://example.com/b.png); }\n")
        self.assertFinds("extra.js: 外のサイトの URL")
        self.assertFinds("extra.css: 外のサイト")

    def test_files_in_folders_that_the_page_loads(self):
        self.write("lib/extra.js", 'fetch("https://example.com/x");\n')
        self.write("lib/extra.css", "@import url(https://example.com/x.css);\n")
        self.edit(
            "index.html",
            STYLESHEET_LINK,
            STYLESHEET_LINK + '\n    <script src="lib/extra.js"></script>\n    <link rel="stylesheet" href="./lib/extra.css">',
        )
        self.assertFinds("lib/extra.js: 外のサイトの URL")
        self.assertFinds("lib/extra.css: 外のサイト")

    def test_files_in_folders_that_the_page_does_not_load(self):
        # スクリプトが URL で読む物（audio-worklet.js をフォルダに移した時など）も、ページから読まない物として見つける
        self.write("worklets/analyzer.js", "registerProcessor('x', class {});\nfetch('https://example.com/x');\n")
        self.write("lib/deep/module.mjs", "export const url = 'wss://example.com/ws';\n")
        self.write("css/extra.css", "body { background: url(https://example.com/b.png); }\n")
        self.write("lib/Upper.JS", "eval('1');\n")
        self.assertFinds("worklets/analyzer.js: 外のサイトの URL")
        self.assertFinds("lib/deep/module.mjs: 外のサイトの URL")
        self.assertFinds("css/extra.css: 外のサイト")
        self.assertFinds("lib/Upper.JS: 文字列をプログラムとして実行")

    def test_folders_that_are_not_served(self):
        # 検査・ツール・設定のフォルダの物は、ページでは使わないので見ない（どこにあっても見ない物と、一番上なら見ない物）
        for relative in ("tests/x.js", "tools/x.js", ".github/x.js", ".venv/x.js", "node_modules/p/x.js", "lib/node_modules/p/x.css"):
            self.write(relative, "fetch('https://example.com/x');\n")
        self.assertClean()
        # 一番上でなければ、tests という名前のフォルダでも見る
        self.write("lib/tests/x.js", "fetch('https://example.com/x');\n")
        self.assertFinds("lib/tests/x.js: 外のサイトの URL")

    def test_comments_with_slashes_are_fine(self):
        self.append("lipsync.js", "\n// コメント // example.com の話\nconst half = 1 / 2; // 割り算\n")
        self.assertClean()

    def test_required_script_missing(self):
        os.remove(self.path("audio-worklet.js"))
        self.assertFinds("audio-worklet.js がありません")

    # ---- mouth_track.json ----

    def test_track_root_is_not_an_object(self):
        for text in ("[]", "null", "1", '"x"'):
            with self.subTest(text=text):
                self.write("assets/sample1/mouth_track.json", text)
                self.assertFinds("{ } で囲んだデータではありません")

    def test_track_not_json(self):
        self.write("assets/sample1/mouth_track.json", "{")
        self.assertFinds("JSON として読めません")

    def test_track_with_values_browsers_cannot_read(self):
        # Python の json は NaN・Infinity を書き・読むが、プレイヤーの JSON.parse は、ファイル全体を読めない。
        # 型を調べない所（知らない項目・口を出さないフレーム）にあっても見つける
        nan_quad = [[float("nan"), 10]] + QUAD[1:]
        for label, changes, fragment in (
            ("知らない項目に NaN", {"note": float("nan")}, "NaN は JSON の値ではなく"),
            ("口を出さないフレームに NaN", {"frames": [{"quad": QUAD, "valid": True}, {"quad": nan_quad, "valid": False}]}, "NaN は JSON の値ではなく"),
            ("知らない項目に Infinity", {"note": float("inf")}, "Infinity は JSON の値ではなく"),
            ("fps に -Infinity", {"fps": float("-inf")}, "-Infinity は JSON の値ではなく"),
        ):
            with self.subTest(label=label):
                self.track(**changes)  # json.dumps は、既定で NaN・Infinity をそのまま書く
                self.assertFinds(fragment)

    def test_track_types(self):
        for changes, fragment in (
            ({"fps": "abc"}, "fps は正の数"),
            ({"fps": -30}, "fps は正の数"),
            ({"width": 0}, "width は正の整数"),
            ({"height": "100"}, "height は正の整数"),
            ({"frames": []}, "frames は、空でない配列"),
            ({"frames": "x"}, "frames は、空でない配列"),
            ({"frames": [{"quad": QUAD}]}, "形の正しくないフレームが 1 個"),
            ({"frames": [{"valid": True}]}, "形の正しくないフレームが 1 個"),
            ({"frames": [{"valid": True, "quad": QUAD[:3]}]}, "形の正しくないフレームが 1 個"),
            ({"frames": [{"valid": True, "quad": [["a", 1]] + QUAD[1:]}]}, "形の正しくないフレームが 1 個"),
            ({"calibration": {}}, "calibration は"),
            ({"calibration": {"offset": [0], "scale": 1, "rotation": 0}}, "calibration は"),
            ({"calibrationApplied": "yes"}, "calibrationApplied は"),
            ({"refSpriteSize": [0, 85]}, "refSpriteSize は"),
        ):
            with self.subTest(changes=changes):
                self.track(**changes)
                self.assertFinds(fragment)

    def test_track_missing_key(self):
        data = json.loads(json.dumps(TRACK))
        del data["width"]
        self.write("assets/sample1/mouth_track.json", json.dumps(data))
        self.assertFinds("「width」がありません")

    # ---- assets/ ----

    def test_mouth_images(self):
        for label, action, fragment in (
            ("大文字の拡張子", lambda: self.write("assets/sample1/mouth/e.PNG", b"not a png"), "e.PNG: 口の画像は"),
            ("ほかのファイル", lambda: self.write("assets/sample1/mouth/evil.js", "x"), "evil.js: 口の画像は"),
            ("決まっていない名前の .png", lambda: self.write("assets/sample1/mouth/smile.png", STUB_PNG), "smile.png: 口の画像は"),
            ("PNG でない中身", lambda: self.write("assets/sample1/mouth/open.png", b"not a png"), "open.png: PNG のファイルではありません"),
            ("closed.png が無い", lambda: os.remove(self.path("assets/sample1/mouth/closed.png")), "closed.png がありません"),
        ):
            with self.subTest(label=label):
                shutil.rmtree(self.path("assets/sample1"))
                self.make_sample("sample1")
                action()
                self.assertFinds(fragment)

    def test_sample_files(self):
        self.write("assets/sample1/notes.txt", "x")
        self.assertFinds("notes.txt: サンプルに置けるのは")

    def test_video_is_not_mp4(self):
        self.write("assets/sample1/a_mouthless_h264.mp4", b"not a video at all")
        self.assertFinds("MP4 のファイルではありません")

    def test_files_directly_under_assets(self):
        self.write("assets/LICENSE", "MIT No Attribution\n")
        self.write("assets/README.md", "# samples\n")
        self.assertClean()
        self.write("assets/readme.html", "<script src='https://example.com/x.js'></script>")
        self.assertFinds("assets/readme.html: assets/ の直下には")

    def test_symlink_in_assets(self):
        target = self.path("assets/sample1/mouth/closed.png")
        link = self.path("assets/sample1/mouth/u.png")
        try:
            os.symlink(target, link)
        except (OSError, NotImplementedError):
            self.skipTest("この環境では、シンボリックリンクを作れない")
        self.assertFinds("u.png: シンボリックリンクは置けません")

    # ---- 文書のリンク ----

    def test_document_links(self):
        outside = os.path.join(self.tmp, "outside.md")
        with open(outside, "w", encoding="utf-8") as f:
            f.write("x")
        for link, fragment in (
            ("[x](changelog.md)", "リンクの先がありません"),
            ("[x](../outside.md)", "リンクの先がありません"),
            ("[x](missing.md)", "リンクの先がありません"),
            ("[x](/missing.md)", "リンクの先がありません"),
            ("[x](" + outside.replace("\\", "/") + ")", "リンクの先がありません"),
        ):
            with self.subTest(link=link):
                self.reset("README.md")
                self.append("README.md", "\n" + link + "\n")
                self.assertFinds(fragment)

    def test_document_link_with_anchor_or_from_top(self):
        self.append("README.md", "\n[x](CHANGELOG.md#unreleased)\n")
        self.append(".github/SUPPORT.md", "\n[x](/README.md)\n")
        self.assertClean()


if __name__ == "__main__":
    unittest.main()
