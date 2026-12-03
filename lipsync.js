/**
 * MotionPNG Tuber - Browser Lipsync Engine (DOM overlay)
 */
class LipsyncEngine {
    /**
     * @param {Object} config - 設定オブジェクト
     * @param {Object} config.elements - 必須DOM要素
     * @param {HTMLVideoElement} config.elements.video - 動画要素
     * @param {HTMLCanvasElement} config.elements.mouthCanvas - 口スプライト描画用Canvas
     * @param {HTMLElement} config.elements.stage - ステージ要素（リサイズ監視用）
     * @param {Object} config.callbacks - UI更新用コールバック（オプション）
     * @param {Function} config.callbacks.onLog - ログ出力時
     * @param {Function} config.callbacks.onFileStatus - ファイル状態変更時 (status: 'success'|'error', message: string)
     * @param {Function} config.callbacks.onVolumeChange - 音量変化時 (volume: number 0-1)
     * @param {Function} config.callbacks.onPlayStateChange - 再生状態変更時 (isPlaying: boolean)
     * @param {Function} config.callbacks.onSectionsVisibility - セクション表示変更時 (visible: boolean)
     * @param {Function} config.callbacks.onError - エラー発生時 (message: string)
     * @param {Object} config.assets - HTTPパスでアセットを指定（オプション）
     * @param {string} config.assets.video - 動画のHTTPパス
     * @param {string} config.assets.track - mouth_track.jsonのHTTPパス
     * @param {string} config.assets.mouth_closed - closed.pngのHTTPパス（必須）
     * @param {string} config.assets.mouth_open - open.pngのHTTPパス（必須）
     * @param {string} config.assets.mouth_half - half.pngのHTTPパス（オプション）
     * @param {string} config.assets.mouth_e - e.pngのHTTPパス（オプション）
     * @param {string} config.assets.mouth_u - u.pngのHTTPパス（オプション）
     * @param {Object} config.options - オプション設定（オプション）
     * @param {boolean} config.options.debug - デバッグログを出力するか（デフォルト: true）
     * @param {boolean} config.options.hqAudioEnabled - HQ Audioモードを有効にするか（デフォルト: false）
     * @param {number} config.options.sensitivity - 感度 0-100（デフォルト: 50）
     */
    constructor({ elements, callbacks = {}, assets = null, options = {} }) {
        // 必須DOM要素
        this.video = elements.video;
        this.mouthCanvas = elements.mouthCanvas;
        this.mouthCtx = this.mouthCanvas.getContext('2d');
        this.stage = elements.stage;

        // コールバック
        this.callbacks = callbacks;

        // オプション設定
        const {
            debug = true,
            hqAudioEnabled = false,
            sensitivity = 50
        } = options;
        this.debug = debug;

        // データ
        this.trackData = null;
        this.mouthSprites = {};
        this.mouthSpriteUrls = {};
        this.activeSprite = null;
        this.videoUrl = null;
        this.isRunning = false;

        // 音量解析用（AudioCaptureから受け取ったデータを処理）
        this.volume = 0;
        this.smoothedHighRatio = 0;
        this.sensitivity = 50;
        this.setSensitivity(sensitivity);
        this.hqAudioEnabled = hqAudioEnabled;
        this.envelope = 0;
        this.noiseFloor = 0.002;
        this.quietFloor = 0.002;
        this.levelPeak = 0.02;
        this.mouthChangeMinMs = hqAudioEnabled ? 45 : 70;

        // 口状態
        this.mouthState = 'closed';
        this.lastMouthChange = 0;
        this.lastFrameIndex = null;
        this.resizeObserver = null;

        // ループ用
        this.animationId = null;
        this.statusInterval = null;
        // 描画ループの世代。stop() や start() のたびに進め、古いループを止める
        this.renderLoopId = 0;
        // 読み込みの世代。cleanup() のたびに進め、途中の古い読み込みを取り消す
        this.loadGeneration = 0;
        this.previewTimer = null;
        this._abortVideoWait = null;
        // 読み込んだ動画を使っている間の、動画のエラーの見張りを外す関数（見張っていない時は null）
        this._unwatchVideoErrors = null;

        this.init();

        // assetsが指定されていたらHTTPから読み込み
        if (assets) {
            this._loadFromAssets(assets);
        }
    }

    init() {
        // destroy() で外せるように、関数を持っておく
        this._onResize = () => this.handleResize();
        // 別のページへ移る時は、再生だけ止める。片付け（cleanup）はしない:
        // 「戻る」でページがそのまま戻った時（bfcache）に、動画が外れたままになるため
        this._onPageHide = () => this.stop();
        window.addEventListener('resize', this._onResize);
        window.addEventListener('pagehide', this._onPageHide);
        if ('ResizeObserver' in window) {
            this.resizeObserver = new ResizeObserver(this._onResize);
            this.resizeObserver.observe(this.stage);
            this.resizeObserver.observe(this.video);
        }
    }

    // 外部から呼び出すAPI
    // 感度 0〜100。範囲の外は端にそろえ、数でない値は無視する（今の値のまま）
    setSensitivity(value) {
        const n = Number(value);
        if (value === null || value === '' || !Number.isFinite(n)) return;
        this.sensitivity = Math.min(100, Math.max(0, n));
    }

    setHQAudioEnabled(enabled) {
        this.hqAudioEnabled = enabled;
        this.mouthChangeMinMs = enabled ? 45 : 70;
        this.resetAudioStats();
        this.log(enabled ? 'HQ Audio: ON' : 'HQ Audio: OFF');
    }

    log(msg) {
        if (this.debug) {
            console.log(msg);
            this.callbacks.onLog?.(msg);
        }
    }

