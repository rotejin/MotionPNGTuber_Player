# 変更履歴 / Changelog

このプロジェクトの主な変更を記録します。
All notable changes to this project are recorded here.

## Unreleased

### 修正 / Fixed

- 「マイクを開始」を、マイクの許可を待つ間などにもう一度押すと、マイクを 2 本取り、1 本目が「マイク停止」でも止まらず録音が続いていた。今は、始めている途中の 2 回目は何もしない（押した時点でボタンも無効にする）。始めている途中で `stop()` を呼んだ時も、マイクを残さない。
- 話している途中で「マイク停止」を押すと、口が開いたままになっていた。今は口を閉じる。
- マイクの開始・停止の検査（`tests/audio_capture_checks.mjs`、node だけで動きます）を足し、GitHub Actions でも走らせる。

Pressing "マイクを開始" again while the browser was still asking for microphone access opened a second microphone stream, and the first one kept recording even after "マイク停止". A second start while starting is now ignored (the button is also disabled at once), and calling `stop()` while starting no longer leaves a stream behind. Stopping the microphone while talking now closes the mouth. Added microphone start/stop checks (`tests/audio_capture_checks.mjs`, node only) and run them in CI.

- リポジトリの検査（`tools/check_repo.py`）が、`style.css` の中、`index.html` の中のスクリプトとスタイル、単引用符・大文字・クォートなしで書いたタグ、`<embed>`・`<object>`・`<base>`・`poster`・`srcset`、後から足した `.js`、JavaScript の中の `//…` や `wss://` の URL を見ていなかった（SECURITY.md の「外へ通信しません（`tools/check_repo.py` が調べます）」に足りなかった）。今は `index.html` を HTML として読み、リポジトリの一番上の `.js`・`.css` を全部調べる。`mouth_track.json` は、`{ }` で囲んでいなくても落ちずに知らせ、項目の型（`fps`・`width`・`height`・各フレームの `quad`・`calibration` など）も見る。`assets/` に置けるファイルを決め（シンボリックリンク・大文字の拡張子・決まっていない名前の画像は不可）、文書のリンクは、Windows でも大文字小文字まで見る。

`tools/check_repo.py` did not look inside `style.css` or the script and styles inside `index.html`, missed tags written with single quotes, capitals or no quotes, `<embed>`, `<object>`, `<base>`, `poster` and `srcset`, did not scan newly added `.js` files, and missed `//…` and `wss://` URLs in JavaScript. It now parses `index.html` as HTML and scans every top-level `.js` and `.css` file. `mouth_track.json` with a non-object root is reported instead of crashing the check, and the field types are checked. Only the expected sample files are allowed under `assets/` (no symlinks, upper-case extensions or unknown image names), and document links are matched case-sensitively, also on Windows.

### 追加 / Added

- `index.html` に Content-Security-Policy を入れ、外のサイトからの読み込みと通信を、ブラウザに止めさせる（ページの中のスクリプトとスタイルは、書き換えて使えるように許している）。
- `tools/check_repo.py` が違反を見つけられるかの検査（`tests/test_check_repo.py`）と、`index.html` の中のスクリプトの書き方の検査（`tests/page_script_checks.mjs`）を足し、GitHub Actions でも走らせる。

`index.html` now has a Content-Security-Policy that makes the browser block loads from and connections to other sites (inline scripts and styles stay allowed so the page can still be edited). Added tests for `tools/check_repo.py` (`tests/test_check_repo.py`) and a syntax check for the script inside `index.html` (`tests/page_script_checks.mjs`), both run in CI.

## [1.0.0] - 2026-11-28

最初のリリースです。 / First release.

- README の起動の手順を、この PC の中（127.0.0.1）からだけつながる形に直した（`python -m http.server 8000 --bind 127.0.0.1`）。付けないと、同じネットワークのほかの PC からも、フォルダの中身が見えます。
- `start()` を、再生中にもう一度呼んでも、描画ループと状態表示のタイマーが二重に動かないようにした。`stop()` のあとすぐ `start()` したときに、古い描画ループが残ることもなくした（ほかのアプリに組み込んで、API を直接呼ぶ場合の直し。画面のボタンでは、もともと起きません）。
- README の「口の位置がズレる」の説明を直した。`mouth_track.json` の `calibration` を書き換えるだけでは位置は変わらないこと、`calibrationApplied` を `true` にすると上乗せされることを書いた。
- `lipsync.js` のコメントの、`debug` の既定値を直した（実際は true）。
- 同梱のサンプル（`assets/`）も MIT License で、自由に使えることを、README に書いた。
- リポジトリの検査（`tools/check_repo.py`）と、GitHub Actions での自動検査を足した。ページが外のサイトから何も読み込まないこと、サンプルがそろっていることを調べます。
- セキュリティポリシー、サポート、開発への参加の案内、Issue と Pull Request のテンプレートを足した。

The README now starts the local server bound to 127.0.0.1. `start()` no longer creates duplicate render loops when called twice or right after `stop()`. Corrected the calibration note in the README and the documented default of `debug`, and stated that the bundled samples are under the MIT License too. Added repository checks (`tools/check_repo.py`), CI, and the security, support and contributing guides with issue and pull request templates.

## 2026-01-15

- `LipsyncEngine` を、画面（DOM）と音声の処理から切り離し、ほかのアプリへ組み込みやすくした。
- マイクの入力を、`AudioCapture` クラスに分けた。
- アセットを、URL で指定して読み込めるようにした。
- マイク以外の音声（TTS など）を入力できるようにした。

Refactored `LipsyncEngine` for embedding, split microphone input into `AudioCapture`, and added loading assets by URL and external audio input.

## 2026-01-14

- 最初の公開版。 / First public release.

[1.0.0]: https://github.com/rotejin/MotionPNGTuber_Player/releases/tag/v1.0.0
