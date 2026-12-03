// 音の解析（audio-worklet.js）の検査。追加のパッケージは使わず、node だけで動きます。
//
//   node tests/audio_worklet_checks.mjs
//
// AudioWorkletProcessor と registerProcessor を偽物に差し替えて、audio-worklet.js をそのまま読み込み、
// ブラウザと同じように、128 サンプルずつ process() に音を渡します。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../audio-worklet.js", import.meta.url), "utf8");
const BLOCK = 128;

function makeProcessor(sampleRate = 48000) {
  const posted = [];
  let Processor = null;
  const context = vm.createContext({
    sampleRate,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { postMessage: (message) => posted.push(message) };
      }
    },
    registerProcessor: (name, cls) => {
      assert.equal(name, "volume-analyzer");
      Processor = cls;
    },
  });
  vm.runInContext(source, context);
  return { processor: new Processor(), posted, sampleRate };
}

// channels（チャンネルごとの「時刻 → 音の値」の関数）から、seconds 秒ぶんの音を作る
function signal(channels, seconds, sampleRate = 48000) {
  const length = Math.round((sampleRate * seconds) / BLOCK) * BLOCK;
  return channels.map((f) => {
    const data = new Float32Array(length);
    for (let i = 0; i < length; i += 1) data[i] = f(i / sampleRate);
    return data;
  });
}
// その音を 128 サンプルずつ渡し、知らせた値（vm の中で作った物を、外で比べられる形にした物）を返す
function feed(analyzer, chans) {
  for (let start = 0; start < chans[0].length; start += BLOCK) {
    const input = chans.map((data) => data.subarray(start, start + BLOCK));
    assert.equal(analyzer.processor.process([input], [[]], {}), true);
  }
  return analyzer.posted.map((m) => ({ rms: m.rms, low: m.low, high: m.high }));
}
const analyze = (chans, sampleRate = 48000) => feed(makeProcessor(sampleRate), chans);

// 前の audio-worklet.js と同じ計算（1 つ目のチャンネルだけを見る）。モノラルの値が変わっていないことを確かめる
function previousImplementation(samples, sampleRate) {
  const reportSamples = Math.max(1, Math.floor(sampleRate / 60));
  const lowAlpha = 1 - Math.exp((-2 * Math.PI * 700) / sampleRate);
  let lowState = 0;
  let rmsSum = 0;
  let lowEnergy = 0;
  let highEnergy = 0;
  let count = 0;
  const out = [];
  for (const x of samples) {
    const low = lowState + lowAlpha * (x - lowState);
    lowState = low;
    const high = x - low;
    rmsSum += x * x;
    lowEnergy += low * low;
    highEnergy += high * high;
    count += 1;
    if (count >= reportSamples) {
      out.push({ rms: Math.sqrt(rmsSum / count), low: lowEnergy / count, high: highEnergy / count });
      count = 0;
      rmsSum = 0;
      lowEnergy = 0;
      highEnergy = 0;
    }
  }
  return out;
}

const tone = (hz, amp) => (t) => amp * Math.sin(2 * Math.PI * hz * t);
const voice = (t) => tone(220, 0.2)(t) + tone(2500, 0.05)(t);
const silent = () => 0;
const meanOf = (list, key) => list.reduce((sum, m) => sum + m[key], 0) / list.length;

// 1. 1 秒に 60 回知らせる（48000Hz・44100Hz）。モノラルの値は、前の実装と同じ
for (const sampleRate of [48000, 44100]) {
  const [mono] = signal([voice], 1, sampleRate);
  const reports = analyze([mono], sampleRate);
  assert.equal(reports.length, 60, "1 秒に 60 回（" + sampleRate + "Hz）");
  assert.deepEqual(reports, previousImplementation(mono, sampleRate), "モノラルは前と同じ値（" + sampleRate + "Hz）");
}

// 2. ステレオ: 右だけに音がある時も 0 にならず、モノラル・左だけ・左右に同じ音と、同じ値になる
//    （前は左しか見ておらず、右だけの音は 0 だった。左右の平均にすると、片側だけの音が半分になる）
{
  const mono = analyze(signal([voice], 1));
  for (const [label, channels] of [
    ["左だけに音", [voice, silent]],
    ["右だけに音", [silent, voice]],
    ["左右に同じ音", [voice, voice]],
    ["3 チャンネルの 3 つ目だけに音", [silent, tone(300, 0.01), voice]],
  ]) {
    const reports = analyze(signal(channels, 1));
    assert.deepEqual(reports, mono, label);
  }
  assert.ok(meanOf(mono, "rms") > 0.1);
}

// 3. 低い音は low、高い音は high が強い（「う」「え」の口を選ぶ割合）。無音は 0
{
  const ratio = (reports) => meanOf(reports, "high") / (meanOf(reports, "low") + meanOf(reports, "high"));
  assert.ok(ratio(analyze(signal([tone(200, 0.2)], 1))) < 0.38, "200Hz は低い音");
  assert.ok(ratio(analyze(signal([tone(4000, 0.2)], 1))) > 0.62, "4000Hz は高い音");
  const quiet = analyze(signal([silent, silent], 1));
  assert.ok(quiet.every((m) => m.rms === 0 && m.low === 0 && m.high === 0), "無音は 0");
}

// 4. 入力がつながっていない時・チャンネルの数が途中で変わった時も、落ちずに続ける
{
  const analyzer = makeProcessor();
  assert.equal(analyzer.processor.process([], [[]], {}), true, "入力が無い");
  assert.equal(analyzer.processor.process([[]], [[]], {}), true, "チャンネルが無い");
  assert.equal(analyzer.posted.length, 0);
  const [left, right] = signal([voice, voice], 1);
  for (let start = 0; start < left.length; start += BLOCK) {
    // 2 チャンネル → 1 チャンネル → 2 チャンネル …と、ブロックごとに変える
    const input = start % (BLOCK * 2) === 0 ? [left.subarray(start, start + BLOCK), right.subarray(start, start + BLOCK)] : [left.subarray(start, start + BLOCK)];
    analyzer.processor.process([input], [[]], {});
  }
  assert.equal(analyzer.posted.length, 60);
  assert.ok(analyzer.posted.every((m) => Number.isFinite(m.rms) && m.rms > 0.1));
}

console.log("audio worklet checks passed");
