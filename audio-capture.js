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
    }

    setHQAudioEnabled(enabled) {
        this.hqAudioEnabled = enabled;
    }

    // マイクの一覧を知らせる（onDevicesLoaded）。許可の画面は出さない:
    // 許可がまだの時は、ブラウザがマイクの名前を教えないので、「既定のマイク」だけになる。
    // 「マイクを開始」で許可された後に、名前の付いた一覧を知らせ直す。
    // requestPermission: true の時は、前のように、先に許可を求めてから一覧を出す
    async loadDevices({ requestPermission = false } = {}) {
        const mediaDevices = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
        if (!mediaDevices || typeof mediaDevices.enumerateDevices !== 'function') {
            this.callbacks.onDevicesLoaded?.([], null);
            return;
        }
        try {
            if (requestPermission) {
                const stream = await mediaDevices.getUserMedia({ audio: true });
                stream.getTracks().forEach((t) => t.stop());
            }

            const devices = await mediaDevices.enumerateDevices();
            const audioInputs = devices.filter((d) => d.kind === 'audioinput');

            let deviceList = audioInputs.map((device, i) => ({
                deviceId: device.deviceId,
                label: device.label || `マイク ${i + 1}`
            }));
            if (deviceList.length > 0 && deviceList.every((d) => !d.deviceId)) {
                deviceList = [{ deviceId: '', label: '既定のマイク（許可の後に一覧が出ます）' }];
            }
            this.callbacks.onDevicesLoaded?.(deviceList, this.activeDeviceId());
        } catch (err) {
            console.error('マイクの一覧を取れません:', err);
            this.callbacks.onDevicesLoaded?.([], null);
        }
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
                    console.warn('マイクが切れました（抜けたか、許可が取り消されました）');
                    this.stop();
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
