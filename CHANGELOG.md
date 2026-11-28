# 変更履歴 / Changelog

このプロジェクトの主な変更を記録します。
All notable changes to this project are recorded here.

## Unreleased

### 修正 / Fixed

- 「マイクを開始」を、マイクの許可を待つ間などにもう一度押すと、マイクを 2 本取り、1 本目が「マイク停止」でも止まらず録音が続いていた。今は、始めている途中の 2 回目は何もしない（押した時点でボタンも無効にする）。始めている途中で `stop()` を呼んだ時も、マイクを残さない。
- 話している途中で「マイク停止」を押すと、口が開いたままになっていた。今は口を閉じる。
- マイクの開始・停止の検査（`tests/audio_capture_checks.mjs`、node だけで動きます）を足し、GitHub Actions でも走らせる。

Pressing "マイクを開始" again while the browser was still asking for microphone access opened a second microphone stream, and the first one kept recording even after "マイク停止". A second start while starting is now ignored (the button is also disabled at once), and calling `stop()` while starting no longer leaves a stream behind. Stopping the microphone while talking now closes the mouth. Added microphone start/stop checks (`tests/audio_capture_checks.mjs`, node only) and run them in CI.

### 変更 / Changed

- 同梱のサンプル（`assets/assets14`・`assets/assets23`）のライセンスを、MIT No Attribution（MIT-0）にした（`assets/LICENSE`）。README の「MIT License で、クレジットの表記なしで使える」は、MIT License の「著作権表示と許諾表示を残す」条件と食い違っていた。MIT-0 は、その条件だけを外した MIT License で、書いてきた「クレジットの表記なしで、自由に使える」と合う。プログラムは、今までどおり MIT License。

The bundled samples are now under the MIT No Attribution License (MIT-0, `assets/LICENSE`). The README said they were MIT-licensed yet usable without credit, which contradicted the MIT notice requirement; MIT-0 is MIT without that requirement. The code stays under the MIT License.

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
