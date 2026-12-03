// 音の大きさ（rms）と、低い音・高い音の強さ（low・high。700Hz で分ける）を、1 秒に 60 回ほど知らせる。
// ステレオなどの入力は、チャンネルごとに調べて、いちばん大きい音のチャンネルの値を知らせる。
// 前は 1 つ目（左）のチャンネルしか見ておらず、マイクを右（オーディオインターフェースの 2 番の入力など）に
// つないでいると、音が来ていても 0 になり、口が動かなかった。HQ Audio で音声処理を切ると、
// ブラウザは機器のチャンネル数のまま（ステレオの機器なら 2 チャンネルで）渡してくる。
// 左右を平均して 1 チャンネルにする方法もあるが、それだと、今は動いている「左だけに音」の入力が半分の大きさになるため、使わない。
// モノラルの入力では、前と同じ値になる（足す順番も同じ）
class VolumeAnalyzerProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.channels = []; // チャンネルごとの { lowState, rmsSum, lowEnergy, highEnergy }
        this.sampleCount = 0;
        this.reportSamples = Math.max(1, Math.floor(sampleRate / 60));
        this.lowAlpha = 1 - Math.exp((-2 * Math.PI * 700) / sampleRate);
    }

    channelState(index) {
        if (!this.channels[index]) {
            this.channels[index] = { lowState: 0, rmsSum: 0, lowEnergy: 0, highEnergy: 0 };
        }
        return this.channels[index];
    }

    process(inputs) {
        const input = inputs[0];
        if (!input || input.length === 0) return true;

        const length = input[0].length;
        let start = 0;
        while (start < length) {
            // 次に知らせるところまでを、チャンネルごとに足す（音声の処理の中では、新しい物をなるべく作らない）
            const end = Math.min(length, start + (this.reportSamples - this.sampleCount));
            for (let c = 0; c < input.length; c++) {
                this.accumulate(this.channelState(c), input[c], start, end);
            }
            this.sampleCount += end - start;
            start = end;

            if (this.sampleCount >= this.reportSamples) {
                this.report(input.length);
            }
        }

        return true;
    }

    accumulate(state, samples, start, end) {
        const lowAlpha = this.lowAlpha;
        let lowState = state.lowState;
        let rmsSum = state.rmsSum;
        let lowEnergy = state.lowEnergy;
        let highEnergy = state.highEnergy;
        for (let i = start; i < end; i++) {
            const x = samples[i];
            const low = lowState + lowAlpha * (x - lowState);
            lowState = low;
            const high = x - low;

            rmsSum += x * x;
            lowEnergy += low * low;
            highEnergy += high * high;
        }
        state.lowState = lowState;
        state.rmsSum = rmsSum;
        state.lowEnergy = lowEnergy;
        state.highEnergy = highEnergy;
    }

    // いちばん大きい音のチャンネルの値を知らせて、数え直す
    report(channelCount) {
        let loudest = this.channels[0];
        for (let c = 1; c < channelCount; c++) {
            if (this.channels[c].rmsSum > loudest.rmsSum) loudest = this.channels[c];
        }
        const samples = this.sampleCount;
        const rms = Math.sqrt(loudest.rmsSum / samples);
        const lowEnergy = loudest.lowEnergy / samples;
        const highEnergy = loudest.highEnergy / samples;
        this.port.postMessage({ rms, low: lowEnergy, high: highEnergy });

        this.sampleCount = 0;
        for (const state of this.channels) {
            if (!state) continue;
            state.rmsSum = 0;
            state.lowEnergy = 0;
            state.highEnergy = 0;
        }
    }
}

registerProcessor('volume-analyzer', VolumeAnalyzerProcessor);
