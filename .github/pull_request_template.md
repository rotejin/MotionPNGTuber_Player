## 変更の内容 / Summary

<!-- 何を、なぜ変えたか / What changed and why -->

関連する Issue / Related issue: #

## 確認したこと / Checklist

- [ ] `python tools/check_repo.py` が合格した / `python tools/check_repo.py` passes
- [ ] `python -B -m unittest discover -s tests -p "test_*.py"` が合格した / passes
- [ ] `node tests/page_script_checks.mjs` が合格した / `node tests/page_script_checks.mjs` passes
- [ ] `node tests/audio_capture_checks.mjs` が合格した / `node tests/audio_capture_checks.mjs` passes
- [ ] `node tests/audio_worklet_checks.mjs` が合格した / `node tests/audio_worklet_checks.mjs` passes
- [ ] `node tests/lipsync_engine_checks.mjs` が合格した / `node tests/lipsync_engine_checks.mjs` passes
- [ ] プレイヤーを変えた場合、同梱のサンプルで、読み込み・マイク・再生を確かめた / For player changes, tried loading, the microphone and playback with the bundled samples
- [ ] 外のサイトからの読み込みや、追加のパッケージを足していない / No loads from outside sites and no added packages
- [ ] API を変えた場合、README の「API リファレンス」を直した / Updated the API reference in the README for API changes
- [ ] 新しいアセットの追加・同梱のサンプルの変更を含まない / No new assets and no changes to the bundled samples
- [ ] 送った内容が MIT License で公開されることに同意する / I agree that this contribution is published under the MIT License
