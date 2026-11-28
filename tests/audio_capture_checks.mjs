// マイクの開始・停止の検査。追加のパッケージは使わず、node だけで動きます。
//
//   node tests/audio_capture_checks.mjs
//
// ブラウザのマイク（getUserMedia）と AudioContext を偽物に差し替えて、
// audio-capture.js と lipsync.js をそのまま読み込んで動かします。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const audioCaptureSource = readFileSync(new URL("../audio-capture.js", import.meta.url), "utf8");
const lipsyncSource = readFileSync(new URL("../lipsync.js", import.meta.url), "utf8");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, ng) => {
    resolve = ok;
    reject = ng;
  });
  return { promise, resolve, reject };
}

// 待っている処理を、すべて先へ進める
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((done) => setImmediate(done));
};

class FakeTrack {
  constructor() {
    this.readyState = "live";
  }
  stop() {
    this.readyState = "ended";
  }
}

class FakeStream {
  constructor() {
    this.tracks = [new FakeTrack()];
  }
  getTracks() {
    return this.tracks;
  }
  get live() {
    return this.tracks.some((track) => track.readyState === "live");
  }
}

function setup() {
  const env = {
    micRequests: [], // getUserMedia の呼び出し（返す答えは、検査の側で決める）
    contexts: [],
    moduleLoads: [], // addModule の待ち（検査の側で決める。空なら、すぐ終わる）
    states: [],
    errors: [],
  };

  class FakeNode {
    connect(next) {
      return next;
    }
    disconnect() {}
  }
  class FakeWorkletNode extends FakeNode {
    constructor() {
      super();
      this.port = { onmessage: null };
    }
  }
  class FakeAudioContext {
    constructor() {
      this.closed = false;
      this.destination = new FakeNode();
      this.audioWorklet = {
        addModule: () => (env.moduleLoads.length ? env.moduleLoads.shift().promise : Promise.resolve()),
      };
      env.contexts.push(this);
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      this.closed = true;
      return Promise.resolve();
    }
    createMediaStreamSource() {
      return new FakeNode();
    }
    createGain() {
      const node = new FakeNode();
      node.gain = { value: 1 };
      return node;
    }
  }

  const navigator = {
    mediaDevices: {
      getUserMedia: (constraints) => {
        const answer = deferred();
        env.micRequests.push({ constraints, ...answer });
        return answer.promise;
      },
      enumerateDevices: async () => [],
    },
  };

  const context = vm.createContext({
    navigator,
    window: { AudioContext: FakeAudioContext },
    AudioWorkletNode: FakeWorkletNode,
    console: { warn() {}, error() {}, log() {} },
  });
  vm.runInContext(audioCaptureSource, context);
  const AudioCapture = vm.runInContext("AudioCapture", context);
  env.capture = new AudioCapture({
    onStateChange: (running) => env.states.push(running),
    onError: (message) => env.errors.push(message),
  });
  return env;
}

// 1. 許可を待つ間に何度押しても、マイクは 1 本しか取らない。止めれば、そのマイクも止まる
{
  const env = setup();
  env.capture.start("mic-1");
  env.capture.start("mic-1");
  env.capture.start("mic-1");
  assert.equal(env.micRequests.length, 1);
  const stream = new FakeStream();
  env.micRequests[0].resolve(stream);
  await settle();
  assert.equal(env.capture.isRunning(), true);
  assert.deepEqual(env.states, [true]);
  env.capture.start("mic-1");
  assert.equal(env.micRequests.length, 1, "動いている間も、もう一度は取らない");

  env.capture.stop();
  assert.equal(stream.live, false);
  assert.equal(env.contexts[0].closed, true);
  assert.equal(env.capture.isRunning(), false);
  assert.deepEqual(env.states, [true, false]);
  assert.deepEqual(env.errors, []);
}

