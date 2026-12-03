# 変更履歴 / Changelog

このプロジェクトの主な変更を記録します。
All notable changes to this project are recorded here.

## Unreleased

### 修正 / Fixed

- `tools/check_repo.py` が、`mouth_track.json` の `NaN`・`Infinity`・`-Infinity` を通していた。Python の `json` は、これらを既定で書き、読みもするが、JSON の値ではない。プレイヤー（`JSON.parse`）は、1 つでもあるとファイル全体を読めず、キャラクターを読み込めない。今は、どこにあっても「JSON として読めません」と知らせる（型を調べない、知らない項目や口を出さないフレームの中でも）。

`tools/check_repo.py` accepted `NaN`, `Infinity` and `-Infinity` in `mouth_track.json`. Python's `json` writes and reads them by default, but they are not JSON values, and the player (`JSON.parse`) cannot read a file that contains any of them, so the character fails to load. They are now reported as not readable as JSON wherever they appear, including unknown keys and frames without a mouth.

- 「マイクを開始」を、マイクの許可を待つ間などにもう一度押すと、マイクを 2 本取り、1 本目が「マイク停止」でも止まらず録音が続いていた。今は、始めている途中の 2 回目は何もしない（押した時点でボタンも無効にする）。始めている途中で `stop()` を呼んだ時も、マイクを残さない。
- 話している途中で「マイク停止」を押すと、口が開いたままになっていた。今は口を閉じる。
- マイクの開始・停止の検査（`tests/audio_capture_checks.mjs`、node だけで動きます）を足し、GitHub Actions でも走らせる。

Pressing "マイクを開始" again while the browser was still asking for microphone access opened a second microphone stream, and the first one kept recording even after "マイク停止". A second start while starting is now ignored (the button is also disabled at once), and calling `stop()` while starting no longer leaves a stream behind. Stopping the microphone while talking now closes the mouth. Added microphone start/stop checks (`tests/audio_capture_checks.mjs`, node only) and run them in CI.

- `mouth_track.json` のフレームの口の位置（`quad`）が欠けている・点が 4 つより少ない、または `calibrationApplied: true` で `calibration` が欠けていると、描画が止まり、口が消えたまま（点が 3 つの時は半分だけ残ったまま）になっていた。今は、そのフレームだけ口を出さずに続け、読み込みの時に、口の位置が読めないフレームの数を知らせる。形が正しくない `mouth_track.json`（`{ }` で囲んでいない・`frames` が無い・`fps` が負や数でない）は、読み込みのエラーとして知らせる。
- フォルダを選び直して読み込みに失敗すると、前のデータが残り、「開始」を押すと、再生できないまま止まっていた。今は、失敗した時に前のデータも外す。口の画像が読めなかった時に ObjectURL が残ること、動画を待つためのリスナーが残ることもなくした。動画のエラーの知らせには理由（`video.error`）を、口の画像のエラーの知らせにはファイル名を書く。
- 動画を再生できなかった時（`play()` の失敗）に、「開始」が押せないまま、知らせも出なかった。今は `onError` で知らせて、「開始」を押せる状態に戻す。
- 別のページへ移ってから「戻る」で戻ると（ブラウザがページをそのまま戻した時）、動画が外れていて、「開始」を押しても動かなかった。今は、別のページへ移る時に再生を止めるだけにした（`beforeunload` で片付けない）。
- 読み込みの途中で次のフォルダを選ぶと、前の読み込みが後から割り込むことがあった。今は、後から選んだ物だけを使う。
- `setSensitivity()` やオプションの `sensitivity` に 0〜100 の外の値や数でない値を渡すと、無音でも口が開いていた。今は 0〜100 にそろえ、数でない値は無視する。`processAudioData()` に `high`・`low` を省いたデータや NaN を渡しても、口の動きが壊れないようにした。

A `mouth_track.json` frame with a missing or short `quad`, or `calibrationApplied: true` with a missing `calibration`, stopped the render loop and left the mouth hidden. Such frames are now skipped (and counted when loading), and malformed files are reported as load errors. A failed reload no longer keeps the previous data (which let "開始" start a video that could not play), leaks object URLs or video listeners, and the errors now name the reason or the file. A failing `play()` now reports through `onError` and re-enables "開始". Going back to the page from the back/forward cache no longer leaves the video unloaded (the page only stops playback on `pagehide` instead of cleaning up on `beforeunload`). A newer folder selection now wins over a load still in progress. Out-of-range or non-numeric sensitivity values are clamped or ignored, and `processAudioData()` copes with missing `high`/`low` and NaN.

