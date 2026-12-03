/**
 * AudioCapture - マイク入力と音量解析を担当
 */
class AudioCapture {
    // 音量解析の AudioWorklet（audio-worklet.js）の URL。
    // audio-capture.js と同じ場所の物を使う（addModule() は相対パスをページの場所から探すため、
    // ほかの場所のページに組み込むと見つからなかった）。別の場所に置く時は、start() の前にここを書き換える
    static workletUrl = (() => {
        try {
            const script = typeof document !== 'undefined' ? document.currentScript : null;
            if (script && script.src) return new URL('audio-worklet.js', script.src).href;
        } catch {
            // 下の既定の値を使う
        }
        return 'audio-worklet.js';
    })();

    /**
     * @param {Object} callbacks
     * @param {Function} callbacks.onVolumeData - 音量データ受信時 (data: {rms, high, low})
     * @param {Function} callbacks.onStateChange - 状態変更時 (isRunning: boolean)
     * @param {Function} callbacks.onDevicesLoaded - デバイス一覧取得時 (devices: Array, activeDeviceId: string|null)
     * @param {Function} callbacks.onError - エラー発生時 (message: string)
     * @param {Function} [callbacks.onDisconnect] - 使っていたマイクが切れた時（抜けた・許可が取り消された）。
     *     onStateChange(false) の後に呼ぶ (message: string)。自分で止めた時（stop()）は呼ばない
     */
    constructor(callbacks = {}) {
        this.callbacks = callbacks;

        // 音声関連
        this.audioContext = null;
        this.micStream = null;
        this.workletNode = null;
        this.gainNode = null;

        // 開始の途中（マイクの許可待ちなど）かどうかと、開始の世代。
        // stop() で世代を進めると、途中の開始は自分で取ったマイクを片付けて抜ける。
        this.starting = false;
        this.startGeneration = 0;

        // 設定
        this.hqAudioEnabled = false;

        // マイクの一覧。抜き差し（devicechange）の見張り { mediaDevices, listener } と、
        // 一覧の取り直しの世代（古い一覧を、後から知らせないため）
        this.deviceWatch = null;
        this.devicesGeneration = 0;
    }

    setHQAudioEnabled(enabled) {
        this.hqAudioEnabled = enabled;
    }