// 2. 許可を待つ間に止めると、後から届いたマイクもすぐ止め、動き出さない
{
  const env = setup();
  env.capture.start("mic-1");
  env.capture.stop();
  const stream = new FakeStream();
  env.micRequests[0].resolve(stream);
  await settle();
  assert.equal(stream.live, false);
  assert.equal(env.contexts.length, 0);
  assert.equal(env.capture.isRunning(), false);
  assert.deepEqual(env.states, [false]);
  assert.deepEqual(env.errors, []);
}

// 3. 準備（audio-worklet.js の読み込み）の途中で止めても、マイクと AudioContext を残さない。
//    そのあと、もう一度始められる
{
  const env = setup();
  const moduleLoad = deferred();
  env.moduleLoads.push(moduleLoad);
  env.capture.start("mic-1");
  const first = new FakeStream();
  env.micRequests[0].resolve(first);
  await settle();
  assert.equal(env.contexts.length, 1);
  env.capture.stop();
  moduleLoad.resolve();
  await settle();
  assert.equal(first.live, false);
  assert.equal(env.contexts[0].closed, true);
  assert.equal(env.capture.isRunning(), false);
  assert.deepEqual(env.states, [false]);

  env.capture.start("mic-1");
  assert.equal(env.micRequests.length, 2);
  const second = new FakeStream();
  env.micRequests[1].resolve(second);
  await settle();
  assert.equal(env.capture.isRunning(), true);
  assert.equal(second.live, true);
  assert.equal(env.contexts[1].closed, false);
  assert.deepEqual(env.states, [false, true]);
  assert.deepEqual(env.errors, []);
}

// 4. 止めた後に始め直した時、前の開始が遅れて失敗しても、新しいマイクを壊さない
{
  const env = setup();
  env.capture.start("mic-1");
  env.capture.stop();
  env.capture.start("mic-1");
  assert.equal(env.micRequests.length, 2);
  const stream = new FakeStream();
  env.micRequests[1].resolve(stream);
  await settle();
  env.micRequests[0].reject(new Error("NotReadableError"));
  await settle();
  assert.equal(env.capture.isRunning(), true);
  assert.equal(stream.live, true);
  assert.deepEqual(env.errors, []);
}

// 5. 失敗した時は知らせて、ボタンを戻し（onStateChange(false)）、もう一度始められる
{
  const env = setup();
  env.capture.start("mic-1");
  env.micRequests[0].reject(new Error("Permission denied"));
  await settle();
  assert.equal(env.errors.length, 1);
  assert.match(env.errors[0], /Permission denied/);
  assert.deepEqual(env.states, [false]);
  env.capture.start("mic-1");
  assert.equal(env.micRequests.length, 2);
}

// 6. 高音質（HQ）の設定で失敗した後の取り直しも、止められていたらしない
{
  const env = setup();
  env.capture.setHQAudioEnabled(true);
  env.capture.start("mic-1");
  env.capture.stop();
  env.micRequests[0].reject(new Error("OverconstrainedError"));
  await settle();
  assert.equal(env.micRequests.length, 1);
  assert.deepEqual(env.errors, []);
}

// 7. マイクを止めた時（resetAudioStats）は、話している途中でも口を閉じる
{
  const context = vm.createContext({ performance: { now: () => 0 }, console });
  vm.runInContext(lipsyncSource, context);
  const LipsyncEngine = vm.runInContext("LipsyncEngine", context);
  const engine = Object.create(LipsyncEngine.prototype);
  const closed = { name: "closed" };
  const open = { name: "open" };
  Object.assign(engine, {
    callbacks: {},
    mouthSprites: { closed, open },
    mouthState: "open",
    activeSprite: open,
    lastMouthChange: 0,
    mouthChangeMinMs: 70,
  });
  engine.resetAudioStats();
  assert.equal(engine.mouthState, "closed");
  assert.equal(engine.activeSprite, closed);
  assert.equal(engine.volume, 0);
}

console.log("audio capture checks passed");