- 口を、画面に出ている動画のフレームより 1 つ前のフレームの位置に描くことが多かった（画面に出るフレームの時刻ではなく `video.currentTime` で選んでいたため。Chrome で測ると、同梱のサンプルで 51〜66% のフレーム）。今は `requestVideoFrameCallback` の `mediaTime`（これから画面に出るフレームの時刻）で選ぶ。フレームのちょうど始まりの時刻でも、計算の誤差で 1 つ前の番号にならないようにした。

The mouth was often drawn at the position of the previous video frame (51–66% of frames with the bundled samples in Chrome), because the frame was chosen from `video.currentTime`. It is now chosen from the `mediaTime` of `requestVideoFrameCallback` (the frame being presented), with a small margin so that rounding at a frame boundary does not pick the previous frame.

- HQ Audio が ON（画面の既定）の時、マイクの許可を断った・マイクが無い時にも、HQ を外してもう一度マイクを求めていて、許可の画面を閉じるとすぐにもう一度出ていた（Chrome は、許可の画面を続けて閉じると、そのサイトのマイクをしばらく自動でブロックする）。HQ の指定は「できれば」の指定なので失敗の原因にならず、取り直しは役に立っていなかった。今は取り直さない。
- マイクを始められなかった時の知らせを、理由が分かる言葉にした（許可されていない・マイクが無い・ほかのアプリが使っている・選んだマイクが無い）。選んだマイクが無い時は、今まで理由が空だった。`file://` で開いた時や、安全でない http（同じネットワークのほかの PC からなど）で開いた時は、許可を求める前に、開き方を案内する。
- ほかのページに組み込むと、`audio-worklet.js` をページの場所から探して見つからず、マイクを始められなかった。今は `audio-capture.js` と同じ場所から読む（`AudioCapture.workletUrl` で変えられる）。
- マイクが抜けても「マイク接続中」のままだった。今は止めて「マイクを開始」に戻す。

The microphone was requested a second time without the HQ settings even after the permission was refused or no microphone existed, so a dismissed permission prompt came back at once. The HQ settings are only preferences and never cause a failure, so the retry has been removed. Start errors now explain the reason in plain words (including a missing selected microphone, whose message used to be empty), and opening the page from `file://` or an insecure origin is explained before asking for permission. `audio-worklet.js` is now loaded next to `audio-capture.js` (settable through `AudioCapture.workletUrl`), so embedding pages elsewhere works. An unplugged microphone now stops the capture.

- リポジトリの検査（`tools/check_repo.py`）が、`style.css` の中、`index.html` の中のスクリプトとスタイル、単引用符・大文字・クォートなしで書いたタグ、`<embed>`・`<object>`・`<base>`・`poster`・`srcset`、後から足した `.js`、JavaScript の中の `//…` や `wss://` の URL を見ていなかった（SECURITY.md の「外へ通信しません（`tools/check_repo.py` が調べます）」に足りなかった）。今は `index.html` を HTML として読み、リポジトリの一番上の `.js`・`.css` を全部調べる。`mouth_track.json` は、`{ }` で囲んでいなくても落ちずに知らせ、項目の型（`fps`・`width`・`height`・各フレームの `quad`・`calibration` など）も見る。`assets/` に置けるファイルを決め（シンボリックリンク・大文字の拡張子・決まっていない名前の画像は不可）、文書のリンクは、Windows でも大文字小文字まで見る。

`tools/check_repo.py` did not look inside `style.css` or the script and styles inside `index.html`, missed tags written with single quotes, capitals or no quotes, `<embed>`, `<object>`, `<base>`, `poster` and `srcset`, did not scan newly added `.js` files, and missed `//…` and `wss://` URLs in JavaScript. It now parses `index.html` as HTML and scans every top-level `.js` and `.css` file. `mouth_track.json` with a non-object root is reported instead of crashing the check, and the field types are checked. Only the expected sample files are allowed under `assets/` (no symlinks, upper-case extensions or unknown image names), and document links are matched case-sensitively, also on Windows.

