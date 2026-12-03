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
  constructor(deviceId) {
    this.readyState = "live";
    this.deviceId = deviceId;
    this.listeners = {};
  }
  stop() {
    this.readyState = "ended";
  }
  getSettings() {
    return { deviceId: this.deviceId };
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  // マイクが抜けた時と同じ（ブラウザが ended を知らせる）
  end() {
    this.readyState = "ended";
    (this.listeners.ended || []).forEach((fn) => fn({ type: "ended" }));
  }
}

class FakeStream {
  constructor(deviceId = "mic-1") {
    this.tracks = [new FakeTrack(deviceId)];
  }
  getTracks() {
    return this.tracks;
  }
  get live() {
    return this.tracks.some((track) => track.readyState === "live");
  }
}

// location・secure・noMediaDevices・document・devices で、ページの開き方とマイクの一覧を変えられる
function setup({ location, secure, noMediaDevices = false, document, devices = [] } = {}) {
  const env = {
    micRequests: [], // getUserMedia の呼び出し（返す答えは、検査の側で決める）
    contexts: [],
    moduleLoads: [], // addModule の待ち（検査の側で決める。空なら、すぐ終わる）
    moduleUrls: [], // addModule に渡された URL
    states: [],
    errors: [],
    disconnects: [], // onDisconnect の知らせ
    devicesLoaded: [], // onDevicesLoaded の呼び出し { list, active }
    deviceChangeListeners: [], // devicechange の見張り
    enumerateWaits: [], // enumerateDevices の待ち（検査の側で決める。空なら、すぐ答える）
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
        addModule: (url) => {
          env.moduleUrls.push(url);
          return env.moduleLoads.length ? env.moduleLoads.shift().promise : Promise.resolve();
        },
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

  const navigator = noMediaDevices
    ? {}
    : {
        mediaDevices: {
          getUserMedia: (constraints) => {
            const answer = deferred();
            env.micRequests.push({ constraints, ...answer });
            return answer.promise;
          },
          // 呼ばれた時の一覧を答える（待ちがあれば、それが済んでから）
          enumerateDevices: () => {
            const snapshot = devices.slice();
            const wait = env.enumerateWaits.shift();
            return wait ? wait.promise.then(() => snapshot) : Promise.resolve(snapshot);
          },
          addEventListener: (type, fn) => {
            if (type === "devicechange") env.deviceChangeListeners.push(fn);
          },
          removeEventListener: (type, fn) => {
            const i = env.deviceChangeListeners.indexOf(fn);
            if (type === "devicechange" && i >= 0) env.deviceChangeListeners.splice(i, 1);
          },
        },
      };
  // マイクを抜き差しした時と同じ（一覧が変わり、ブラウザが devicechange を知らせる）
  env.changeDevices = (list) => {
    devices.splice(0, devices.length, ...list);
    [...env.deviceChangeListeners].forEach((fn) => fn({ type: "devicechange" }));
  };

  const globals = {
    navigator,
    window: { AudioContext: FakeAudioContext, isSecureContext: secure },
    AudioWorkletNode: FakeWorkletNode,
    URL,
    console: { warn() {}, error() {}, log() {} },
  };
  if (location) globals.location = location;
  if (document) globals.document = document;
  const context = vm.createContext(globals);
  vm.runInContext(audioCaptureSource, context);
  const AudioCapture = vm.runInContext("AudioCapture", context);
  env.AudioCapture = AudioCapture;
  env.capture = new AudioCapture({
    onStateChange: (running) => env.states.push(running),
    onError: (message) => env.errors.push(message),
    onDisconnect: (message) => env.disconnects.push(message),
    // vm の中で作った配列は、外の配列と比べられるように JSON で写す
    onDevicesLoaded: (list, active) => env.devicesLoaded.push({ list: JSON.parse(JSON.stringify(list)), active }),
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

// 6. 高音質（HQ）の設定でも、失敗した時に取り直さない（許可を断った時に、許可の画面をもう一度出さない）。
//    HQ の指定は「できれば」の指定（素の値）で渡す
for (const name of ["NotAllowedError", "NotFoundError", "NotReadableError", "OverconstrainedError"]) {
  const env = setup();
  env.capture.setHQAudioEnabled(true);
  env.capture.start("mic-1");
  assert.equal(env.micRequests.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(env.micRequests[0].constraints)), {
    audio: { deviceId: { exact: "mic-1" }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  env.micRequests[0].reject(Object.assign(new Error(""), { name }));
  await settle();
  assert.equal(env.micRequests.length, 1, name + ": 取り直さない");
  assert.equal(env.errors.length, 1, name);
  assert.deepEqual(env.states, [false], name);
}
// 止められた後の失敗は、知らせない
{
  const env = setup();
  env.capture.setHQAudioEnabled(true);
  env.capture.start("mic-1");
  env.capture.stop();
  env.micRequests[0].reject(Object.assign(new Error(""), { name: "OverconstrainedError" }));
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

// 8. 始められなかった時は、理由が分かる言葉で知らせる（選んだマイクが無い時も、空にしない）
for (const [name, message, pattern] of [
  ["NotAllowedError", "Permission denied", /許可されていません.*NotAllowedError: Permission denied/],
  ["NotFoundError", "Requested device not found", /マイクが見つかりません/],
  ["NotReadableError", "Could not start audio source", /ほかのアプリ/],
  ["OverconstrainedError", "", /選んだマイクが見つかりません.*（OverconstrainedError）/],
]) {
  const env = setup();
  env.capture.start("mic-1");
  env.micRequests[0].reject(Object.assign(new Error(message), { name }));
  await settle();
  assert.match(env.errors[0], pattern, name);
}

// 9. file:// や、安全でない開き方では、許可を求めず（getUserMedia を呼ばず）、開き方を案内する
for (const [label, options, pattern] of [
  ["file://", { location: { protocol: "file:" } }, /file:\/\//],
  ["安全でない http", { secure: false }, /安全な接続/],
  ["mediaDevices が無い", { noMediaDevices: true }, /安全な接続/],
]) {
  const env = setup(options);
  env.capture.start("");
  await settle();
  assert.equal(env.micRequests.length, 0, label);
  assert.equal(env.errors.length, 1, label);
  assert.match(env.errors[0], pattern, label);
  assert.deepEqual(env.states, [false], label + ": ボタンを戻す");
  assert.equal(env.capture.isRunning(), false, label);
}

// 10. loadDevices() は、許可の画面を出さない（getUserMedia を呼ばない）。許可がまだの時は「既定のマイク」だけ
{
  const env = setup({ devices: [{ kind: "audioinput", deviceId: "", label: "" }, { kind: "videoinput", deviceId: "", label: "" }] });
  await env.capture.loadDevices();
  assert.equal(env.micRequests.length, 0);
  assert.equal(env.devicesLoaded.length, 1);
  assert.deepEqual(env.devicesLoaded[0].list.map((d) => d.deviceId), [""]);
  assert.match(env.devicesLoaded[0].list[0].label, /既定のマイク/);
}
// 前に許可していれば、名前の付いた一覧を出す（マイクは開かない）。
// 「既定」の項目が無い時は、先頭に「既定のマイク」（deviceId は空）を足す（選んでいたマイクを抜いた時に、ほかのマイクで始め直せるように）
{
  const env = setup({
    devices: [
      { kind: "audioinput", deviceId: "mic-1", label: "USB マイク" },
      { kind: "audioinput", deviceId: "mic-2", label: "" },
    ],
  });
  await env.capture.loadDevices();
  assert.equal(env.micRequests.length, 0);
  assert.deepEqual(env.devicesLoaded[0].list.map((d) => d.label), ["既定のマイク", "USB マイク", "マイク 2"]);
  assert.deepEqual(env.devicesLoaded[0].list.map((d) => d.deviceId), ["", "mic-1", "mic-2"]);
}
// Chrome のように「既定」（deviceId が default）の項目がある時は、足さない
{
  const env = setup({
    devices: [
      { kind: "audioinput", deviceId: "default", label: "既定 - USB マイク" },
      { kind: "audioinput", deviceId: "mic-1", label: "USB マイク" },
    ],
  });
  await env.capture.loadDevices();
  assert.deepEqual(env.devicesLoaded[0].list.map((d) => d.deviceId), ["default", "mic-1"]);
}
// requestPermission: true なら、前のように先に許可を求め、そのためのマイクはすぐ止める
{
  const env = setup({ devices: [{ kind: "audioinput", deviceId: "mic-1", label: "USB マイク" }] });
  const loading = env.capture.loadDevices({ requestPermission: true });
  assert.equal(env.micRequests.length, 1);
  const stream = new FakeStream();
  env.micRequests[0].resolve(stream);
  await loading;
  assert.equal(stream.live, false);
  assert.equal(env.devicesLoaded.length, 1);
}
// mediaDevices が無い開き方でも、落ちずに空の一覧を知らせる
{
  const env = setup({ noMediaDevices: true });
  await env.capture.loadDevices();
  assert.deepEqual(env.devicesLoaded, [{ list: [], active: null }]);
}

// 11. マイクを始めた後に、マイクの一覧を知らせ直す（使っているマイクの id も）
{
  const env = setup({ devices: [{ kind: "audioinput", deviceId: "mic-1", label: "USB マイク" }] });
  env.capture.start("");
  env.micRequests[0].resolve(new FakeStream("mic-1"));
  await settle();
  assert.equal(env.capture.isRunning(), true);
  assert.equal(env.devicesLoaded.length, 1);
  assert.equal(env.devicesLoaded[0].active, "mic-1");
  env.capture.stop();
}

// 12. マイクが抜けたら（ended）、止めて「マイクを開始」に戻し、onDisconnect で知らせる（alert になる onError は使わない）。
//     古いマイクの ended では、新しいマイクを止めない。自分で止めた時は知らせない
{
  const env = setup();
  env.capture.start("mic-1");
  const first = new FakeStream();
  env.micRequests[0].resolve(first);
  await settle();
  first.tracks[0].end();
  assert.equal(env.capture.isRunning(), false);
  assert.deepEqual(env.states, [true, false]);
  assert.equal(env.contexts[0].closed, true);
  assert.equal(env.disconnects.length, 1);
  assert.match(env.disconnects[0], /^マイクが切れました（抜けたか、許可が取り消されました）/);
  assert.deepEqual(env.errors, []);

  env.capture.start("mic-1");
  const second = new FakeStream();
  env.micRequests[1].resolve(second);
  await settle();
  first.tracks[0].end();
  assert.equal(env.capture.isRunning(), true);
  assert.equal(second.live, true);
  env.capture.stop();
  assert.equal(env.disconnects.length, 1, "古いマイクの ended と、stop() では知らせない");
}

// 準備（audio-worklet.js の読み込み）を待つ間にマイクが抜けた時も、動いていることにしない
// （ended はリスナーを付ける前に来て、もう来ないため）
{
  const env = setup();
  const load = deferred();
  env.moduleLoads.push(load);
  env.capture.start("mic-1");
  const stream = new FakeStream();
  env.micRequests[0].resolve(stream);
  await settle();
  stream.tracks[0].end();
  load.resolve();
  await settle();
  assert.equal(env.capture.isRunning(), false);
  assert.deepEqual(env.states, [false]);
  assert.match(env.errors[0], /マイクが切れました/);
  assert.deepEqual(env.disconnects, [], "始められなかったことは onError で知らせる（2 回知らせない）");
  assert.equal(env.contexts[0].closed, true);
}

// 13. audio-worklet.js は、audio-capture.js と同じ場所から読む（ページの場所ではなく）。読めない時は、どのファイルかを知らせる
{
  const env = setup({ document: { currentScript: { src: "http://example.test/lib/audio-capture.js" } } });
  assert.equal(env.AudioCapture.workletUrl, "http://example.test/lib/audio-worklet.js");
  env.capture.start("mic-1");
  env.micRequests[0].resolve(new FakeStream());
  await settle();
  assert.deepEqual(env.moduleUrls, ["http://example.test/lib/audio-worklet.js"]);
  env.capture.stop();
}
{
  const env = setup();
  assert.equal(env.AudioCapture.workletUrl, "audio-worklet.js");
  const load = deferred();
  env.moduleLoads.push(load);
  env.capture.start("mic-1");
  const stream = new FakeStream();
  env.micRequests[0].resolve(stream);
  await settle();
  load.reject(new Error("Unable to load a worklet's module."));
  await settle();
  assert.match(env.errors[0], /audio-worklet\.js を読み込めません/);
  assert.equal(env.capture.isRunning(), false);
  assert.equal(stream.live, false);
}

const micA = { kind: "audioinput", deviceId: "mic-A", label: "USB マイク A" };
const micB = { kind: "audioinput", deviceId: "mic-B", label: "USB マイク B" };
const lastIds = (env) => env.devicesLoaded.at(-1).list.map((d) => d.deviceId);

// 14. 一覧を出した後に、マイクを抜き差しした時（devicechange）は、一覧を知らせ直す。見張りは 1 つだけで、destroy() で外す
//     （前は、ページを開いた時と、マイクを始めた時しか一覧を作らず、つなぎ替えたマイクを選べなかった）
{
  const env = setup({ devices: [micA] });
  await env.capture.loadDevices();
  await env.capture.loadDevices();
  assert.equal(env.deviceChangeListeners.length, 1, "何度呼んでも、見張りは 1 つ");
  env.changeDevices([micB]);
  await settle();
  assert.deepEqual(lastIds(env), ["", "mic-B"], "抜いたマイクは消え、つないだマイクが出る");
  env.capture.destroy();
  assert.equal(env.deviceChangeListeners.length, 0);
}

// 15. A で始める → A を抜く → B をつなぐ。抜けた時と、始められなかった時に一覧を取り直すので、B を選んで始め直せる
//     （抜き差しを知らせないブラウザや、知らせる前に「マイクを開始」を押した時も）
{
  const devices = [micA];
  const env = setup({ devices });
  await env.capture.loadDevices();
  env.capture.start("mic-A");
  const streamA = new FakeStream("mic-A");
  env.micRequests[0].resolve(streamA);
  await settle();
  devices.splice(0, devices.length, micB); // 知らせ（devicechange）は来ない
  streamA.tracks[0].end();
  await settle();
  assert.equal(env.capture.isRunning(), false);
  assert.deepEqual(lastIds(env), ["", "mic-B"], "抜けた時に、一覧を取り直す");

  // 画面がまだ A を選んでいる間に押した: 始められず、一覧を取り直す
  const loadedBefore = env.devicesLoaded.length;
  env.capture.start("mic-A");
  env.micRequests[1].reject(Object.assign(new Error(""), { name: "OverconstrainedError" }));
  await settle();
  assert.match(env.errors.at(-1), /選んだマイクが見つかりません/);
  assert.equal(env.devicesLoaded.length, loadedBefore + 1, "始められなかった時に、一覧を取り直す");
  assert.deepEqual(lastIds(env), ["", "mic-B"]);

  env.capture.start("mic-B");
  assert.deepEqual(JSON.parse(JSON.stringify(env.micRequests[2].constraints)), { audio: { deviceId: { exact: "mic-B" } } });
  env.micRequests[2].resolve(new FakeStream("mic-B"));
  await settle();
  assert.equal(env.capture.isRunning(), true);
  assert.equal(env.devicesLoaded.at(-1).active, "mic-B");
  env.capture.destroy();
  assert.equal(env.capture.isRunning(), false);
}

// 16. 一覧の取り直しが重なった時は、後から始めた物だけを知らせる（古い一覧で上書きしない）。
//     destroy() の後は、取り直しの途中の一覧も知らせない
{
  const devices = [micA];
  const env = setup({ devices });
  const slow = deferred();
  const fast = deferred();
  env.enumerateWaits.push(slow, fast);
  const first = env.capture.loadDevices(); // A の一覧（遅れて答える）
  devices.splice(0, devices.length, micB);
  const second = env.capture.loadDevices(); // B の一覧
  fast.resolve();
  await second;
  slow.resolve();
  await first;
  assert.equal(env.devicesLoaded.length, 1);
  assert.deepEqual(lastIds(env), ["", "mic-B"]);

  const pending = deferred();
  env.enumerateWaits.push(pending);
  const loading = env.capture.loadDevices();
  env.capture.destroy();
  pending.resolve();
  await loading;
  assert.equal(env.devicesLoaded.length, 1, "destroy() の後は知らせない");
}

console.log("audio capture checks passed");
