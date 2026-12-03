# MotionPNGTuber Player

[![CI](https://github.com/rotejin/MotionPNGTuber_Player/actions/workflows/ci.yml/badge.svg)](https://github.com/rotejin/MotionPNGTuber_Player/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Sponsor rotejin](https://img.shields.io/badge/Sponsor-rotejin-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/rotejin)
[![X: @rotejin](https://img.shields.io/badge/X-%40rotejin-000000?logo=x&logoColor=white)](https://x.com/rotejin)

更新日: 2026-11-28

更新情報（v1.0.0・2026-11-28）:
- **起動の手順を、この PC の中だけでつながる形に変更** - `--bind 127.0.0.1` を付けます（付けないと、同じネットワークのほかの PC からも、フォルダの中身が見えます）
- **再生の二重起動を防止** - `start()` を続けて呼んでも、描画ループが二重に動かないようにしました
- 変更の記録は [CHANGELOG.md](CHANGELOG.md) にあります

更新情報（2026-01-15）:
- **LipsyncEngineのリファクタリング** - DOM分離・Audio分離により他アプリへの組み込みが容易に
- **AudioCaptureクラス追加** - マイク入力処理を独立したクラスに分離
- **HTTPパスでのアセット読み込み対応** - サーバーからアセットを直接読み込み可能
- **外部音声入力対応** - TTS等マイク以外の音声ソースにも対応

> **[MotionPNGTuber](https://github.com/rotejin/MotionPNGTuber)** のブラウザ版再生専用パッケージ

ブラウザで動作する軽量なPNGTuberリップシンクプレイヤーです。
Python環境不要で、マイク入力に応じてキャラクターの口がリアルタイムで動きます。

- **本体**: 動画解析・キャリブレーション・口消し動画生成などの**アセット作成**
- **このパッケージ**: 作成済みアセットを使った**ブラウザ再生のみ**

アセットの作成方法は [本体リポジトリ](https://github.com/rotejin/MotionPNGTuber) を参照してください。

## 特徴

- **ブラウザのみで動作** - Python環境不要
- **リアルタイムリップシンク** - マイク音声に合わせて口が動く
- **5種類の口パターン** - closed / half / open / e / u
- **母音認識** - 高低周波数比率から「え」「う」を自動判定
- **OBS対応** - ウィンドウキャプチャで配信に使用可能

---

## クイックスタート

### 1. ローカルサーバーを起動

```powershell
cd MotionPNGTuber_Player
python -m http.server 8000 --bind 127.0.0.1
```

> `--bind 127.0.0.1` は、この PC の中からだけつながるようにする指定です。付けないと、同じネットワーク（Wi-Fi など）のほかの PC からも、このフォルダの中身が見えます。

### 2. ブラウザでアクセス

```
http://localhost:8000
```

### 3. 操作手順

1. **データフォルダを選択** - キャラクターのアセットフォルダを選ぶ
   - サンプル: `assets/assets14` または `assets/assets23`
2. **マイクを開始** - マイクへのアクセスを許可
3. **感度を調整** - スライダーで反応感度を調整
4. **開始** - リップシンク再生がスタート

---

## アセット構成

キャラクターフォルダは以下の構成が必要です（[本体リポジトリ](https://github.com/rotejin/MotionPNGTuber)のGUIで一括生成可能）：

```
character_folder/
├── *_mouthless_h264.mp4   # 口なし動画（必須）
├── mouth_track.json       # トラッキングデータ（必須）
└── mouth/
    ├── closed.png         # 口を閉じた状態（必須）
    ├── open.png           # 口を開けた状態（必須）
    ├── half.png           # 半開き（任意）
    ├── e.png              # 「え」の口（任意）
    └── u.png              # 「う」の口（任意）
```

`mouth/` の下に、本体の「感情ごとの口」のフォルダ（`mouth/Happy/`・`mouth/Sad/` など。`open.png` のあるフォルダごとに 1 組）があっても読めます。Player は感情を切り替えないので、ふだんの顔の組を 1 つ使います（`Neutral`・`Default`・`通常` などの名前のフォルダか、`mouth/` の直下の画像。無ければ名前順で最初のフォルダ）。それより深いフォルダ（`mouth/Happy/v1/` など）の画像は、本体と同じく使いません。

### 動画ファイルの要件

| 項目 | 要件 |
|------|------|
| コーデック | H.264（必須） |
| フレームレート | CFR（固定フレームレート）必須 |
| ファイル名 | `*_mouthless_h264.mp4` を含む |
| 大きさ | `mouth_track.json` の `width`・`height` と違う時は、口の位置を動画の大きさに合わせる（縮める時も、縦横の比は変えない） |
| 長さ | `mouth_track.json` のフレーム数より長くしない（長いと、動画の終わりの方で口の位置がずれる） |

> **重要**: VFR（可変フレームレート）だとトラッキングと同期がズレます

### 口スプライト画像

- **形式**: PNG（透過推奨）
- **サイズ**: トラッキングデータの `refSpriteSize` に合わせる（例: 128x85px）
- **内容**: 口部分のみを透過背景で作成

---

## リップシンクの仕組み

```
マイク入力
    ↓
AudioWorklet で音声解析
    ↓
┌─────────────────────────────────────┐
│  RMS（音量）と高低周波数比を計算      │
│  ・音量小 → closed                   │
│  ・音量中 → half                     │
│  ・音量大 + 高周波多め → e            │
│  ・音量大 + 低周波多め → u            │
│  ・音量大 + それ以外 → open           │
└─────────────────────────────────────┘
    ↓
対応する口スプライトを四角形に変形描画
```

---

## OBSでの使用方法

1. 通常のブラウザ（Chrome/Edge）でプレイヤーを開く
2. OBSで「ウィンドウキャプチャ」を追加
3. ブラウザウィンドウを選択
4. 必要に応じてクロマキーやフィルタを設定

---

## トラブルシューティング

### マイクが使えない

- `file://` ではなく `http://localhost` でアクセスしていますか？
- 同じネットワークのほかの PC から（`http://192.168.…` などで）開くと、ブラウザはマイクを使わせません。この PC の中から開いてください
- ブラウザのマイク許可を確認してください（アドレスバーの左のアイコン → サイトの設定）。許可の画面を何度か閉じる（✕）と、Chrome がそのサイトのマイクを、しばらく自動でブロックすることがあります
- ページを開いた時は、許可を求めません。初めて「マイクを開始」を押した時に、ブラウザが許可を求めます（マイクの一覧も、その後に出ます）
- マイクをつなぎ替えると、一覧は新しくなります。選んでいたマイクを抜いた時は、一覧の「既定」のマイクでも始められます
- 使っていたマイクが切れた時（抜けた・許可が取り消された）は、マイクの欄に知らせが出ます（配信の画面を止めないよう、ダイアログは出しません）

### 口の位置がズレる

- 動画がCFR（固定フレームレート）か確認
- `mouth_track.json` の `fps` と動画のfpsが一致しているか確認
- 位置の微調整は、[本体リポジトリ](https://github.com/rotejin/MotionPNGTuber) のキャリブレーションでやり直して、`mouth_track.json` を書き出し直すのが確実です
- `mouth_track.json` の `calibration` を書き換えるだけでは、位置は変わりません（書き出された口の位置には、キャリブレーションがすでに反映されています）。プレイヤーの側でさらにずらしたいときは、`calibrationApplied` を `true` にすると、`calibration` の値（offset・scale・rotation）が上乗せされます

### 動画が再生されない

- H.264コーデックでエンコードされているか確認
- ファイル名に `mouthless` と `h264` が含まれているか確認

### 反応が鈍い / 過敏

- 感度スライダーで調整（0〜100）
- 値を上げると少ない音量でも反応

---

## 推奨環境

- **ブラウザ**: Google Chrome / Microsoft Edge（最新版）
- **OS**: Windows 10/11, macOS, Linux
- **必要機能**: AudioWorklet対応ブラウザ

---

## 技術仕様

| コンポーネント | 技術 |
|---------------|------|
| 音声処理 | Web Audio API + AudioWorklet |
| 周波数分離 | 1次ローパスフィルタ（700Hz） |
| 入力のチャンネル | ステレオなどは、チャンネルごとに調べ、いちばん大きい音のチャンネルを使う（オーディオインターフェースの右の入力だけにマイクをつないでも動く） |
| フレーム同期 | requestVideoFrameCallback（画面に出るフレームの時刻 `mediaTime` で口の位置を選ぶ） / requestAnimationFrame |
| 画像変形 | Canvas 2D アフィン変換（三角形ワーピング） |
| UI | HTML5 + CSS3 + Vanilla JavaScript |

---

## ファイル構成

```
MotionPNGTuber_Player/
├── index.html          # メインHTML
├── lipsync.js          # リップシンクエンジン（LipsyncEngineクラス）
├── audio-capture.js    # マイク入力処理（AudioCaptureクラス）
├── audio-worklet.js    # 音声解析ワークレット
├── style.css           # スタイルシート
├── README.md           # このファイル
├── CHANGELOG.md        # 変更の記録
├── tools/check_repo.py # リポジトリの検査（開発用）
├── tests/              # 検査（開発用）
└── assets/             # サンプルアセット
```

---

## 開発者向け: API リファレンス

LipsyncEngineは他のWebアプリケーションに組み込んで使用できます。

### 基本的な使い方（フォルダ選択）

```javascript
// DOM要素を準備
const video = document.getElementById('base-video');
const mouthCanvas = document.getElementById('mouth-canvas');
const stage = document.getElementById('stage');

// LipsyncEngine初期化
const engine = new LipsyncEngine({
    elements: { video, mouthCanvas, stage },
    callbacks: {
        onLog: (msg) => console.log(msg),
        onFileStatus: (status, message) => { /* 'success' or 'error' */ },
        onVolumeChange: (volume) => { /* 0-1 */ },
        onPlayStateChange: (isPlaying) => { /* true/false */ },
        onSectionsVisibility: (visible) => { /* true/false */ },
        onError: (message) => alert(message)
    }
});

// ファイル読み込み（フォルダ選択から）。読み込みは非同期なので、終わるのを待ってから開始する
inputElement.addEventListener('change', async () => {
    await engine.loadFiles(Array.from(inputElement.files));
});

// AudioCapture初期化（マイク入力）
const audioCapture = new AudioCapture({
    onVolumeData: (data) => engine.processAudioData(data),
    onStateChange: (isRunning) => { /* true/false */ },
    onDevicesLoaded: (devices, activeDeviceId) => { /* デバイス一覧（マイクを始めた後は、使っているマイクの id も） */ },
    onDisconnect: (message) => { /* 使っていたマイクが切れた時（抜けた・許可が取り消された。任意） */ },
    onError: (message) => alert(message)
});

audioCapture.loadDevices();  // マイクの一覧（許可の画面は出さない）

startButton.addEventListener('click', async () => {
    await audioCapture.start(deviceId);  // マイク開始（初めての時は、ここでブラウザが許可を求める）
    await engine.start();                // 再生開始
});
```

`audio-capture.js` は、同じ場所にある `audio-worklet.js` を使います（どのページから読み込んでも）。`audio-worklet.js` を別の場所に置く時は、`start()` の前に `AudioCapture.workletUrl` に、その URL を入れてください。

### HTTPパスでアセット指定（自動読み込み・自動開始）

```javascript
const engine = new LipsyncEngine({
    elements: { video, mouthCanvas, stage },
    assets: {
        video: './assets/character/mouthless_h264.mp4',
        track: './assets/character/mouth_track.json',
        mouth_closed: './assets/character/mouth/closed.png',
        mouth_open: './assets/character/mouth/open.png',
        mouth_half: './assets/character/mouth/half.png',  // 任意
        mouth_e: './assets/character/mouth/e.png',        // 任意
        mouth_u: './assets/character/mouth/u.png'         // 任意
    },
    options: {
        debug: true,           // デバッグログ出力
        hqAudioEnabled: true,  // 高品質音声モード
        sensitivity: 50        // 感度（0-100）
    }
});
```

同梱の `index.html` には、外のサイトからの読み込みと通信をブラウザに止めさせる設定（CSP）が入っています。`index.html` の中の `assets` で、ほかのサーバーにあるアセットを読ませる時は、`<head>` の `Content-Security-Policy` も直してください。

### 外部音声データ入力（TTS連携等）

```javascript
// マイクを使わず、外部から音声データを入力
engine.processAudioData({
    rms: 0.15,   // 音量（RMS値）
    high: 0.08,  // 高周波成分（省略可）
    low: 0.12    // 低周波成分（省略可。high・low を省くと「え」「う」の口は選ばれません）
});
```

### API一覧

| メソッド | 説明 |
|---------|------|
| `loadFiles(files)` | File配列からアセットを読み込み（失敗した時は、前に読んだデータも外す。足りないファイルがある時と、動画・`mouth_track.json`・`mouth/` フォルダが 2 つ以上ある時（キャラクターのフォルダの親を選んだ時など）も、失敗として扱う） |
| `start()` | 再生開始（再生できなかった時は `onError` で知らせる） |
| `stop()` | 再生停止 |
| `processAudioData(data)` | 外部から音声データを入力 |
| `setSensitivity(value)` | 感度設定（0-100。範囲の外の値は端にそろえる） |
| `setHQAudioEnabled(enabled)` | HQ Audioモード切替 |
| `resetAudioStats()` | 音声統計値をリセット |
| `cleanup()` | 読み込んだ動画・画像・データを外す（そのあと、もう一度 `loadFiles` で読める） |
| `destroy()` | 使い終わった時の片付け（`cleanup()` に加えて、window のリスナーと ResizeObserver も外す。ほかのアプリに組み込み、作り直す時に） |

読み込んだ後に動画を読めなくなった時（再生の途中で壊れたところに来た・`assets` の URL から取れなくなった時など）は、再生を止めてデータを外し、`onFileStatus('error', …)` で知らせます（`alert` になることが多い `onError` は使いません）。

### AudioCapture API

| メソッド | 説明 |
|---------|------|
| `loadDevices()` | マイクデバイス一覧を取得（許可の画面は出さない。許可がまだの時は「既定のマイク」だけ。`loadDevices({ requestPermission: true })` なら、先に許可を求める）。一度呼ぶと、マイクの抜き差し・マイクが抜けた時・始められなかった時にも、一覧を知らせ直す。一覧に「既定」の項目が無いブラウザでは、先頭に「既定のマイク」（`deviceId` は空）を足す |
| `start(deviceId)` | マイク入力開始（動いている間・始めている途中は、もう一度呼んでも何もしない。始められなかった時は、理由を `onError` で知らせる。マイクが抜けた時は、自分で止まり、`onDisconnect` で知らせる） |
| `stop()` | マイク入力停止（始めている途中なら、それも取り消す） |
| `setHQAudioEnabled(enabled)` | HQ Audioモード切替 |
| `isRunning()` | 動作中かどうか |
| `destroy()` | 使い終わった時の片付け（マイクを止め、抜き差しの見張りも外す。ほかのアプリに組み込み、作り直す時に） |

---

## サポート・開発への参加

- 質問・不具合の報告: [サポートの案内](.github/SUPPORT.md)
- 脆弱性の報告: [セキュリティポリシー](.github/SECURITY.md)
- 開発への参加: [CONTRIBUTING](.github/CONTRIBUTING.md)
- 変更の記録: [CHANGELOG.md](CHANGELOG.md)

---

## ライセンス

[MIT License](LICENSE)

Copyright (c) 2026 rotejin

同梱のサンプル（`assets/assets14`・`assets/assets23` の動画・画像・トラッキングデータ）は、[MIT No Attribution（MIT-0）](assets/LICENSE) です。MIT License から「著作権表示と許諾表示を残す」条件を外した物で、クレジットの表記なしで、改変・再配布・商用利用を含めて、自由に使えます。

The bundled samples (videos, images and tracking data in `assets/assets14` and `assets/assets23`) are under the [MIT No Attribution License (MIT-0)](assets/LICENSE): you may use, modify and redistribute them, including commercially, without credit.