- HQ Audio（画面の既定）で、同じ大きさの声が続くと（のばした「あー」や、一定の値を渡す TTS など）、声の途中で口が閉じていた（感度 50・rms 0.15 で約 5 秒、小さい声では約 2 秒）。雑音の目安（noiseFloor）が、声の大きさまで上がっていたため。今は、静かな時の音の大きさを別にゆっくり追い、noiseFloor をそこから大きく上げない（感度 50・rms 0.15 で約 22 秒まで開いたまま。息つぎで元に戻る）。話し声の口の動きは変わらない。そのかわり、背景の雑音が急に大きくなった時に、口が雑音で動く時間は延びる（感度 50 で約 2 秒から約 5 秒）。
- マイクの音を、1 つ目（左）のチャンネルしか調べていなかった。HQ Audio では、ブラウザがステレオの機器の音を 2 チャンネルのまま渡すため、マイクを右（オーディオインターフェースの 2 番の入力など）につないでいると、音が来ていても口がまったく動かなかった。今は、チャンネルごとに調べ、いちばん大きい音のチャンネルを使う（モノラルと、左だけの入力は、前と同じ値）。
- 必須のファイルが足りないフォルダを選び直した時に、前のキャラクターの再生や読み込みを止めていなかった。読み込みの途中だと、前の読み込みが後から「読み込み完了」を出し、選び直したフォルダのエラーの知らせを消していた。今は、選び直した時点で止め、前のデータも外す（README の「失敗した時は、前に読んだデータも外す」のとおり）。同梱のページでは、読み込みを始めた後に、フォルダの選択を空に戻す（Chrome 149 までは、ファイル選択の画面をキャンセルすると、選択が消えて空の選択が届き、今のキャラクターが外れてしまうため。同じフォルダを選び直して、読み込み直すこともできる）。
- キャラクターのフォルダの親（2 体ぶん）を選ぶと、2 体のファイルが混ざったまま「読み込み完了」になっていた。今は、動画・`mouth_track.json`・`mouth/` フォルダが 2 つ以上ある時は読み込まず、どのファイルかを知らせる。
- 本体の「感情ごとの口」（`mouth/Happy/`・`mouth/Sad/` など、フォルダごとに 1 組）のあるフォルダでは、ファイルの並びで最後に見つかった画像を使っていて、どの組になるかが決まらず、組によっては違う組の画像が混ざっていた（`half.png` などが無い組の時）。今は、ふだんの顔の組（`Neutral`・`Default`・`通常` などの名前のフォルダか、`mouth/` の直下）を 1 つ使い、無ければ名前順で最初の組を使う。`open.png` の無いフォルダ（控えなど）と、`mouth/` の下の 2 段目より深いフォルダ（`mouth/Happy/v1/` など）の画像は、本体と同じく使わない（組が 1 つも無い時も。前は、組が無い時は深いフォルダの画像も集めて混ぜていた）。
- 読み込んだ後に動画を読めなくなった時（再生の途中で壊れたところに来た・`assets` の URL から取れなくなった時など）、「再生中」のまま、知らせも出なかった。今は、再生を止めてデータを外し、`onFileStatus` で知らせる（配信の画面に出ないよう、`alert` にはしない）。
- マイクの一覧を、ページを開いた時と、マイクを始めた時にしか作っていなかった。選んでいたマイクを抜いてほかのマイクをつなぐと、つないだマイクが一覧に出ず、抜いたマイクで始めようとして失敗し続けた。今は、マイクの抜き差し・マイクが抜けた時・始められなかった時に、一覧を作り直す。一覧に「既定」の項目が無いブラウザでは、「既定のマイク」を足す。
- マイクが抜けても、「マイクを開始」に戻るだけで、なぜ止まったかの知らせが無かった。今は、マイクの欄に知らせを出す（配信の画面を止めないよう、`alert` にはしない）。
- 動画だけを縮めて（または大きくして）書き出すと、口の位置がずれていた（`mouth_track.json` の座標を、そのまま使っていたため）。今は、本体（MotionPNGTuber）と同じく、`mouth_track.json` の `width`・`height` から、口の位置を動画の大きさに合わせる。縦横の比が違う時と、動画の方が `mouth_track.json` より 2 フレーム以上長い時（終わりの方で口の位置がずれる）は、読み込みの知らせに書く。
- `tools/check_repo.py` が、フォルダの中にあってページから直接読まない `.js`・`.css`（スクリプトが URL で読む worklet をフォルダに移した時など）と、`.mjs` を調べていなかった。今は、検査・ツール・設定のフォルダ（`tests/`・`tools/`・`.github/` など）を除いて、フォルダの中まで調べる。