    async loadFiles(files) {
        this.log('ファイル数: ' + files.length);

        // 前の読み込み・再生を止める（読み込みの途中なら、それも取り消す）。選んだフォルダが使えない
        // （ファイルが足りない・どれを使うか決められない）時も、先に止めて、前のデータを外す（README の
        // 「失敗した時は、前に読んだデータも外す」）。前は、足りない時はここまで来ずに抜けていて、
        // 途中だった前の読み込みが後から「読み込み完了」を出し、選び直したフォルダのエラーの知らせを消していた
        this.cleanup();
        const generation = this.loadGeneration;
        const cancelled = () => generation !== this.loadGeneration;

        const h264Videos = [];
        const otherVideos = [];
        const trackFiles = [];
        // 口の画像は、置いてあるフォルダごとに分けておく（本体の「感情ごとの口」の mouth/Happy/ などがあるため）
        const spriteFolders = new Map(); // フォルダ（小文字） → { folder, files: { closed, open, … } }

        for (const file of files) {
            const name = String(file.name || '').toLowerCase();
            // フォルダを選んだ時の File には webkitRelativePath がある（それ以外の File では空）
            const relativePath = String(file.webkitRelativePath || '').replace(/\\/g, '/');
            const path = relativePath.toLowerCase();

            if (name.includes('mouthless') && name.endsWith('.mp4')) {
                (name.includes('h264') ? h264Videos : otherVideos).push(file);
            }
            if (name === 'mouth_track.json') {
                trackFiles.push(file);
            }
            if (path.includes('mouth/')) {
                const key = name.endsWith('.png') ? name.slice(0, -'.png'.length) : '';
                if (['closed', 'open', 'half', 'e', 'u'].includes(key)) {
                    const folder = relativePath.slice(0, relativePath.lastIndexOf('/'));
                    if (!spriteFolders.has(folder.toLowerCase())) {
                        spriteFolders.set(folder.toLowerCase(), { folder, files: {} });
                    }
                    const found = spriteFolders.get(folder.toLowerCase()).files;
                    if (!found[key]) found[key] = file;
                }
            }
        }

        // 動画は、名前に h264 の入った物を使う（無ければ、ほかの *_mouthless*.mp4）
        const videos = h264Videos.length > 0 ? h264Videos : otherVideos;
        const videoFile = videos[0] || null;
        const trackFile = trackFiles[0] || null;
        const mouth = LipsyncEngine._pickMouthSprites([...spriteFolders.values()]);
        const spriteFiles = mouth.files;

        // どれを使うか決められない時（キャラクターのフォルダの親を選ぶと、前は、2 体のファイルが混ざったまま
        // 「読み込み完了」になっていた）。足りない物より先に知らせる（2 体ぶんの時は、足りない物の知らせが的外れになるため）
        const duplicated = [videos, trackFiles, ...mouth.conflicts].filter((list) => list.length > 1);
        if (duplicated.length > 0) {
            const shown = duplicated
                .map((list) => list.map((file) => file.webkitRelativePath || file.name).join(' と '))
                .join('、');
            this.callbacks.onFileStatus?.(
                'error',
                `同じ種類のファイルが 2 つ以上あり、どれを使うか決められません（${shown}）。キャラクターのフォルダを 1 つだけ選んでください`
            );
            return;
        }

        const missing = [];
        if (!videoFile) missing.push('*_mouthless.mp4');
        if (!trackFile) missing.push('mouth_track.json');
        // 感情ごとの口の組を使う時は、その組のフォルダの名前で知らせる（mouth/Happy/closed.png など）
        if (!spriteFiles.closed) missing.push(`${mouth.label || 'mouth'}/closed.png`);
        if (!spriteFiles.open) missing.push(`${mouth.label || 'mouth'}/open.png`);

        if (missing.length > 0) {
            this.callbacks.onFileStatus?.('error', `不足: ${missing.join(', ')}`);
            return;
        }
        this.log('動画発見: ' + videoFile.name);
        if (mouth.folder) this.log('口の画像: ' + mouth.folder);

        // 口の画像の ObjectURL。読み込みが最後まで済むまでは、ここで持つ（失敗・取り消しの時に解放する）
        const spriteUrls = {};
        const revokeSpriteUrls = () => {
            for (const url of Object.values(spriteUrls)) URL.revokeObjectURL(url);
        };

        try {
            // 動画読み込み（File → ObjectURL）
            await this._setupVideo(URL.createObjectURL(videoFile), true);

            // トラックデータ読み込み
            const trackText = await trackFile.text();
            if (cancelled()) return;
            const track = this._readTrackData(this._parseTrackJson(trackText));

            // スプライト読み込み（File → ObjectURL）
            for (const [key, file] of Object.entries(spriteFiles)) {
                spriteUrls[key] = URL.createObjectURL(file);
            }
            const sprites = await this._loadMouthSprites(spriteUrls, (key) => spriteFiles[key].name);
            if (cancelled()) {
                revokeSpriteUrls();
                return;
            }

            this._useLoaded(track, sprites, spriteUrls);
            this._onLoadComplete(false, track);
        } catch (err) {
            if (this.mouthSpriteUrls !== spriteUrls) revokeSpriteUrls();
            // 取り消された（新しい読み込みが始まった・cleanup() された）時は、知らせない
            if (cancelled()) return;
            this._failLoad(err);
        }
    }

    async _loadFromAssets(assets) {
        const missing = [];
        if (!assets.video) missing.push('video');
        if (!assets.track) missing.push('track');
        if (!assets.mouth_closed) missing.push('mouth_closed');
        if (!assets.mouth_open) missing.push('mouth_open');

        if (missing.length > 0) {
            this.callbacks.onFileStatus?.('error', `assets不足: ${missing.join(', ')}`);
            return;
        }

        this.cleanup();
        const generation = this.loadGeneration;
        const cancelled = () => generation !== this.loadGeneration;

        try {
            // 動画読み込み（HTTPパス）
            await this._setupVideo(assets.video, false);

            // トラックデータ読み込み（HTTP fetch）
            this.log('トラックデータ読み込み中...');
            const response = await fetch(assets.track);
            if (!response.ok) throw new Error(`mouth_track.json を読み込めません（HTTP ${response.status}）`);
            const trackText = await response.text();
            if (cancelled()) return;
            const track = this._readTrackData(this._parseTrackJson(trackText));

            // スプライト読み込み（HTTPパス）
            const spriteSources = {
                closed: assets.mouth_closed,
                open: assets.mouth_open
            };
            if (assets.mouth_half) spriteSources.half = assets.mouth_half;
            if (assets.mouth_e) spriteSources.e = assets.mouth_e;
            if (assets.mouth_u) spriteSources.u = assets.mouth_u;
            const sprites = await this._loadMouthSprites(spriteSources);
            if (cancelled()) return;

            this._useLoaded(track, sprites, spriteSources);
            this._onLoadComplete(true, track);  // assets読み込み時は自動開始
        } catch (err) {
            if (cancelled()) return;
            this._failLoad(err);
        }
    }

