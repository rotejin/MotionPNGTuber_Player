# 開発への参加 / Contributing

> English follows the Japanese.

不具合の報告や改善の提案を歓迎します。個人で作っているプロジェクトのため、返事や取り込みは できる範囲で行います。

## Issue

- 不具合・要望は、[Issue のテンプレート](https://github.com/rotejin/MotionPNGTuber_Player/issues/new/choose) から書いてください（書いてほしいことは [SUPPORT.md](SUPPORT.md)）。
- 脆弱性は公開の Issue に書かず、[SECURITY.md](SECURITY.md) の方法で報告してください。

## Pull Request

大きな変更は、先に Issue で相談してください。小さな修正（誤字、文書の改善、明らかな不具合の修正）はそのまま送ってかまいません。

送る前に確かめてほしいこと:

- `python tools/check_repo.py` が合格する（ページが読み込むファイル・サンプル・リンクなどの検査。標準ライブラリだけで動きます）。
- `python -B -m unittest discover -s tests -p "test_*.py"` が合格する（`tools/check_repo.py` が違反を見つけられるかの検査）。
- `node tests/page_script_checks.mjs` が合格する（`index.html` の中のスクリプトの書き方の検査。node だけで動きます）。
- `node tests/audio_capture_checks.mjs` が合格する（マイクの開始・停止の検査。node だけで動きます）。
- `node tests/audio_worklet_checks.mjs` が合格する（音の解析（`audio-worklet.js`）の検査。node だけで動きます）。
- `node tests/lipsync_engine_checks.mjs` が合格する（読み込み・再生・口の描画の検査。node だけで動きます）。
- プレイヤーを変えたら、同梱のサンプル（`assets/assets14`・`assets/assets23`）で、読み込み・マイク・再生を、Chrome か Edge で確かめる。
- 外のサイト（CDN など）からの読み込みや、追加のパッケージを足さない（このプレイヤーは、置いたファイルだけで動く作りです）。`index.html` の CSP（外への読み込み・通信を止める設定）も、外のサイトを許すように変えない。
- `LipsyncEngine`・`AudioCapture` の使い方（メソッドや引数）を変えたら、README の「API リファレンス」も直す。

## アセットについて

- **新しいアバター（アセット）を足す Pull Request は、受け付けていません。** 同梱のサンプルの画像・動画を変える Pull Request も、受け付けていません。
- 不具合の説明のためにスクリーンショットを添えるのはかまいません。他人のキャラクターや、使ってよいか分からない画像は含めないでください。

## ライセンス

送ってもらったコード・文書は、このリポジトリと同じ [MIT License](../LICENSE) で公開されます。

---

## English

Bug reports and suggestions are welcome. This is a personal project, so replies and merges are best-effort.

### Issues

- Use the [issue templates](https://github.com/rotejin/MotionPNGTuber_Player/issues/new/choose) for bugs and feature requests ([SUPPORT.md](SUPPORT.md) lists what to include).
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), not in public issues.

### Pull requests

Please open an issue first for larger changes. Small fixes (typos, documentation, obvious bugs) can be sent directly.

Before sending:

- `python tools/check_repo.py` passes (files the page loads, sample assets, links; standard library only).
- `python -B -m unittest discover -s tests -p "test_*.py"` passes (checks that `tools/check_repo.py` finds each kind of violation).
- `node tests/page_script_checks.mjs` passes (syntax of the script inside `index.html`; node only).
- `node tests/audio_capture_checks.mjs` passes (starting and stopping the microphone; node only).
- `node tests/audio_worklet_checks.mjs` passes (the sound analysis in `audio-worklet.js`; node only).
- `node tests/lipsync_engine_checks.mjs` passes (loading, playback and drawing the mouth; node only).
- If you changed the player, try loading, the microphone and playback with the bundled samples (`assets/assets14`, `assets/assets23`) in Chrome or Edge.
- Do not add loads from outside sites (CDNs) or packages: the player runs from its own files only. Do not loosen the CSP in `index.html` to allow outside sites.
- If you changed how `LipsyncEngine` or `AudioCapture` is used, update the API reference in the README.

### Assets

- **Pull requests that add new avatars (assets) are not accepted**, and neither are changes to the bundled sample images and videos.
- Screenshots that explain a bug are fine. Do not include other people's characters or images you may not share.

### License

Code and documents you contribute are published under the same [MIT License](../LICENSE) as this repository.
