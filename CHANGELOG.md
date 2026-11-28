# 変更履歴 / Changelog

このプロジェクトの主な変更を記録します。
All notable changes to this project are recorded here.

## Unreleased

### 修正 / Fixed

- 「マイクを開始」を、マイクの許可を待つ間などにもう一度押すと、マイクを 2 本取り、1 本目が「マイク停止」でも止まらず録音が続いていた。今は、始めている途中の 2 回目は何もしない（押した時点でボタンも無効にする）。始めている途中で `stop()` を呼んだ時も、マイクを残さない。
- 話している途中で「マイク停止」を押すと、口が開いたままになっていた。今は口を閉じる。
- マイクの開始・停止の検査（`tests/audio_capture_checks.mjs`、node だけで動きます）を足し、GitHub Actions でも走らせる。

Pressing "マイクを開始" again while the browser was still asking for microphone access opened a second microphone stream, and the first one kept recording even after "マイク停止". A second start while starting is now ignored (the button is also disabled at once), and calling `stop()` while starting no longer leaves a stream behind. Stopping the microphone while talking now closes the mouth. Added microphone start/stop checks (`tests/audio_capture_checks.mjs`, node only) and run them in CI.

- HQ Audio が ON（画面の既定）の時、マイクの許可を断った・マイクが無い時にも、HQ を外してもう一度マイクを求めていて、許可の画面を閉じるとすぐにもう一度出ていた（Chrome は、許可の画面を続けて閉じると、そのサイトのマイクをしばらく自動でブロックする）。HQ の指定は「できれば」の指定なので失敗の原因にならず、取り直しは役に立っていなかった。今は取り直さない。
- マイクを始められなかった時の知らせを、理由が分かる言葉にした（許可されていない・マイクが無い・ほかのアプリが使っている・選んだマイクが無い）。選んだマイクが無い時は、今まで理由が空だった。`file://` で開いた時や、安全でない http（同じネットワークのほかの PC からなど）で開いた時は、許可を求める前に、開き方を案内する。
- ほかのページに組み込むと、`audio-worklet.js` をページの場所から探して見つからず、マイクを始められなかった。今は `audio-capture.js` と同じ場所から読む（`AudioCapture.workletUrl` で変えられる）。
- マイクが抜けても「マイク接続中」のままだった。今は止めて「マイクを開始」に戻す。

The microphone was requested a second time without the HQ settings even after the permission was refused or no microphone existed, so a dismissed permission prompt came back at once. The HQ settings are only preferences and never cause a failure, so the retry has been removed. Start errors now explain the reason in plain words (including a missing selected microphone, whose message used to be empty), and opening the page from `file://` or an insecure origin is explained before asking for permission. `audio-worklet.js` is now loaded next to `audio-capture.js` (settable through `AudioCapture.workletUrl`), so embedding pages elsewhere works. An unplugged microphone now stops the capture.

### 変更 / Changed

- ページを開いた時に、マイクの許可を求めないようにした（一覧を出すために、開いたとたんに許可の画面が出ていた）。前に許可していれば、マイクを開かずに一覧だけを出す。初めての時は「マイクを開始」で許可を求め、その後に一覧を出す（使っているマイクを選んだ状態にする）。`loadDevices({ requestPermission: true })` なら、前のように先に許可を求める。

The page no longer asks for microphone permission when it opens. If permission was given before, the devices are listed without opening the microphone; otherwise the browser asks on the first "マイクを開始", and the list (with the microphone in use selected) is filled afterwards. `loadDevices({ requestPermission: true })` keeps the old behaviour.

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