    // 読み込みに失敗した時は、半端な状態（前のデータ・途中まで読んだ物）を残さない。
    // 画面の欄は隠さない（index.html ではマイクの欄も一緒に隠れ、「マイク停止」を押せなくなるため）
    _failLoad(err) {
        this.cleanup();
        this.callbacks.onFileStatus?.('error', `読み込みエラー: ${err.message}`);
        console.error(err);
    }

    async _setupVideo(src, isObjectUrl) {
        this.log('動画読み込み中...');
        const video = this.video;

        if (isObjectUrl) {
            this.videoUrl = src;
        }
        video.src = src;
        video.loop = true;
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.controls = false;

        await new Promise((resolve, reject) => {
            // 成功・失敗・取り消しのどれでも、待つためのリスナーを必ず外す
            const finish = () => {
                video.removeEventListener('canplaythrough', onReady);
                video.removeEventListener('loadeddata', onReady);
                video.removeEventListener('error', onError);
                if (this._abortVideoWait === abort) this._abortVideoWait = null;
            };
            const onReady = () => {
                finish();
                this.log('動画準備完了: ' + video.videoWidth + 'x' + video.videoHeight);
                resolve();
            };
            const onError = () => {
                finish();
                const detail = LipsyncEngine._videoErrorDetail(video);
                this.log('動画エラー: ' + detail);
                reject(new Error('動画を読み込めません。このブラウザで再生できない形式か、壊れたファイルです（' + detail + '）'));
            };
            // cleanup() から呼ばれる（新しい読み込みが始まった時など）
            const abort = () => {
                finish();
                reject(Object.assign(new Error('動画の読み込みを取り消しました'), { name: 'AbortError' }));
            };
            this._abortVideoWait = abort;
            video.addEventListener('canplaythrough', onReady);
            video.addEventListener('loadeddata', onReady);
            video.addEventListener('error', onError);
            video.load();
        });
        this._watchVideoErrors(isObjectUrl ? 'データフォルダを選び直してください' : 'ページを開き直してください');

        this.mouthCanvas.width = this.video.videoWidth || 1;
        this.mouthCanvas.height = this.video.videoHeight || 1;
        if (this.mouthCtx) {
            this.mouthCtx.setTransform(1, 0, 0, 1, 0, 0);
            this.mouthCtx.imageSmoothingEnabled = true;
            this.mouthCtx.clearRect(0, 0, this.mouthCanvas.width, this.mouthCanvas.height);
        }
    }

    // 読み込んだ動画を使っている間（読み込みの残り・プレビュー・再生）の、動画のエラーを見張る。
    // 再生の途中で壊れたところに来た・HTTP で取れなくなった時は、ブラウザは再生を止めて error を出すが、
    // 前は、読み込みを待つためのリスナーしか無く、「再生中」のまま、知らせも出なかった。
    // その動画は使えないので（そのあと play() を呼んでも、失敗にならずに止まったままのことがある）、
    // 読み込みの失敗と同じように、データを外して知らせる。alert（onError）は使わない（配信の画面に出て、ページも止まるため）
    _watchVideoErrors(remedy) {
        if (this._unwatchVideoErrors) this._unwatchVideoErrors();
        const video = this.video;
        const generation = this.loadGeneration;
        const onError = () => {
            // 前の読み込みの動画のエラーが、後から届いた時は使わない
            if (generation !== this.loadGeneration) return;
            const detail = LipsyncEngine._videoErrorDetail(video);
            this.log('動画エラー: ' + detail);
            this.cleanup();
            this.callbacks.onFileStatus?.('error', `動画のエラー: 動画を読めなくなりました（${detail}）。${remedy}`);
            console.error('動画エラー:', detail);
        };
        video.addEventListener('error', onError);
        this._unwatchVideoErrors = () => {
            video.removeEventListener('error', onError);
            this._unwatchVideoErrors = null;
        };
    }

    _parseTrackJson(text) {
        try {
            return JSON.parse(text);
        } catch (err) {
            throw new Error('mouth_track.json を JSON として読めません（' + err.message + '）');
        }
    }

