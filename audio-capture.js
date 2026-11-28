/**
 * AudioCapture - マイク入力と音量解析を担当
 */
class AudioCapture {
    /**
     * @param {Object} callbacks
     * @param {Function} callbacks.onVolumeData - 音量データ受信時 (data: {rms, high, low})
     * @param {Function} callbacks.onStateChange - 状態変更時 (isRunning: boolean)
     * @param {Function} callbacks.onDevicesLoaded - デバイス一覧取得時 (devices: Array)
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

    async loadDevices() {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            stream.getTracks().forEach((t) => t.stop());

            const devices = await navigator.mediaDevices.enumerateDevices();
            const audioInputs = devices.filter((d) => d.kind === 'audioinput');

            const deviceList = audioInputs.map((device, i) => ({
                deviceId: device.deviceId,
                label: device.label || `マイク ${i + 1}`
            }));
            this.callbacks.onDevicesLoaded?.(deviceList);
        } catch (err) {
            console.error('マイクアクセスエラー:', err);
        }
    }

    async start(deviceId = null) {
        // 動いている間と、始めている途中は、もう一度始めない
        // （許可を待つ間に押し直すと 2 本目のマイクを取り、1 本目が止められなくなっていた）
        if (this.micStream || this.starting) return;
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
            const baseAudio = {};
            if (deviceId) {
                baseAudio.deviceId = { exact: deviceId };
            }
            let audioConstraints = { ...baseAudio };
            if (this.hqAudioEnabled) {
                audioConstraints.echoCancellation = false;
                audioConstraints.noiseSuppression = false;
                audioConstraints.autoGainControl = false;
            }
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    audio: audioConstraints,
                });
            } catch (err) {
                if (this.hqAudioEnabled && !cancelled()) {
                    console.warn(
                        'HQ Audio constraints failed, fallback to default:',
                        err
                    );
                    stream = await navigator.mediaDevices.getUserMedia({
                        audio: baseAudio,
                    });
                } else {
                    throw err;
                }
            }
            if (cancelled()) {
                release();
                return;
            }

            audioContext = new (window.AudioContext || window.webkitAudioContext)();
            if (!audioContext.audioWorklet) {
                throw new Error('AudioWorklet未対応のブラウザです');
            }

            await audioContext.audioWorklet.addModule('audio-worklet.js');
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

            this.micStream = stream;
            this.audioContext = audioContext;
            this.workletNode = workletNode;
            this.gainNode = gainNode;
            this.starting = false;
            this.callbacks.onStateChange?.(true);

        } catch (err) {
            release();
            // 止められた後の失敗は知らせない（止めた側が、もう画面を戻している）
            if (cancelled()) return;
            console.error('マイク開始エラー:', err);
            this.starting = false;
            this.callbacks.onStateChange?.(false);
            this.callbacks.onError?.('マイクの開始に失敗しました: ' + err.message);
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
}
