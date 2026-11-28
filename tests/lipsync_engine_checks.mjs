// LipsyncEngine（lipsync.js）の読み込み・再生・描画の検査。追加のパッケージは使わず、node だけで動きます。
//
//   node tests/lipsync_engine_checks.mjs
//
// ブラウザの video・canvas・Image・URL などを偽物に差し替えて、lipsync.js をそのまま読み込んで動かします。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const source = readFileSync(new URL("../lipsync.js", import.meta.url), "utf8");

// 待っている処理を、すべて先へ進める
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((done) => setImmediate(done));
};

const QUAD = [[10, 10], [40, 10], [40, 30], [10, 30]];
const goodTrack = (extra = {}) => ({ fps: 30, width: 100, height: 100, frames: [{ valid: true, quad: QUAD }], ...extra });

function setup({ options = {}, httpFiles = {} } = {}) {
  const env = {
    urls: new Map(), // ObjectURL → 元の File
    created: [],
    revoked: [],
    calls: [], // コールバックの呼び出し [名前, 値...]
    plays: [], // 答えを待っている play()
    playMode: "resolve", // "resolve"（すぐ再生できる）・"pending"（検査の側で答える）・Error（その失敗にする）
    consoleErrors: [],
    windowListeners: {},
    observers: [],
  };
  let count = 0;
  const URLFake = {
    createObjectURL(file) {
      const url = `blob:test/${(count += 1)}`;
      env.urls.set(url, file);
      env.created.push(url);
      return url;
    },
    revokeObjectURL(url) {
      env.revoked.push(url);
    },
  };

  class Ctx {
    constructor() {
      this.depth = 0; // save() したまま戻していない数
      this.draws = 0;
      this.failNextDraw = false;
    }
    save() {
      this.depth += 1;
    }
    restore() {
      this.depth -= 1;
    }
    setTransform() {}
    clearRect() {}
    beginPath() {}
    moveTo() {}
    lineTo() {}
    closePath() {}
    clip() {}
    drawImage() {
      if (this.failNextDraw) {
        this.failNextDraw = false;
        throw new Error("drawImage failed");
      }
      this.draws += 1;
    }
  }
  const ctx = new Ctx();
  const canvas = { width: 0, height: 0, getContext: () => ctx };

  class FakeVideo {
    constructor() {
      this.listeners = {};
      this.src = "";
      this.readyState = 0;
      this.videoWidth = 0;
      this.videoHeight = 0;
      this.currentTime = 0;
      this.paused = true;
      this.error = null;
      this.frameCallbacks = []; // requestVideoFrameCallback の予約
    }
    addEventListener(type, fn) {
      (this.listeners[type] ||= []).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    listenerCount() {
      return Object.values(this.listeners).reduce((sum, list) => sum + list.length, 0);
    }
    dispatch(type) {
      for (const fn of [...(this.listeners[type] || [])]) fn({ type });
    }
    removeAttribute(name) {
      if (name === "src") this.src = "";
    }
    load() {
      const src = this.src;
      this.readyState = 0;
      if (!src) return;
      const file = env.urls.get(src) || httpFiles[src];
      setImmediate(() => {
        if (this.src !== src) return;
        if (file && file.broken) {
          this.error = { code: 4, message: "DEMUXER_ERROR_COULD_NOT_OPEN" };
          this.dispatch("error");
        } else {
          this.error = null;
          this.readyState = 4;
          this.videoWidth = 100;
          this.videoHeight = 100;
          this.dispatch("loadeddata");
          this.dispatch("canplaythrough");
        }
      });
    }
    play() {
      this.paused = false;
      return new Promise((resolve, reject) => {
        env.plays.push({ resolve, reject });
        const mode = env.playMode;
        if (mode === "resolve") setImmediate(resolve);
        if (mode instanceof Error) {
          setImmediate(() => {
            this.paused = true;
            reject(mode);
          });
        }
      });
    }
    pause() {
      this.paused = true;
      // 待っている play() は AbortError になる（ブラウザと同じ）
      const waiting = env.plays.splice(0);
      setImmediate(() =>
        waiting.forEach((p) => p.reject(Object.assign(new Error("interrupted by pause()"), { name: "AbortError" })))
      );
    }
    requestVideoFrameCallback(fn) {
      this.frameCallbacks.push(fn);
    }
  }

  class FakeImage {
    constructor() {
      this.onload = null;
      this.onerror = null;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
    }
    get src() {
      return this._src;
    }
    set src(value) {
      this._src = value;
      const file = env.urls.get(value) || httpFiles[value];
      setImmediate(() => {
        if (file && file.broken) {
          this.onerror?.();
        } else {
          this.naturalWidth = 10;
          this.naturalHeight = 10;
          this.onload?.();
        }
      });
    }
  }

  class FakeResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      env.observers.push(this);
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  const windowFake = {
    ResizeObserver: FakeResizeObserver,
    addEventListener(type, fn) {
      (env.windowListeners[type] ||= []).push(fn);
    },
    removeEventListener(type, fn) {
      const list = env.windowListeners[type] || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };
  env.windowListenerCount = (type) => (env.windowListeners[type] || []).length;
  env.dispatchWindow = (type) => [...(env.windowListeners[type] || [])].forEach((fn) => fn({ type, persisted: true }));

  const context = vm.createContext({
    window: windowFake,
    ResizeObserver: FakeResizeObserver,
    URL: URLFake,
    Image: FakeImage,
    performance: { now: () => 1e6 },
    console: { log() {}, warn() {}, error: (...args) => env.consoleErrors.push(args.map(String).join(" ")) },
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimeout,
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    clearInterval,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    fetch: async (url) => {
      const entry = httpFiles[url];
      if (!entry) return { ok: false, status: 404, text: async () => "" };
      return { ok: true, status: 200, text: async () => entry.content };
    },
  });
  vm.runInContext(source, context);
  const LipsyncEngine = vm.runInContext("LipsyncEngine", context);
  const video = new FakeVideo();
  const record = (name) => (...args) => env.calls.push([name, ...args]);
  Object.assign(env, { video, ctx, LipsyncEngine });
  env.engine = new LipsyncEngine({
    elements: { video, mouthCanvas: canvas, stage: {} },
    callbacks: {
      onLog() {},
      onFileStatus: record("status"),
      onVolumeChange: record("volume"),
      onPlayStateChange: record("playing"),
      onSectionsVisibility: record("sections"),
      onError: record("error"),
    },
    assets: options.assets || null,
    options,
  });
  return env;
}

const file = (rel, { content = "", broken = false } = {}) => ({
  name: rel.split("/").pop(),
  webkitRelativePath: rel,
  broken,
  text: async () => content,
});
// フォルダを選んだ時と同じ形の File の一覧（prefix はフォルダの名前）
function folder(prefix, { track = goodTrack(), video = {}, sprites = {} } = {}) {
  const content = typeof track === "string" ? track : JSON.stringify(track);
  return [
    file(`${prefix}/a_mouthless_h264.mp4`, video),
    file(`${prefix}/mouth_track.json`, { content }),
    ...["closed", "open", "half", "e", "u"].map((key) => file(`${prefix}/mouth/${key}.png`, sprites[key] || {})),
  ];
}

const callsOf = (env, name) => env.calls.filter((c) => c[0] === name);
const lastStatus = (env) => callsOf(env, "status").at(-1)?.[2] ?? "";
const errorsOf = (env) => callsOf(env, "error").map((c) => c[1]);
const playingOf = (env) => callsOf(env, "playing").map((c) => c[1]);
// 作ったのに解放されず、いま使ってもいない ObjectURL
const leakedUrls = (env) => {
  const inUse = new Set([env.engine.videoUrl, ...Object.values(env.engine.mouthSpriteUrls)]);
  const revoked = new Set(env.revoked);
  return env.created.filter((url) => !revoked.has(url) && !inUse.has(url)).map((url) => env.urls.get(url).webkitRelativePath);
};

async function loaded(prefix = "A", opts) {
  const env = setup();
  await env.engine.loadFiles(folder(prefix, opts));
  await settle();
  env.engine.stop(); // 読み込み後のプレビューの描画を止めて、数を数えやすくする
  return env;
}

// 1. 口の位置（quad）が壊れたフレームでも例外を出さず、そのフレームは口を出さない。ほかのフレームは描く
for (const [label, badFrame] of [
  ["quad が無い", { valid: true }],
  ["点が 3 つ", { valid: true, quad: QUAD.slice(0, 3) }],
  ["点が 2 つ", { valid: true, quad: QUAD.slice(0, 2) }],
  ["点が null", { valid: true, quad: [null, ...QUAD.slice(1)] }],
  ["座標が文字", { valid: true, quad: [["a", "b"], ...QUAD.slice(1)] }],
  ["座標が null", { valid: true, quad: [[null, 1], ...QUAD.slice(1)] }],
]) {
  const env = await loaded("A", { track: goodTrack({ frames: [badFrame, { valid: true, quad: QUAD }] }) });
  assert.match(lastStatus(env), /読み込み完了.*口の位置が読めないフレームが 1 個/, label);
  env.video.currentTime = 0; // 0 番目（壊れたフレーム）
  env.engine.renderFrame();
  assert.equal(env.ctx.draws, 0, label + ": 口を出さない");
  assert.equal(env.ctx.depth, 0, label + ": save() したまま残さない");
  env.video.currentTime = 1 / 30 + 0.001; // 1 番目（正しいフレーム）
  env.engine.renderFrame();
  assert.equal(env.ctx.draws, 2, label + ": 正しいフレームは描く");
}

// 2. calibrationApplied: true で calibration が欠けていても落ちない（ずらさない）。正しい値は今までどおり効く
{
  const env = setup();
  const apply = (quad, data) => JSON.parse(JSON.stringify(env.engine.applyCalibrationToQuad(quad, data)));
  assert.deepEqual(apply(QUAD, { calibrationApplied: true, calibration: {} }), QUAD);
  assert.deepEqual(apply(QUAD, { calibrationApplied: true, calibration: { offset: null, scale: "x", rotation: {} } }), QUAD);
  assert.deepEqual(
    apply(QUAD, { calibrationApplied: true, calibration: { offset: [5, -2], scale: 1, rotation: 0 } }),
    QUAD.map(([x, y]) => [x + 5, y - 2])
  );
  assert.deepEqual(
    apply(QUAD, { calibrationApplied: true, calibration: { offset: [0, 0], scale: 2, rotation: 0 } }),
    [[-5, 0], [55, 0], [55, 40], [-5, 40]]
  );
  // calibrationApplied が true でなければ、calibration は使わない
  assert.deepEqual(apply(QUAD, { calibration: { offset: [5, 5] } }), QUAD);

  const loadedEnv = await loaded("A", { track: goodTrack({ calibrationApplied: true, calibration: {} }) });
  loadedEnv.engine.renderFrame();
  assert.equal(loadedEnv.ctx.draws, 2, "calibration が {} でも口を描く");
}

// 3. mouth_track.json の形が正しくない時は、読み込みの失敗として知らせる（前のデータで「開始」できない）
for (const [label, json, pattern] of [
  ["ルートが配列", "[]", /形が正しくありません/],
  ["ルートが null", "null", /形が正しくありません/],
  ["frames が無い", '{"fps":30}', /frames/],
  ["frames が空", '{"fps":30,"frames":[]}', /frames/],
  ["fps が負", JSON.stringify(goodTrack({ fps: -30 })), /fps が正しくありません/],
  ["fps が数でない", JSON.stringify(goodTrack({ fps: "abc" })), /fps が正しくありません/],
  ["JSON が壊れている", "{", /JSON として読めません/],
]) {
  const env = setup();
  await env.engine.loadFiles(folder("A", { track: json }));
  await settle();
  assert.match(lastStatus(env), pattern, label);
  assert.equal(env.engine.trackData, null, label);
  await env.engine.start();
  assert.deepEqual(errorsOf(env), ["先にデータフォルダを選択してください"], label);
}
// fps が数の文字列・無い時は、今までどおり読める（無い時は 30）
for (const [label, track] of [
  ["fps が数の文字列", goodTrack({ fps: "30" })],
  ["fps が無い", { frames: goodTrack().frames }],
]) {
  const env = await loaded("A", { track });
  assert.match(lastStatus(env), /読み込み完了: 1フレーム, 30fps/, label);
}

// 4. 1 回目は成功し、2 回目の読み込みが途中で失敗した時: 前のデータも残さず、欄は隠さず（マイク停止を押せるように）、
//    ObjectURL と、動画を待つためのリスナーを残さない
for (const [label, opts, pattern] of [
  ["動画が壊れている", { video: { broken: true } }, /動画を読み込めません.*DEMUXER_ERROR_COULD_NOT_OPEN/],
  ["JSON が壊れている", { track: "{" }, /JSON として読めません/],
  ["open.png が壊れている", { sprites: { open: { broken: true } } }, /口の画像を読み込めません: open\.png/],
]) {
  const env = await loaded("A");
  assert.match(lastStatus(env), /読み込み完了/);
  env.calls.length = 0;
  await env.engine.loadFiles(folder("B", opts));
  await settle();
  assert.match(lastStatus(env), pattern, label);
  assert.equal(env.engine.trackData, null, label + ": 前のデータを残さない");
  assert.equal(Object.keys(env.engine.mouthSprites).length, 0, label);
  assert.equal(env.video.src, "", label + ": 動画も外す");
  assert.ok(!callsOf(env, "sections").some((c) => c[1] === false), label + ": 欄は隠さない");
  assert.equal(env.video.listenerCount(), 0, label + ": 動画を待つためのリスナーを残さない");
  assert.deepEqual(leakedUrls(env), [], label + ": ObjectURL を残さない");
  await env.engine.start();
  assert.deepEqual(errorsOf(env), ["先にデータフォルダを選択してください"], label);
}

// 5. 読み込みの途中で次のフォルダを選んだ時は、後の物だけが使われる（前の物は知らせず、ObjectURL も残さない）
{
  const env = setup();
  const first = env.engine.loadFiles(folder("A"));
  const second = env.engine.loadFiles(folder("B"));
  await Promise.all([first, second]);
  await settle();
  const statuses = callsOf(env, "status");
  assert.equal(statuses.length, 1);
  assert.match(statuses[0][2], /読み込み完了/);
  assert.ok(env.urls.get(env.engine.videoUrl).webkitRelativePath.startsWith("B/"));
  for (const url of Object.values(env.engine.mouthSpriteUrls)) {
    assert.ok(env.urls.get(url).webkitRelativePath.startsWith("B/"));
  }
  assert.deepEqual(leakedUrls(env), []);
  assert.equal(env.video.listenerCount(), 0);
  env.engine.stop();
}
// 読み込みの途中で cleanup() した時も、その読み込みは待ったままにならず、何も残さない
{
  const env = setup();
  const loading = env.engine.loadFiles(folder("A"));
  env.engine.cleanup();
  await loading;
  await settle();
  assert.equal(callsOf(env, "status").length, 0);
  assert.equal(env.video.listenerCount(), 0);
  assert.deepEqual(leakedUrls(env), []);
}

// 6. play() が失敗した時（AbortError 以外）は、「開始」を押せる状態に戻して知らせる。そのあと、もう一度始められる
{
  const env = await loaded("A");
  env.calls.length = 0;
  env.playMode = Object.assign(new Error("The element has no supported sources."), { name: "NotSupportedError" });
  await env.engine.start();
  await settle();
  assert.equal(env.engine.isRunning, false);
  assert.deepEqual(playingOf(env), [true, false]);
  assert.equal(errorsOf(env).length, 1);
  assert.match(errorsOf(env)[0], /動画を再生できません/);
  assert.equal(env.video.frameCallbacks.length, 0, "止まった動画に描画ループを作らない");

  env.calls.length = 0;
  env.playMode = Object.assign(new Error("play() failed"), { name: "NotAllowedError" });
  await env.engine.start();
  assert.match(errorsOf(env)[0], /ブラウザに止められました/);

  env.calls.length = 0;
  env.playMode = "resolve";
  await env.engine.start();
  await settle();
  assert.equal(env.engine.isRunning, true);
  assert.deepEqual(errorsOf(env), []);
  env.engine.stop();
}

// 7. start() → stop() → すぐ start()。1 回目の play() が遅れて AbortError になっても、2 回目の再生を壊さない
{
  const env = await loaded("A");
  env.calls.length = 0;
  env.playMode = "pending";
  const first = env.engine.start();
  env.engine.stop();
  const second = env.engine.start();
  await settle(); // 1 回目の AbortError が届く
  env.plays.splice(0).forEach((p) => p.resolve()); // 2 回目の play() が成功する
  await Promise.all([first, second]);
  await settle();
  assert.equal(env.engine.isRunning, true);
  assert.deepEqual(playingOf(env), [true, false, true]);
  assert.deepEqual(errorsOf(env), []);
  assert.equal(env.video.frameCallbacks.length, 1, "描画ループは 1 本");
  assert.ok(env.engine.statusInterval);
  env.engine.stop();
}
// play() が成功した直後に止められた時も、止めた後に状態表示のタイマーや描画ループを作らない
{
  const env = await loaded("A");
  env.playMode = "pending";
  const starting = env.engine.start();
  env.plays[0].resolve();
  env.engine.stop();
  await starting;
  await settle();
  assert.equal(env.engine.isRunning, false);
  assert.equal(env.engine.statusInterval, null);
  assert.equal(env.video.frameCallbacks.length, 0);
}

// 8. 1 つのフレームの描画で例外が出ても、描画ループは止まらない（save() も戻す。知らせは 1 回）
{
  const env = await loaded("A");
  await env.engine.start();
  await settle();
  assert.equal(env.video.frameCallbacks.length, 1);
  env.ctx.failNextDraw = true;
  env.video.frameCallbacks.shift()();
  assert.equal(env.ctx.depth, 0, "save() したまま残さない");
  assert.equal(env.video.frameCallbacks.length, 1, "次のフレームも予約する");
  env.ctx.failNextDraw = true;
  env.video.frameCallbacks.shift()();
  env.video.frameCallbacks.shift()();
  assert.ok(env.ctx.draws > 0, "その後のフレームは描く");
  assert.equal(env.consoleErrors.filter((m) => m.includes("口の描画エラー")).length, 1, "知らせは 1 回");
  env.engine.stop();
}

// 9. 別のページへ移る時（pagehide）は止めるだけで、片付けない（「戻る」でページがそのまま戻った時に、そのまま使える）
{
  const env = await loaded("A");
  await env.engine.start();
  await settle();
  assert.equal(env.windowListenerCount("beforeunload"), 0, "beforeunload では片付けない");
  env.dispatchWindow("pagehide");
  assert.equal(env.engine.isRunning, false, "別のページへ移る時は止める");
  assert.notEqual(env.video.src, "", "動画は外さない");
  assert.notEqual(env.engine.trackData, null, "データも残す");
  await env.engine.start();
  await settle();
  assert.equal(env.engine.isRunning, true, "戻った後に、もう一度始められる");

  // destroy() は、window のリスナーと ResizeObserver も外す
  env.engine.destroy();
  assert.equal(env.engine.isRunning, false);
  assert.equal(env.windowListenerCount("resize"), 0);
  assert.equal(env.windowListenerCount("pagehide"), 0);
  assert.equal(env.observers[0].disconnected, true);
}
// cleanup() は読み込み直しのたびに呼ばれる。リサイズの追従は外さない
{
  const env = await loaded("A");
  await env.engine.loadFiles(folder("B"));
  await settle();
  assert.equal(env.windowListenerCount("resize"), 1);
  assert.equal(env.windowListenerCount("pagehide"), 1);
  assert.equal(env.observers.length, 1);
  assert.equal(env.observers[0].disconnected, false);
  env.engine.stop();
}

// 10. 感度は 0〜100 にそろえ、数でない値は無視する。範囲の外の値でも、無音で口が開かない
{
  const env = setup({ options: { sensitivity: 500 } });
  assert.equal(env.engine.sensitivity, 100);
  for (const [value, expected] of [[200, 100], [-5, 0], [NaN, 0], ["abc", 0], [null, 0], ["70", 70], [35, 35]]) {
    env.engine.setSensitivity(value);
    assert.equal(env.engine.sensitivity, expected, String(value));
  }
}
for (const hq of [false, true]) {
  const env = await loaded("A");
  env.engine.setHQAudioEnabled(hq);
  env.engine.setSensitivity(200);
  for (let i = 0; i < 30; i += 1) {
    env.engine.lastMouthChange = -1e9;
    env.engine.processAudioData({ rms: 0, high: 0, low: 0 });
  }
  assert.equal(env.engine.mouthState, "closed", "無音なら口を閉じる（HQ=" + hq + "）");
}

// 11. 外から渡す音のデータ（TTS など）: rms だけでも「う」に偏らず、NaN を渡しても、その後に戻る
for (const hq of [false, true]) {
  const env = await loaded("A");
  env.engine.setHQAudioEnabled(hq);
  const states = [];
  for (let i = 0; i < 60; i += 1) {
    env.engine.lastMouthChange = -1e9;
    env.engine.processAudioData({ rms: 0.15 });
    states.push(env.engine.mouthState);
  }
  assert.ok(Number.isFinite(env.engine.smoothedHighRatio), "HQ=" + hq);
  assert.equal(states.at(-1), "open", "rms だけなら、ふつうの開いた口（HQ=" + hq + "）");
  env.engine.processAudioData({ rms: NaN, high: NaN, low: NaN });
  env.engine.processAudioData({ rms: "x", high: undefined, low: null });
  assert.ok(Number.isFinite(env.engine.volume), "HQ=" + hq);
  assert.ok(Number.isFinite(env.engine.smoothedHighRatio), "HQ=" + hq);
}

// 12. フォルダ選択以外の File（webkitRelativePath が無い）を渡しても落ちず、足りない物を知らせる
{
  const env = setup();
  await env.engine.loadFiles([
    { name: "a_mouthless_h264.mp4" },
    { name: "mouth_track.json", text: async () => "{}" },
    { name: "closed.png" },
    { name: "open.png" },
  ]);
  assert.match(lastStatus(env), /不足: mouth\/closed\.png, mouth\/open\.png/);
}

// 13. URL で指定したアセット（assets）: 読めれば自動で始まり、mouth_track.json が無い時は知らせて、データを残さない
{
  const httpFiles = { "/c/track.json": { content: JSON.stringify(goodTrack()) } };
  const assets = { video: "/c/v_mouthless_h264.mp4", track: "/c/track.json", mouth_closed: "/c/closed.png", mouth_open: "/c/open.png" };
  const ok = setup({ options: { assets }, httpFiles });
  await settle();
  assert.match(lastStatus(ok), /読み込み完了/);
  assert.equal(ok.engine.isRunning, true);
  ok.engine.stop();

  const missing = setup({ options: { assets: { ...assets, track: "/c/none.json" } }, httpFiles });
  await settle();
  assert.match(lastStatus(missing), /mouth_track\.json を読み込めません（HTTP 404）/);
  assert.equal(missing.engine.trackData, null);
  assert.equal(missing.engine.isRunning, false);
}

// 14. requestVideoFrameCallback から呼ばれた時は、画面に出るフレームの時刻（mediaTime）で口の位置を選ぶ
//     （currentTime は、画面に出るフレームより前のことがある）
{
  const frames = [0, 1, 2].map(() => ({ valid: true, quad: QUAD }));
  const env = await loaded("A", { track: goodTrack({ frames }) });
  await env.engine.start();
  await settle();
  env.video.currentTime = 0.02; // currentTime では 0 番目
  env.video.frameCallbacks.shift()(0, { mediaTime: 1 / 30 }); // 画面に出るのは 1 番目
  assert.equal(env.engine.lastFrameIndex, 1);
  // mediaTime が無い時（requestAnimationFrame の時など）は、今までどおり currentTime
  env.video.frameCallbacks.shift()(0, undefined);
  assert.equal(env.engine.lastFrameIndex, 0);
  env.engine.stop();
}
// フレームのちょうど始まりの時刻でも、1 つ前の番号にならない（assets23 と同じ 563712/23489 fps）。
// ブラウザの mediaTime はマイクロ秒に丸めた値なので、約半分のフレームで、始まりよりわずかに前になる
{
  const fps = 563712 / 23489;
  const frames = Array.from({ length: 367 }, () => ({ valid: true, quad: QUAD }));
  const env = await loaded("A", { track: goodTrack({ fps, frames }) });
  const wrong = [];
  for (let k = 0; k < frames.length; k += 1) {
    env.engine.renderFrame(Math.round(((k * 23489) / 563712) * 1e6) / 1e6);
    if (env.engine.lastFrameIndex !== k) wrong.push(k);
  }
  assert.deepEqual(wrong, []);
}

console.log("lipsync engine checks passed");