    // mouth_track.json の中身を確かめる。口の位置が読めないフレーム（quad が欠けている等）の数も数える
    _readTrackData(data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
            throw new Error('mouth_track.json の形が正しくありません（{ } で囲んだデータではありません）');
        }
        if (!Array.isArray(data.frames) || data.frames.length === 0) {
            throw new Error('mouth_track.json に frames（フレームごとの口の位置）がありません');
        }
        // fps が無い・0 の時は、今までどおり 30 として扱う
        if (data.fps) {
            const fps = Number(data.fps);
            if (!Number.isFinite(fps) || fps <= 0) {
                throw new Error('mouth_track.json の fps が正しくありません: ' + data.fps);
            }
        }
        let unreadableFrames = 0;
        for (const frame of data.frames) {
            if (frame && frame.valid && !LipsyncEngine._isQuad(frame.quad)) unreadableFrames += 1;
        }
        return { data, unreadableFrames };
    }

    // 口の画像を読む。全部読めてから返す（途中で this の状態を書き換えない）
    async _loadMouthSprites(sources, labelOf = (key) => sources[key]) {
        const sprites = {};
        for (const [key, src] of Object.entries(sources)) {
            sprites[key] = await this._loadImageFromSrc(src, labelOf(key));
        }
        return sprites;
    }

    _loadImageFromSrc(src, label = src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error(`口の画像を読み込めません: ${label}`));
            img.src = src;
        });
    }

    // 読み込みが全部済んだ物を、まとめて使い始める
    _useLoaded(track, sprites, spriteUrls) {
        this.trackData = track.data;
        this.lastFrameIndex = null;
        this.mouthSprites = sprites;
        this.mouthSpriteUrls = spriteUrls;
        this.log('トラッキング: ' + this.trackData.frames.length + 'フレーム');
    }

    _onLoadComplete(autoStart = false, track = null) {
        let statusMsg = `読み込み完了: ${this.trackData.frames.length}フレーム, ${this._trackFps()}fps (${this.video.videoWidth}x${this.video.videoHeight})`;
        if (track && track.unreadableFrames > 0) {
            statusMsg += `（口の位置が読めないフレームが ${track.unreadableFrames} 個あります。そのフレームでは口を出しません）`;
        }
        // mouth_track.json と動画が合っていない時は、そのまま使うが、知らせる（口の位置がずれるため）
        const size = this._trackSize();
        const videoWidth = this.video.videoWidth;
        const videoHeight = this.video.videoHeight;
        if (size && videoWidth && videoHeight && (size.width !== videoWidth || size.height !== videoHeight)) {
            const ratio = size.width / size.height / (videoWidth / videoHeight);
            if (Math.abs(ratio - 1) > 0.01) {
                statusMsg += `（mouth_track.json は ${size.width}x${size.height} で、動画と縦横の比が違います。口の位置がずれることがあります）`;
            } else {
                this.log(`mouth_track.json の ${size.width}x${size.height} を、動画の大きさに合わせて使います`);
            }
        }
        // 動画の方が長いと、終わりの方は、フレームの番号が mouth_track.json の始めに戻ってしまう。
        // 1 フレームの違いは、書き出しの時に起きやすく（同梱のサンプルも、動画とトラックが 1 フレーム違う）、ずれも目立たないので知らせない
        const trackFrames = this.trackData.frames.length;
        const videoFrames = Math.round(this.video.duration * this._trackFps());
        if (Number.isFinite(videoFrames) && videoFrames > trackFrames + 1) {
            statusMsg += `（動画は ${videoFrames} フレームぶんの長さで、mouth_track.json の ${trackFrames} フレームより長いため、動画の終わりの ${videoFrames - trackFrames} フレームほどは、口の位置がずれます）`;
        }
        this.callbacks.onFileStatus?.('success', statusMsg);
        this.callbacks.onSectionsVisibility?.(true);

        this.setMouthState('closed', true);

        if (autoStart) {
            this.start();
        } else {
            this.renderPreview();
        }
    }

    cleanup() {
        // 読み込みの途中なら取り消す（その読み込みは、自分で作った物を片付けて抜ける）
        this.loadGeneration += 1;
        if (this._abortVideoWait) this._abortVideoWait();
        // 動画を外す前に、エラーの見張りも外す
        if (this._unwatchVideoErrors) this._unwatchVideoErrors();
        this.stop();
        if (this.videoUrl) {
            URL.revokeObjectURL(this.videoUrl);
            this.videoUrl = null;
        }
        for (const url of Object.values(this.mouthSpriteUrls)) {
            if (url) URL.revokeObjectURL(url);
        }
        this.mouthSpriteUrls = {};
        this.mouthSprites = {};
        this.activeSprite = null;
        // 読み込んだデータも外す（読み込みに失敗した後に、前のデータで「開始」できないように）
        this.trackData = null;
        this.lastFrameIndex = null;
        if (this.video) {
            this.video.removeAttribute('src');
            this.video.load();
        }
        if (this.mouthCtx && this.mouthCanvas) {
            this.mouthCtx.setTransform(1, 0, 0, 1, 0, 0);
            this.mouthCtx.clearRect(0, 0, this.mouthCanvas.width, this.mouthCanvas.height);
        }
    }

    // 使い終わった時に呼ぶ（ほかのアプリに組み込み、作り直す時など）。
    // cleanup() に加えて、window のリスナーと ResizeObserver も外す。destroy() の後は使えない
    destroy() {
        this.cleanup();
        window.removeEventListener('resize', this._onResize);
        window.removeEventListener('pagehide', this._onPageHide);
        if (this.resizeObserver) {
            this.resizeObserver.disconnect();
            this.resizeObserver = null;
        }
    }

    // AudioCaptureからデータを受け取るメソッド
    processAudioData(data) {
        if (!data) return;

        if (this.hqAudioEnabled) {
            this.processAudioDataHQ(data);
            return;
        }

        const audio = LipsyncEngine._audioLevels(data);
        const smoothing = 0.2;
        this.volume = this.volume * (1 - smoothing) + audio.rms * smoothing;
        this.smoothedHighRatio =
            this.smoothedHighRatio * (1 - smoothing) + audio.highRatio * smoothing;

        const thresholds = this.getVolumeThresholds();
        const meter = Math.min(1, this.volume / (thresholds.half * 1.8));
        this.callbacks.onVolumeChange?.(meter);

        const nextState = this.selectMouthState(
            this.volume,
            this.smoothedHighRatio,
            thresholds
        );
        this.setMouthState(nextState);
    }

    resetAudioStats() {
        this.volume = 0;
        this.envelope = 0;
        this.noiseFloor = 0.002;
        this.quietFloor = 0.002;
        this.levelPeak = 0.02;
        this.smoothedHighRatio = 0;
        this.callbacks.onVolumeChange?.(0);
        // 話している途中でマイクを止めても、口を開いたままにしない
        this.setMouthState('closed', true);
    }

    processAudioDataHQ(data) {
        const audio = LipsyncEngine._audioLevels(data || {});
        const ratioSmoothing = 0.25;
        this.smoothedHighRatio =
            this.smoothedHighRatio * (1 - ratioSmoothing) +
            audio.highRatio * ratioSmoothing;

        const rms = audio.rms;
        const sensitivity = this.sensitivity / 100;
        const attack = 0.35;
        const release = 0.6;
        const k = rms > this.envelope ? attack : release;
        this.envelope = this.envelope * (1 - k) + rms * k;

        if (!this.noiseFloor) {
            this.noiseFloor = this.envelope;
        }
        if (this.envelope < this.noiseFloor) {
            const fall = 0.25;
            this.noiseFloor = this.noiseFloor * (1 - fall) + this.envelope * fall;
        } else {
            const rise = 0.01;
            this.noiseFloor = this.noiseFloor * (1 - rise) + this.envelope * rise;
        }
        // 静かな時の音（部屋の雑音）の大きさ。下がる時は noiseFloor と同じく速く、上がる時は、ずっとゆっくり
        if (this.envelope < this.quietFloor) {
            const fall = 0.25;
            this.quietFloor = this.quietFloor * (1 - fall) + this.envelope * fall;
        } else {
            const rise = 0.002;
            this.quietFloor = this.quietFloor * (1 - rise) + this.envelope * rise;
        }

        const peakDecay = 0.985;
        this.levelPeak = Math.max(this.envelope, this.levelPeak * peakDecay);
        // 同じ大きさの声が続く時（のばした「あー」や、一定の値を渡す TTS）に、声の途中で口を閉じない。
        // 前は、noiseFloor が声の大きさまで上がって、感度 50・rms 0.15 で約 5 秒、小さい声（0.02）では約 2 秒で閉じていた（今は約 22 秒・約 5 秒）。
        // noiseFloor を、静かな時の音から、ピークまでの 4 割より上には上げない。話している間の noiseFloor は、それより低いので、
        // 話し声の口の動きは変わらない。そのかわり、背景の雑音が急に大きくなった時（扇風機をつけた時など）に、
        // 口が雑音で動く時間は延びる（感度 50 で約 2 秒から約 5 秒、感度 100 で約 4 秒から約 9 秒）
        // TODO: 要確認 - 4 割・0.002 は、計算（tests/lipsync_engine_checks.mjs）だけで決めた値。実際のマイクで、のばした声と、背景の雑音が増えた時を確かめて調整する
        const ceiling = this.quietFloor + (this.levelPeak - this.quietFloor) * 0.4;
        if (this.noiseFloor > ceiling) {
            this.noiseFloor = ceiling;
        }
        const minRange = 0.006;
        if (this.levelPeak < this.noiseFloor + minRange) {
            this.levelPeak = this.noiseFloor + minRange;
        }

        const gateMargin = 0.002 + (1 - sensitivity) * 0.008;
        const gateLevel = this.noiseFloor + gateMargin;
        if (this.envelope < gateLevel) {
            this.volume = 0;
            this.callbacks.onVolumeChange?.(0);
            this.setMouthState('closed');
            return;
        }

        const rawLevel =
            (this.envelope - this.noiseFloor) / (this.levelPeak - this.noiseFloor);
        const level = Math.max(0, Math.min(1, rawLevel));
        const gain = 0.6 + sensitivity * 0.8;
        const shaped = Math.min(1, Math.pow(level, 0.75) * gain);

        this.volume = shaped;
        this.callbacks.onVolumeChange?.(shaped);

        const thresholds = this.getVolumeThresholdsHQ();
        const nextState = this.selectMouthStateHQ(
            shaped,
            this.smoothedHighRatio,
            thresholds
        );
        this.setMouthState(nextState);
    }

    getVolumeThresholds() {
        const sensitivity = this.sensitivity / 100;
        const closed = 0.008 + (1 - sensitivity) * 0.018;
        const half = 0.02 + (1 - sensitivity) * 0.06;
        return { closed, half };
    }

    getVolumeThresholdsHQ() {
        const sensitivity = this.sensitivity / 100;
        const closed = 0.07 + (1 - sensitivity) * 0.08;
        const half = 0.22 + (1 - sensitivity) * 0.12;
        return { closed, half };
    }

    selectMouthState(volume, highRatio, thresholds) {
        if (volume < thresholds.closed) return 'closed';
        if (volume < thresholds.half) return this.mouthSprites.half ? 'half' : 'open';

        if (highRatio > 0.62 && this.mouthSprites.e) return 'e';
        if (highRatio < 0.38 && this.mouthSprites.u) return 'u';
        return 'open';
    }

    selectMouthStateHQ(level, highRatio, thresholds) {
        const hasHalf = !!this.mouthSprites.half;
        const hasE = !!this.mouthSprites.e;
        const hasU = !!this.mouthSprites.u;

        const closeTh = Math.max(0.02, thresholds.closed - 0.03);
        const halfDownTh = Math.max(closeTh + 0.02, thresholds.half - 0.02);

        let state = this.mouthState;
        if (state === 'e' || state === 'u') {
            state = 'open';
        }

        if (state === 'closed') {
            if (level >= thresholds.half) {
                state = 'open';
            } else if (level >= thresholds.closed && hasHalf) {
                state = 'half';
            } else if (level >= thresholds.closed) {
                state = 'open';
            } else {
                state = 'closed';
            }
        } else if (state === 'half') {
            if (level < closeTh) {
                state = 'closed';
            } else if (level >= thresholds.half) {
                state = 'open';
            } else {
                state = 'half';
            }
        } else {
            if (level < closeTh) {
                state = 'closed';
            } else if (level < halfDownTh && hasHalf) {
                state = 'half';
            } else {
                state = 'open';
            }
        }

        if (state === 'open') {
            if (highRatio > 0.62 && hasE) return 'e';
            if (highRatio < 0.38 && hasU) return 'u';
        }
        return state;
    }

    setMouthState(state, force = false) {
        const sprite =
            this.mouthSprites[state] ||
            this.mouthSprites.open ||
            this.mouthSprites.closed;
        if (!sprite) return;

        const now = performance.now();
        if (
            !force &&
            state !== this.mouthState &&
            now - this.lastMouthChange < this.mouthChangeMinMs
        ) {
            return;
        }

        if (force || state !== this.mouthState) {
            this.mouthState = state;
            this.activeSprite = sprite;
            this.lastMouthChange = now;
        }
    }

    renderPreview() {
        if (!this.video || !this.trackData) return;
        this.video.pause();
        this.video.currentTime = 0;
        clearTimeout(this.previewTimer);
        this.previewTimer = setTimeout(() => {
            this.previewTimer = null;
            this.renderFrame();
            this.log('プレビュー描画完了');
        }, 80);
    }

    async start() {
        if (!this.video || !this.trackData) {
            this.callbacks.onError?.('先にデータフォルダを選択してください');
            return;
        }
        // 再生中にもう一度呼ばれても、描画ループやタイマーを二重に作らない
        if (this.isRunning) return;

        this.isRunning = true;
        // stop() で進む番号。play() を待つ間に止められた・始め直された時は、この開始は何もせずに抜ける
        // （止めると、待っていた play() は AbortError になる。それを失敗として扱うと、始め直した再生を壊す）
        const startedLoopId = this.renderLoopId;
        const cancelled = () => !this.isRunning || startedLoopId !== this.renderLoopId;
        this.callbacks.onPlayStateChange?.(true);

        try {
            this.log('動画再生開始...');
            this.video.currentTime = 0;
            const playPromise = this.video.play();
            if (playPromise !== undefined) {
                await playPromise;
            }
            if (cancelled()) return;

            this.log(
                '再生中: paused=' +
                    this.video.paused +
                    ', readyState=' +
                    this.video.readyState +
                    ', size=' +
                    this.video.videoWidth +
                    'x' +
                    this.video.videoHeight
            );

            this.statusInterval = setInterval(() => {
                if (this.video && this.isRunning) {
                    this.log(
                        'time=' +
                            this.video.currentTime.toFixed(2) +
                            's, mouth=' +
                            this.mouthState +
                            ', vol=' +
                            this.volume.toFixed(3)
                    );
                }
            }, 500);

            this.startRenderLoop();
        } catch (err) {
            // 止められた時（待っていた play() が AbortError になる）は、知らせない
            if (cancelled()) return;
            // 再生できなかった。「開始」を押せる状態に戻して、知らせる
            this.isRunning = false;
            this.callbacks.onPlayStateChange?.(false);
            this.log('再生エラー: ' + err.message);
            console.error('動画再生エラー:', err);
            this.callbacks.onError?.(LipsyncEngine._playErrorMessage(err));
        }
    }

    stop() {
        this.isRunning = false;
        this.callbacks.onPlayStateChange?.(false);

        if (this.video) {
            this.video.pause();
        }
        if (this.previewTimer) {
            clearTimeout(this.previewTimer);
            this.previewTimer = null;
        }
        // 動いている描画ループを無効にする（requestVideoFrameCallback の分は取り消せないため）
        this.renderLoopId += 1;
        if (this.animationId) {
            cancelAnimationFrame(this.animationId);
            this.animationId = null;
        }
        if (this.statusInterval) {
            clearInterval(this.statusInterval);
            this.statusInterval = null;
        }
    }

    startRenderLoop() {
        if (!this.isRunning) return;

        // この呼び出しのループだけを生かす。stop() のあとすぐ start() しても、古いループは止まる
        this.renderLoopId += 1;
        const loopId = this.renderLoopId;
        const alive = () => this.isRunning && loopId === this.renderLoopId;
        // 1 つのフレームの描画で例外が出ても、ループは止めない（知らせは 1 回だけ）
        let reported = false;
        const draw = (mediaTime) => {
            try {
                this.renderFrame(mediaTime);
            } catch (err) {
                if (!reported) {
                    reported = true;
                    console.error('口の描画エラー:', err);
                    this.log('描画エラー: ' + err.message);
                }
            }
        };

        if (this.video.requestVideoFrameCallback) {
            // metadata.mediaTime は、これから画面に出るフレームの時刻
            const onFrame = (now, metadata) => {
                if (!alive()) return;
                draw(metadata ? metadata.mediaTime : undefined);
                this.video.requestVideoFrameCallback(onFrame);
            };
            this.video.requestVideoFrameCallback(onFrame);
        } else {
            const loop = () => {
                if (!alive()) return;
                draw();
                this.animationId = requestAnimationFrame(loop);
            };
            loop();
        }
    }

    // mouth_track.json の fps（無い・正しくない時は 30）
    _trackFps() {
        const fps = Number(this.trackData && this.trackData.fps);
        return Number.isFinite(fps) && fps > 0 ? fps : 30;
    }

    // mouth_track.json の座標の大きさ（口の位置を調べた動画の大きさ）。width・height が無い・正しくない時は null
    _trackSize() {
        const width = Number(this.trackData && this.trackData.width);
        const height = Number(this.trackData && this.trackData.height);
        const valid = (n) => Number.isFinite(n) && n > 0;
        return valid(width) && valid(height) ? { width, height } : null;
    }

    // mouth_track.json の座標を、読み込んだ動画の大きさに合わせる倍率。本体（MotionPNGTuber）と同じく、
    // 横と縦を別々に伸び縮みさせる（動画だけを縮めて書き出した時も、口がずれない。前は、座標をそのまま使ってずれていた）。
    // width・height が無い時は、そのまま使う（前と同じ）
    _trackScale() {
        const size = this._trackSize();
        const videoWidth = this.video ? this.video.videoWidth : 0;
        const videoHeight = this.video ? this.video.videoHeight : 0;
        if (!size || !videoWidth || !videoHeight) return { x: 1, y: 1 };
        return { x: videoWidth / size.width, y: videoHeight / size.height };
    }

    // 時刻（秒）から、mouth_track.json のフレームの番号を出す。
    // フレームのちょうど始まりの時刻でも、計算の誤差で 1 つ前の番号にならないように、少しだけ足す
    _frameIndexAt(time, totalFrames) {
        const index = Math.floor(time * this._trackFps() + 1e-3);
        return ((index % totalFrames) + totalFrames) % totalFrames;
    }

    // mediaTime: requestVideoFrameCallback から呼ばれた時の、これから画面に出るフレームの時刻。
    // それで口の位置を選ぶ（video.currentTime は、画面に出るフレームより前のことがあり、口が 1 フレーム遅れていた）。
    // 無い時（プレビューや requestAnimationFrame の時）は currentTime を使う
    renderFrame(mediaTime) {
        const video = this.video;
        const data = this.trackData;

        if (!video || video.readyState < 2 || !data || !Array.isArray(data.frames)) return;

        const totalFrames = data.frames.length;
        if (!totalFrames) return;

        const time = Number.isFinite(mediaTime) ? mediaTime : video.currentTime;
        const frameIndex = this._frameIndexAt(time, totalFrames);
        this.lastFrameIndex = frameIndex;
        this.updateMouthTransform(frameIndex);
    }

    handleResize() {
        if (!this.trackData || !Array.isArray(this.trackData.frames) || !this.video || this.video.readyState < 2) return;
        const totalFrames = this.trackData.frames.length;
        if (!totalFrames) return;

        const frameIndex =
            this.lastFrameIndex !== null
                ? this.lastFrameIndex
                : this._frameIndexAt(this.video.currentTime, totalFrames);
        this.updateMouthTransform(frameIndex);
    }

    updateMouthTransform(frameIndex) {
        const data = this.trackData;
        if (!data || !Array.isArray(data.frames) || data.frames.length === 0) return;
        if (!this.mouthCtx || !this.mouthCanvas) return;

        const frame = data.frames[frameIndex];
        const ctx = this.mouthCtx;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.mouthCanvas.width, this.mouthCanvas.height);
        // 口の位置（4 つの点）が読めないフレームでは、口を出さない
        if (!frame || !frame.valid || !LipsyncEngine._isQuad(frame.quad)) return;

        const sprite =
            this.activeSprite ||
            this.mouthSprites.open ||
            this.mouthSprites.closed;
        if (!sprite) return;

        const quad = frame.quad
            .slice(0, 4)
            .map((pt) => [LipsyncEngine._coord(pt[0]), LipsyncEngine._coord(pt[1])]);
        // キャリブレーションは mouth_track.json の座標で決めた値なので、当ててから、動画の大きさに合わせる
        const scale = this._trackScale();
        const adjustedQuad = this.applyCalibrationToQuad(quad, data).map(([x, y]) => [x * scale.x, y * scale.y]);
        this.drawWarpedSprite(sprite, adjustedQuad);
    }

    applyCalibrationToQuad(quad, data) {
        const applyCalib = data.calibrationApplied === true;
        if (!applyCalib) {
            return quad.map((pt) => [pt[0], pt[1]]);
        }

        // calibration が欠けていても落ちないように、読めない値は「ずらさない」値にする
        const calib = data.calibration && typeof data.calibration === 'object' ? data.calibration : {};
        const offset = Array.isArray(calib.offset) ? calib.offset : [];
        const value = (v, fallback) => {
            const n = LipsyncEngine._coord(v);
            return Number.isFinite(n) ? n : fallback;
        };
        const offsetX = value(offset[0], 0);
        const offsetY = value(offset[1], 0);
        const scale = value(calib.scale, 1) || 1;
        const rotation = (value(calib.rotation, 0) * Math.PI) / 180;

        let cx = 0;
        let cy = 0;
        for (const [x, y] of quad) {
            cx += x;
            cy += y;
        }
        cx /= quad.length;
        cy /= quad.length;

        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);

        return quad.map(([x, y]) => {
            const dx = (x - cx) * scale;
            const dy = (y - cy) * scale;
            const rx = dx * cos - dy * sin + cx + offsetX;
            const ry = dx * sin + dy * cos + cy + offsetY;
            return [rx, ry];
        });
    }

    drawWarpedSprite(sprite, quad) {
        if (!this.mouthCtx) return;
        const sw = sprite.naturalWidth || sprite.width;
        const sh = sprite.naturalHeight || sprite.height;
        if (!sw || !sh) return;

        const s0 = [0, 0];
        const s1 = [sw, 0];
        const s2 = [sw, sh];
        const s3 = [0, sh];

        const q0 = quad[0];
        const q1 = quad[1];
        const q2 = quad[2];
        const q3 = quad[3];

        this.drawTriangle(sprite, s0, s1, s2, q0, q1, q2);
        this.drawTriangle(sprite, s0, s2, s3, q0, q2, q3);
    }

    drawTriangle(image, s0, s1, s2, d0, d1, d2) {
        if (!this.mouthCtx) return;
        const ctx = this.mouthCtx;
        ctx.save();
        // 途中で例外が出ても、save() した状態は必ず戻す（戻さないと、描くたびに積もる）
        try {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.beginPath();
            ctx.moveTo(d0[0], d0[1]);
            ctx.lineTo(d1[0], d1[1]);
            ctx.lineTo(d2[0], d2[1]);
            ctx.closePath();
            ctx.clip();

            const mat = this.computeAffine(s0, s1, s2, d0, d1, d2);
            if (!mat) return;
            ctx.setTransform(mat.a, mat.b, mat.c, mat.d, mat.e, mat.f);
            ctx.drawImage(image, 0, 0);
        } finally {
            ctx.restore();
        }
    }

    computeAffine(s0, s1, s2, d0, d1, d2) {
        const sx0 = s0[0];
        const sy0 = s0[1];
        const sx1 = s1[0];
        const sy1 = s1[1];
        const sx2 = s2[0];
        const sy2 = s2[1];

        const dx0 = d0[0];
        const dy0 = d0[1];
        const dx1 = d1[0];
        const dy1 = d1[1];
        const dx2 = d2[0];
        const dy2 = d2[1];

        const denom = sx0 * (sy1 - sy2) + sx1 * (sy2 - sy0) + sx2 * (sy0 - sy1);
        if (denom === 0) return null;

        const a = (dx0 * (sy1 - sy2) + dx1 * (sy2 - sy0) + dx2 * (sy0 - sy1)) / denom;
        const b = (dy0 * (sy1 - sy2) + dy1 * (sy2 - sy0) + dy2 * (sy0 - sy1)) / denom;
        const c = (dx0 * (sx2 - sx1) + dx1 * (sx0 - sx2) + dx2 * (sx1 - sx0)) / denom;
        const d = (dy0 * (sx2 - sx1) + dy1 * (sx0 - sx2) + dy2 * (sx1 - sx0)) / denom;
        const e =
            (dx0 * (sx1 * sy2 - sx2 * sy1) +
                dx1 * (sx2 * sy0 - sx0 * sy2) +
                dx2 * (sx0 * sy1 - sx1 * sy0)) /
            denom;
        const f =
            (dy0 * (sx1 * sy2 - sx2 * sy1) +
                dy1 * (sx2 * sy0 - sx0 * sy2) +
                dy2 * (sx0 * sy1 - sx1 * sy0)) /
            denom;

        return { a, b, c, d, e, f };
    }

    // 座標などの数を読む。数と、数を表す文字列だけを読む（null・true などは読めない値にする）
    static _coord(value) {
        if (typeof value === 'number') return value;
        if (typeof value === 'string' && value.trim() !== '') return Number(value);
        return NaN;
    }

    // 口の位置（quad）が、数の座標を持つ 4 つの点か
    static _isQuad(quad) {
        if (!Array.isArray(quad) || quad.length < 4) return false;
        for (let i = 0; i < 4; i += 1) {
            const pt = quad[i];
            if (
                !Array.isArray(pt) ||
                !Number.isFinite(LipsyncEngine._coord(pt[0])) ||
                !Number.isFinite(LipsyncEngine._coord(pt[1]))
            ) {
                return false;
            }
        }
        return true;
    }

    // 外から渡された音のデータを数にそろえる。数でない値（NaN など）と負の値は 0 にする。
    // high・low を渡さなかった時（TTS などで rms だけを渡した時）は、高い音の割合を真ん中（0.5）にする
    static _audioLevels(data) {
        const level = (value) => {
            const n = Number(value);
            return Number.isFinite(n) && n > 0 ? n : 0;
        };
        const rms = level(data.rms);
        const high = level(data.high);
        const low = level(data.low);
        const hasBands = data.high !== undefined || data.low !== undefined;
        const highRatio = hasBands ? high / (low + high + 1e-6) : 0.5;
        return { rms, high, low, highRatio };
    }

    // 口の画像の組を選ぶ。folders は、口の画像を置いたフォルダごとの { folder, files: { closed, open, … } }。
    // 本体（MotionPNGTuber）と同じく、open.png のあるフォルダを 1 組と数える: mouth/ の直下の 1 組（名前は Default）と、
    // 「感情ごとの口」の、mouth/ の下のフォルダごとの組（mouth/Happy/・mouth/Sad/ など。名前はフォルダの名前）。
    // open.png の無いフォルダ（控えなど）と、mouth/ の 2 段以上下のフォルダは、組にしない（本体と同じ）。
    // Player は感情を切り替えないので、ふだんの顔の組を使う（本体の pick_mouth_set_for_label(…, "neutral") と同じ選び方:
    // 名前が neutral・default・通常 などの組 → 名前にそれを含む組 → 名前順で最初の組）。
    // 前は、ファイルの並びで最後に見つかった画像を使い、組の違う画像が混ざることもあった。
    // 別々の mouth/ フォルダに組がある時（キャラクターのフォルダの親を選んだ時など）は選ばず、conflicts で返す
    static _pickMouthSprites(folders) {
        // 口の画像を使える場所: mouth という名前のフォルダ（無ければ、open_mouth のように mouth で終わる名前のフォルダ。
        // mouth/ を含む場所の画像だけを集めているので、どちらかは必ずある）と、その直下のフォルダ（mouth/Happy/ など）。
        // それより深いフォルダ（mouth/Happy/v1/ など）は、本体と同じく見ない（組が 1 つも無い時も、画像を集めない）
        const places = [];
        for (const entry of folders) {
            const parts = entry.folder.split('/');
            const lower = parts.map((part) => part.toLowerCase());
            let at = lower.lastIndexOf('mouth');
            const exact = at !== -1;
            if (!exact) at = lower.map((part) => part.endsWith('mouth')).lastIndexOf(true);
            const label = parts.slice(at).join('/'); // 知らせに書く名前（mouth・mouth/Happy など）
            if (at === parts.length - 1) {
                places.push({ ...entry, root: lower.join('/'), name: 'Default', direct: true, exact, label });
            } else if (at === parts.length - 2) {
                places.push({ ...entry, root: lower.slice(0, -1).join('/'), name: parts[at + 1], direct: false, exact, label });
            }
        }
        // mouth という名前のフォルダがあれば、それだけを使う（本体が見るのは mouth/ だけで、backup_mouth/ などは見ない）
        const preferExact = (list) => (list.some((place) => place.exact) ? list.filter((place) => place.exact) : list);
        const sets = places.filter((place) => place.files.open);
        if (sets.length === 0) {
            // 組が無い（使える場所に open.png が無い）。足りない物を知らせるために、使える場所で見つかった画像を返す
            const files = {};
            for (const place of preferExact(places)) {
                for (const [key, file] of Object.entries(place.files)) {
                    if (!files[key]) files[key] = file;
                }
            }
            return { files, conflicts: [] };
        }

        const usable = preferExact(sets);
        const openByRoot = new Map();
        for (const set of usable) {
            if (!openByRoot.has(set.root)) openByRoot.set(set.root, set.files.open);
        }
        if (openByRoot.size > 1) return { files: {}, conflicts: [[...openByRoot.values()]] };

        const wants = ['neutral', 'default', 'normal', '通常', '平常', '無感情', 'ニュートラル'];
        const normalize = (text) => text.toLowerCase().replace(/\s+/g, '');
        usable.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        let chosen = null;
        for (const want of wants) {
            const hits = usable.filter((set) => normalize(set.name) === want);
            // 同じ名前なら、本体と同じく、mouth/ の直下より、その名前のフォルダ（mouth/Default/）を使う
            chosen = hits.find((set) => !set.direct) || hits[0] || null;
            if (chosen) break;
        }
        if (!chosen) {
            chosen = usable.find((set) => wants.some((want) => normalize(set.name).includes(want))) || usable[0];
        }
        return { files: chosen.files, conflicts: [], folder: chosen.folder, label: chosen.label };
    }

    // 動画のエラーの理由。error イベント自体には理由が入らない。理由は video.error にある
    static _videoErrorDetail(video) {
        const error = video && video.error;
        if (!error) return 'unknown';
        return error.message || 'code ' + error.code;
    }

    static _playErrorMessage(err) {
        const detail = err && err.message ? err.message : String(err);
        if (err && err.name === 'NotAllowedError') {
            return '動画の再生がブラウザに止められました。もう一度「開始」を押してください（' + detail + '）';
        }
        if (err && err.name === 'NotSupportedError') {
            return '動画を再生できません。データフォルダを選び直してください（' + detail + '）';
        }
        return '動画の再生に失敗しました（' + detail + '）';
    }
}
