# セキュリティポリシー / Security Policy

## 対象のバージョン

`master` ブランチを対象に修正します。

## 脆弱性の報告

**脆弱性の詳しい内容を、公開の Issue に書かないでください。**

このリポジトリの **Security** タブ → **Report a vulnerability** から、非公開で報告してください（GitHub の Private vulnerability reporting）。

この方法が使えない場合は、作者の X（[@rotejin](https://x.com/rotejin)）に DM で連絡してください。

書いてほしいこと:

- 影響のあるファイルや機能
- 再現の手順
- 期待した動作と、実際の動作
- OS と、ブラウザのバージョン
- 安全に共有できるなら、再現に使うファイル

## この仕組みの作り（安全面）

### プレイヤー（`index.html`・`lipsync.js`・`audio-capture.js`・`audio-worklet.js`）

- **外へ通信しません。** 読み込むのは、同じ場所に置いたファイルと、自分で選んだフォルダの中のファイルだけです。外の CDN は使いません（`tools/check_repo.py` が調べます）。`index.html` には、外のサイトからの読み込みと通信をブラウザに止めさせる設定（Content-Security-Policy）を入れています。
- **マイク**の音は、ブラウザの中で、音の大きさと、高い音・低い音の割合を調べるためだけに使います。録音・保存・送信はしません。ページを開いたときは、マイクの許可を求めません（前に許可していれば、マイクの一覧だけを出します）。初めて「マイクを開始」を押したときに、ブラウザが許可を求めます。音を取り込むのは、「マイクを開始」を押してから「マイク停止」を押すまで（マイクが抜けたら、その時まで）の間だけです。
- 選んだフォルダから読むのは、動画（MP4）、口の画像（PNG）、口の位置のデータ（`mouth_track.json`）だけです。フォルダの中のプログラムを実行することはありません。
- ブラウザに保存する物は ありません（Cookie・localStorage を使いません）。
- 追加のパッケージ（npm など）は使っていません。

### 表示用のサーバー

- README の手順では、Python に付いているサーバーを、**この PC の中（127.0.0.1）からだけ**つながる形で起動します（`--bind 127.0.0.1`）。
- `--bind 127.0.0.1` を付けずに起動すると、同じネットワークのほかの PC からも、フォルダの中身が見えます。外出先の Wi-Fi などでは、必ず付けてください。

### 組み込んで使う場合

`LipsyncEngine` に `assets` で URL を渡すと、その URL から動画・画像・データを読み込みます。信頼できる場所の URL だけを渡してください。

## English

Please do not post vulnerability details in public issues. Use **Security → Report a vulnerability** (GitHub private vulnerability reporting) in this repository. If that is not possible, send a direct message to [@rotejin](https://x.com/rotejin) on X.

The player makes no outside network connections and uses no CDN or packages: it loads only its own files and the files in the folder you choose (MP4, PNG and `mouth_track.json`), and `index.html` has a Content-Security-Policy that makes the browser block loads from and connections to other sites. Microphone audio is used only inside the browser to measure volume and the balance of high and low frequencies; it is never recorded, stored or uploaded. The page does not ask for microphone permission when it opens (if permission was given before, it only lists the devices); the browser asks the first time you press "Start microphone". Audio is captured only between "Start microphone" and "Stop" (or until the microphone is unplugged). Nothing is saved in the browser. The README starts Python's built-in server bound to 127.0.0.1; without `--bind 127.0.0.1` other machines on the same network can read the folder. If you embed `LipsyncEngine` and pass asset URLs, pass only URLs you trust.