    // マイクの一覧を知らせる（onDevicesLoaded）。許可の画面は出さない:
    // 許可がまだの時は、ブラウザがマイクの名前を教えないので、「既定のマイク」だけになる。
    // 「マイクを開始」で許可された後に、名前の付いた一覧を知らせ直す。
    // requestPermission: true の時は、前のように、先に許可を求めてから一覧を出す。
    // 一度呼ぶと、マイクの抜き差しでも一覧を知らせ直す（destroy() で止める）
    async loadDevices({ requestPermission = false } = {}) {
        const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') {
            this.callbacks.onDevicesLoaded?.([], null);
            return;
        }
        this.watchDeviceChanges(mediaDevices);
        // 抜き差しが続くと、取り直しが重なる。後から始めた物だけを知らせる
        const generation = ++this.devicesGeneration;
        try {
            if (requestPermission) {
                const stream = await mediaDevices.getUserMedia({ audio: true });
                stream.getTracks().forEach((t) => t.stop());
            }

            const devices = await mediaDevices.enumerateDevices();
            if (generation !== this.devicesGeneration) return;
            const audioInputs = devices.filter((d) => d.kind === 'audioinput');

            let deviceList = audioInputs.map((device, i) => ({
                deviceId: device.deviceId,
                label: device.label || `マイク ${i + 1}`
            }));
            if (deviceList.length > 0 && deviceList.every((d) => !d.deviceId)) {
                deviceList = [{ deviceId: '', label: '既定のマイク（許可の後に一覧が出ます）' }];
            } else if (deviceList.length > 0 && !deviceList.some((d) => d.deviceId === 'default')) {
                // 「既定」の項目が無いブラウザでも（Chrome にはある）、既定のマイクを選べるようにする。
                // 選んでいたマイクを抜いた時に、ほかのマイクで始め直せるように
                deviceList.unshift({ deviceId: '', label: '既定のマイク' });
            }
            this.callbacks.onDevicesLoaded?.(deviceList, this.activeDeviceId());
        } catch (err) {
            if (generation !== this.devicesGeneration) return;
            console.error('マイクの一覧を取れません:', err);
            this.callbacks.onDevicesLoaded?.([], null);
        }
    }

    // マイクを抜き差しした時に、一覧を知らせ直す（ブラウザは、マイクの使用を許可したページにだけ知らせる）。
    // 前は、ページを開いた時と、マイクを始めた時にしか一覧を作らず、抜いたマイクが一覧に残り、
    // つなぎ替えたマイクは一覧に出なかった（選び直せず、ページを開き直すしかなかった）
    watchDeviceChanges(mediaDevices) {
        if (this.deviceWatch || typeof mediaDevices.addEventListener !== 'function') return;
        const listener = () => this.loadDevices();
        mediaDevices.addEventListener('devicechange', listener);
        this.deviceWatch = { mediaDevices, listener };
    }

    // 使い終わった時に呼ぶ（ほかのアプリに組み込み、作り直す時など）。
    // マイクを止め、抜き差しの見張りも外す。destroy() の後は使えない
    destroy() {
        this.stop();
        if (this.deviceWatch) {
            this.deviceWatch.mediaDevices.removeEventListener('devicechange', this.deviceWatch.listener);
            this.deviceWatch = null;
        }
        // 一覧の取り直しの途中なら、その結果も知らせない
        this.devicesGeneration += 1;
    }

    // 使っているマイクの deviceId（使っていない時は null）
    activeDeviceId() {
        const track = this.micStream ? this.micStream.getTracks()[0] : null;
        const settings = track && typeof track.getSettings === 'function' ? track.getSettings() : null;
        return (settings && settings.deviceId) || null;
    }

    async start(deviceId = null) {
        // 動いている間と、始めている途中は、もう一度始めない
        // （許可を待つ間に押し直すと 2 本目のマイクを取り、1 本目が止められなくなっていた）
        if (this.micStream || this.starting) return;

        // マイクを使えない開き方（file:// や、安全でない http）なら、許可を求める前に、分かる言葉で知らせる
        const problem = AudioCapture.environmentProblem();
        if (problem) {
            this.callbacks.onStateChange?.(false);
            this.callbacks.onError?.(problem);
            return;
        }

        this.starting = true;
        const generation = ++this.startGeneration;
        const cancelled = () => generation !== this.startGeneration;

        // 始め終わるまでは、この開始が取った物として手元に持つ（止められた時に、これだけを片付ける）
        let stream = null;
        let audioContext = null;
        let workletNode = null;
        let gainNode = null;
        const release = () => this.releaseResources({ stream, audioContext, workletNode, gainNode });

        try {
            const audio = {};
            if (deviceId) {
                audio.deviceId = { exact: deviceId };
            }
            if (this.hqAudioEnabled) {
                // 素の値は「できれば」の指定（ideal）なので、マイクが対応していなくても、失敗の原因にはならない。
                // そのため、HQ を外して取り直すことはしない（前は、許可を断った時にも取り直していて、
                // 許可の画面がもう一度出ていた）
                audio.echoCancellation = false;
                audio.noiseSuppression = false;
                audio.autoGainControl = false;
            }
            stream = await navigator.mediaDevices.getUserMedia({ audio });
            if (cancelled()) {
                release();
                return;
            }

            audioContext = new (window.AudioContext || window.webkitAudioContext)();
            if (!audioContext.audioWorklet) {
                throw new Error('AudioWorklet未対応のブラウザです');
            }

            try {
                await audioContext.audioWorklet.addModule(AudioCapture.workletUrl);
            } catch (err) {
                throw new Error(
                    '音量の解析に使う audio-worklet.js を読み込めません（' + AudioCapture.workletUrl + '）: ' + err.message
                );
            }
            if (cancelled()) {
                release();
                return;
            }
            await audioContext.resume();
            if (cancelled()) {
                release();
                return;
            }

            const source = audioContext.createMediaStreamSource(stream);
            workletNode = new AudioWorkletNode(audioContext, 'volume-analyzer');
            workletNode.port.onmessage = (event) => {
                this.callbacks.onVolumeData?.(event.data);
            };

            gainNode = audioContext.createGain();
            gainNode.gain.value = 0;

            source.connect(workletNode);
            workletNode.connect(gainNode).connect(audioContext.destination);

            // 準備を待つ間（addModule・resume）にマイクが抜けていたら、ended はもう来ないので、ここで見る。
            // ここから下のリスナーを付けるまでは待たない（その間に ended が来ることはない）
            if (stream.getTracks().some((track) => track.readyState === 'ended')) {
                throw Object.assign(new Error('マイクが切れました（始めている途中に、抜けたか、許可が取り消されました）'), {
                    name: 'TrackEndedError'
                });
            }

            this.micStream = stream;
            this.audioContext = audioContext;
            this.workletNode = workletNode;
            this.gainNode = gainNode;
            this.starting = false;

            // マイクが抜けた・許可が取り消された時は、止めて「マイクを開始」に戻す
            const started = stream;
            for (const track of started.getTracks()) {
                track.addEventListener?.('ended', () => {
                    if (this.micStream !== started) return;
                    const message = 'マイクが切れました（抜けたか、許可が取り消されました）。マイクを確かめて「マイクを開始」を押してください';
                    console.warn(message);
                    this.stop();
                    // 知らせる（前は「マイクを開始」に戻るだけで、なぜ止まったかが分からなかった）。
                    // onError ではなく別にする（ページでは onError は alert で、配信の画面に出て、ページも止まるため）
                    this.callbacks.onDisconnect?.(message);
                    // 抜けたマイクを一覧から外す（抜き差しの知らせが来ないブラウザでも）
                    this.loadDevices();
                });
            }
            this.callbacks.onStateChange?.(true);

            // 許可された後なら、名前の付いたマイクの一覧と、使っているマイクを知らせられる
            this.loadDevices();
        } catch (err) {
            release();
            // 止められた後の失敗は知らせない（止めた側が、もう画面を戻している）
            if (cancelled()) return;
            console.error('マイク開始エラー:', err);
            this.starting = false;
            this.callbacks.onStateChange?.(false);
            // 選んだマイクが抜けていた時などに、一覧を今の物にする（「一覧から選び直してください」と知らせるので）
            this.loadDevices();
            this.callbacks.onError?.(AudioCapture.describeError(err));
        }
    }

    stop() {
        // 始めている途中なら取り消す（途中の開始は、自分で取ったマイクを片付けて抜ける）
        this.startGeneration += 1;
        this.starting = false;

        this.releaseResources({
            stream: this.micStream,
            audioContext: this.audioContext,
            workletNode: this.workletNode,
            gainNode: this.gainNode,
        });
        this.workletNode = null;
        this.gainNode = null;
        this.micStream = null;
        this.audioContext = null;

        this.callbacks.onStateChange?.(false);
    }

    releaseResources({ stream, audioContext, workletNode, gainNode }) {
        if (workletNode) {
            try {
                workletNode.port.onmessage = null;
            } catch {
                // ignore
            }
            try {
                workletNode.disconnect();
            } catch {
                // ignore
            }
        }

        if (gainNode) {
            try {
                gainNode.disconnect();
            } catch {
                // ignore
            }
        }

        if (stream) {
            stream.getTracks().forEach((t) => t.stop());
        }

        if (audioContext) {
            audioContext.close().catch(() => {});
        }
    }

    isRunning() {
        return this.micStream !== null;
    }

    // マイクを使えない開き方なら、その理由（使えるなら null）
    static environmentProblem() {
        if (typeof location !== 'undefined' && location.protocol === 'file:') {
            return 'ファイルを直接開いた（file://）ページでは、マイクを使えません。README の手順でサーバーを起動し、アドレス欄に localhost:8000 と入れて開いてください';
        }
        const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        const insecure = typeof window !== 'undefined' && window.isSecureContext === false;
        if (insecure || !mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
            return 'このページの開き方では、マイクを使えません（ブラウザが安全な接続と見なしていません）。README の手順で、この PC の中から（アドレス欄に localhost:8000 と入れて）開いてください';
        }
        return null;
    }

    // マイクを始められなかった理由を、分かる言葉にする
    static describeError(err) {
        const reasons = {
            NotAllowedError: 'マイクの使用が許可されていません。アドレスバーの左のアイコン（サイトの設定）から、マイクを許可してください',
            SecurityError: 'マイクの使用が許可されていません。アドレスバーの左のアイコン（サイトの設定）から、マイクを許可してください',
            NotFoundError: 'マイクが見つかりません。マイクがつながっているか確かめてください',
            NotReadableError: 'マイクを使えません。ほかのアプリがマイクを使っていないか確かめてください',
            OverconstrainedError: '選んだマイクが見つかりません（抜けた可能性があります）。一覧から選び直してください',
        };
        const name = err && err.name;
        const message = err && err.message ? err.message : '';
        const reason = Object.prototype.hasOwnProperty.call(reasons, name) ? reasons[name] : '';
        if (reason) {
            return 'マイクの開始に失敗しました: ' + reason + '（' + [name, message].filter(Boolean).join(': ') + '）';
        }
        return 'マイクの開始に失敗しました: ' + (message || String(err));
    }
}