In HQ Audio (the page default), a steady voice (a held vowel, or TTS that passes a constant level) closed the mouth after about 5 seconds (about 2 seconds for a quiet voice), because the noise floor rose to the voice level. A separate, slow estimate of the quiet level now caps the noise floor, so a steady voice keeps the mouth open for about 22 seconds at sensitivity 50 (a breath resets it). Speech moves the mouth exactly as before; in exchange, a sudden rise of background noise now moves the mouth for about 5 seconds instead of 2. Only the first (left) input channel was analysed, so a microphone on the right channel (input 2 of an audio interface, delivered as stereo when HQ Audio turns the browser's processing off) never moved the mouth; every channel is now analysed and the loudest one is used (mono and left-only input give the same values as before). Choosing a folder with missing files no longer leaves the previous character playing, nor lets a load still in progress replace the error with "読み込み完了"; the bundled page also clears the folder input after reading it, because Chrome up to 149 cleared the selection on Cancel. A folder holding two characters (two videos, two `mouth_track.json` files or two `mouth/` folders) is now rejected instead of mixing them. With the emotion mouth sets of MotionPNGTuber (`mouth/Happy/` and so on), the images found last were used, which could mix sets; one neutral set is now used (a folder named `Neutral`, `Default`, `通常` and the like, or `mouth/` itself, else the first by name), and images in folders deeper than `mouth/<set>/` are ignored, as in MotionPNGTuber. A video that becomes unreadable after loading now stops playback, drops the data and is reported through `onFileStatus`. The microphone list is now rebuilt on device changes, when the microphone ends and when starting fails, and offers "既定のマイク" on browsers without a "default" entry. A microphone that ends while in use is now reported in the microphone section (not with `alert`, which would show on stream and block the page). The mouth position is now scaled from the `width` and `height` of `mouth_track.json` to the video size, as MotionPNGTuber does, so a resized video no longer misplaces the mouth; a different aspect ratio, or a video at least 2 frames longer than the track, is noted in the load status. `tools/check_repo.py` now also checks `.js`, `.mjs` and `.css` files in folders that the page does not load directly (such as a worklet loaded by URL), except the test, tool and settings folders.

### 追加 / Added

- `destroy()`: `cleanup()` に加えて、window のリスナーと ResizeObserver も外す（ほかのアプリに組み込み、作り直す時に）。
- 読み込み・再生・口の描画の検査（`tests/lipsync_engine_checks.mjs`、node だけで動きます）を足し、GitHub Actions でも走らせる。

Added `destroy()` (also removes the window listeners and the ResizeObserver) and loading, playback and drawing checks (`tests/lipsync_engine_checks.mjs`, node only), run in CI.

- `index.html` に Content-Security-Policy を入れ、外のサイトからの読み込みと通信を、ブラウザに止めさせる（ページの中のスクリプトとスタイルは、書き換えて使えるように許している）。
- `tools/check_repo.py` が違反を見つけられるかの検査（`tests/test_check_repo.py`）と、`index.html` の中のスクリプトの書き方の検査（`tests/page_script_checks.mjs`）を足し、GitHub Actions でも走らせる。

`index.html` now has a Content-Security-Policy that makes the browser block loads from and connections to other sites (inline scripts and styles stay allowed so the page can still be edited). Added tests for `tools/check_repo.py` (`tests/test_check_repo.py`) and a syntax check for the script inside `index.html` (`tests/page_script_checks.mjs`), both run in CI.

- `AudioCapture.destroy()`: マイクを止め、マイクの抜き差しの見張りも外す（ほかのアプリに組み込み、作り直す時に）。
- `AudioCapture` の `onDisconnect(message)`: 使っていたマイクが切れた時（抜けた・許可が取り消された）の知らせ（任意。自分で止めた時は呼ばない）。
- 音の解析（`audio-worklet.js`）の検査（`tests/audio_worklet_checks.mjs`、node だけで動きます）を足し、GitHub Actions でも走らせる。マイクの検査は解析を偽物に差し替えていて、解析そのものを動かす検査が無かった。

Added `AudioCapture.destroy()` (also stops watching device changes), the optional `onDisconnect(message)` callback of `AudioCapture`, and checks that run the sound analysis in `audio-worklet.js` itself (`tests/audio_worklet_checks.mjs`, node only), run in CI.

### 変更 / Changed

- ページを開いた時に、マイクの許可を求めないようにした（一覧を出すために、開いたとたんに許可の画面が出ていた）。前に許可していれば、マイクを開かずに一覧だけを出す。初めての時は「マイクを開始」で許可を求め、その後に一覧を出す（使っているマイクを選んだ状態にする）。`loadDevices({ requestPermission: true })` なら、前のように先に許可を求める。

The page no longer asks for microphone permission when it opens. If permission was given before, the devices are listed without opening the microphone; otherwise the browser asks on the first "マイクを開始", and the list (with the microphone in use selected) is filled afterwards. `loadDevices({ requestPermission: true })` keeps the old behaviour.

- 同梱のサンプル（`assets/assets14`・`assets/assets23`）のライセンスを、MIT No Attribution（MIT-0）にした（`assets/LICENSE`）。README の「MIT License で、クレジットの表記なしで使える」は、MIT License の「著作権表示と許諾表示を残す」条件と食い違っていた。MIT-0 は、その条件だけを外した MIT License で、書いてきた「クレジットの表記なしで、自由に使える」と合う。プログラムは、今までどおり MIT License。

The bundled samples are now under the MIT No Attribution License (MIT-0, `assets/LICENSE`). The README said they were MIT-licensed yet usable without credit, which contradicted the MIT notice requirement; MIT-0 is MIT without that requirement. The code stays under the MIT License.

### 削除 / Removed

- 使われていなかった `loadImage()` を消した（README の API には書いていなかった物。ObjectURL を解放しない作りだった）。

Removed the unused, undocumented `loadImage()`.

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
