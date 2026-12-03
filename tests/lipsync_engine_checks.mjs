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
      this.points = []; // 最後に描いた口の、描く先の点（moveTo・lineTo。clearRect で空にする）
    }
    save() {
      this.depth += 1;
    }
    restore() {
      this.depth -= 1;
    }
    setTransform() {}
    clearRect() {
      this.points = [];
    }
    beginPath() {}
    moveTo(x, y) {
      this.points.push([x, y]);
    }
    lineTo(x, y) {
      this.points.push([x, y]);
    }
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
          // 動画の大きさと長さ（検査の側で file() に書けば、それを使う。長さは、書かなければ分からないまま）
          this.videoWidth = (file && file.videoWidth) || 100;
          this.videoHeight = (file && file.videoHeight) || 100;
          this.duration = file && file.duration !== undefined ? file.duration : NaN;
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

// rest: 偽の動画の大きさ・長さ（videoWidth・videoHeight・duration）など
const file = (rel, { content = "", broken = false, ...rest } = {}) => ({
  name: rel.split("/").pop(),
  webkitRelativePath: rel,
  broken,
  text: async () => content,
  ...rest,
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
// 動画に付いているリスナーの数（種類ごと。0 の種類は出さない）
const videoListeners = (env) =>
  Object.fromEntries(Object.entries(env.video.listeners).filter(([, list]) => list.length).map(([type, list]) => [type, list.length]));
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
  // 残るのは、使っている動画（B）のエラーの見張りの 1 つだけ（A の読み込みを待つためのリスナーは残さない）
  assert.deepEqual(videoListeners(env), { error: 1 });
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

// 15. 必須のファイルが足りないフォルダを選び直した時も、前の再生・読み込みを止めて、前のデータを外す
//     （前は、足りない時は何もせずに抜けていて、読み込みの途中だった前のフォルダが、後から「読み込み完了」を出し、
//     選び直したフォルダのエラーの知らせを消していた）
const withoutOpen = (prefix) => folder(prefix).filter((f) => !f.webkitRelativePath.endsWith("mouth/open.png"));
for (const [label, files, message] of [
  ["open.png が無い", withoutOpen("B"), "不足: mouth/open.png"],
  ["空の一覧", [], "不足: *_mouthless.mp4, mouth_track.json, mouth/closed.png, mouth/open.png"],
]) {
  const env = await loaded("A");
  await env.engine.start();
  await settle();
  env.calls.length = 0;
  await env.engine.loadFiles(files);
  await settle();
  assert.deepEqual(callsOf(env, "status").map((c) => c.slice(1)), [["error", message]], label);
  assert.equal(env.engine.isRunning, false, label + ": 再生を止める");
  assert.equal(env.engine.trackData, null, label + ": 前のデータを外す");
  assert.equal(env.video.src, "", label + ": 動画も外す");
  assert.deepEqual(videoListeners(env), {}, label);
  assert.deepEqual(leakedUrls(env), [], label);
  await env.engine.start();
  assert.deepEqual(errorsOf(env), ["先にデータフォルダを選択してください"], label);
}
{
  const env = setup();
  const first = env.engine.loadFiles(folder("A"));
  const second = env.engine.loadFiles(withoutOpen("B"));
  await Promise.all([first, second]);
  await settle();
  assert.deepEqual(callsOf(env, "status").map((c) => c[2]), ["不足: mouth/open.png"], "前の読み込みの「読み込み完了」は届かない");
  assert.equal(env.engine.trackData, null);
  assert.deepEqual(videoListeners(env), {});
  assert.deepEqual(leakedUrls(env), []);
}

// 16. 同じ種類のファイルが 2 つ以上ある時（キャラクターのフォルダの親を選んだ時など）は、混ぜて読み込まずに知らせる
//     （前は、後から見つかった物を使い、2 体のファイルが混ざったまま「読み込み完了」になっていた）
const sprites = (dir, keys = ["closed", "open", "half", "e", "u"]) => keys.map((key) => file(`${dir}/${key}.png`));
for (const [label, files, pattern] of [
  ["2 体ぶん", [...folder("chars/A"), ...folder("chars/B")], /chars\/A\/mouth_track\.json と chars\/B\/mouth_track\.json/],
  ["2 体ぶん（片方に u.png が無い）", [...folder("chars/A"), ...folder("chars/B").filter((f) => f.name !== "u.png")], /chars\/A\/a_mouthless_h264\.mp4 と chars\/B\/a_mouthless_h264\.mp4/],
  ["2 体ぶん（片方は口の画像だけ）", [...folder("chars/A"), ...sprites("chars/B/mouth")], /chars\/A\/mouth\/open\.png と chars\/B\/mouth\/open\.png/],
  ["2 体ぶん（感情ごとの口）", [...folder("chars/A"), ...sprites("chars/B/mouth/Happy")], /chars\/A\/mouth\/open\.png と chars\/B\/mouth\/Happy\/open\.png/],
]) {
  const env = await loaded("X");
  env.calls.length = 0;
  await env.engine.loadFiles(files);
  await settle();
  assert.match(lastStatus(env), /どれを使うか決められません/, label);
  assert.match(lastStatus(env), pattern, label);
  assert.equal(env.engine.trackData, null, label);
  assert.ok(!env.created.some((url) => files.includes(env.urls.get(url))), label + ": 読み込まない");
}
// h264 の動画と、そうでない動画が 1 つずつなら、今までどおり h264 の方を使う（本体が書き出すフォルダは、この形）
{
  const env = setup();
  await env.engine.loadFiles([file("A/a_mouthless.mp4"), ...folder("A")]);
  await settle();
  assert.match(lastStatus(env), /読み込み完了/);
  assert.equal(env.urls.get(env.engine.videoUrl).name, "a_mouthless_h264.mp4");
  env.engine.stop();
}

// 16b. 本体（MotionPNGTuber）の「感情ごとの口」（mouth/ の下のフォルダごとに 1 組）も読める。
//      ふだんの顔の組を 1 つ選び、ほかの組の画像を混ぜない。open.png の無いフォルダ（控えなど）は組にしない
const usedSprites = (env) =>
  Object.fromEntries(Object.entries(env.engine.mouthSpriteUrls).map(([key, url]) => [key, env.urls.get(url).webkitRelativePath]));
const base = (dir) => folder(dir).filter((f) => !f.webkitRelativePath.includes("/mouth/"));
for (const [label, files, dir, keys] of [
  ["mouth/ の直下と、感情ごとの組", [...folder("A"), ...sprites("A/mouth/Happy")], "A/mouth"],
  ["Neutral の組", [...base("A"), ...sprites("A/mouth/Happy"), ...sprites("A/mouth/Neutral")], "A/mouth/Neutral"],
  ["Default の組（mouth/ の直下より先）", [...folder("A"), ...sprites("A/mouth/Default", ["closed", "open"])], "A/mouth/Default", ["closed", "open"]],
  ["日本語の名前（通常）", [...base("A"), ...sprites("A/mouth/笑顔"), ...sprites("A/mouth/通常")], "A/mouth/通常"],
  ["名前に含む（MyNormal）", [...base("A"), ...sprites("A/mouth/Angry"), ...sprites("A/mouth/MyNormal")], "A/mouth/MyNormal"],
  ["ふだんの顔の組が無い時は、名前順で最初の組", [...base("A"), ...sprites("A/mouth/Sad"), ...sprites("A/mouth/Happy")], "A/mouth/Happy"],
  ["ほかの組の画像を混ぜない", [...base("A"), ...sprites("A/mouth/Angry", ["closed", "open"]), ...sprites("A/mouth/Happy")], "A/mouth/Angry", ["closed", "open"]],
  ["mouth/ の中の古い控え（open.png が無い）", [...folder("A"), file("A/mouth/old/closed.png")], "A/mouth"],
  ["mouth/ の 2 段下は組にしない", [...folder("A"), ...sprites("A/mouth/Happy/v1")], "A/mouth"],
  ["mouth 以外の backup_mouth/ は見ない", [...folder("A"), ...sprites("A/backup_mouth")], "A/mouth"],
]) {
  const env = setup();
  await env.engine.loadFiles(files);
  await settle();
  assert.match(lastStatus(env), /読み込み完了/, label);
  const expected = Object.fromEntries((keys || ["closed", "open", "half", "e", "u"]).map((key) => [key, `${dir}/${key}.png`]));
  assert.deepEqual(usedSprites(env), expected, label);
  env.engine.stop();
}
// 選んだ組に closed.png が無い時は、その組のフォルダの名前で知らせる
{
  const env = setup();
  await env.engine.loadFiles([...base("A"), ...sprites("A/mouth/Happy", ["open"]), ...sprites("A/mouth/Sad")]);
  await settle();
  assert.equal(lastStatus(env), "不足: mouth/Happy/closed.png");
}
// 組が 1 つも無い時も、mouth/ の下の 2 段目より深いフォルダ（mouth/Happy/v1/ など）の画像は使わない（本体も見ない深さ）。
// 前は、組が無い時は、どの深さの画像も集めていたため、2 段下の画像で「読み込み完了」になり、別々のフォルダの画像が混ざっていた。
// mouth という名前のフォルダがあれば、backup_mouth/ などの画像は数えない（組を選ぶ時と同じ）
for (const [label, files, expected] of [
  ["2 段下にしか無い", [...base("A"), ...sprites("A/mouth/Happy/v1")], "不足: mouth/closed.png, mouth/open.png"],
  ["2 段下の別々のフォルダ", [...base("A"), ...sprites("A/mouth/Happy/v1", ["open"]), ...sprites("A/mouth/Sad/v2", ["closed"])], "不足: mouth/closed.png, mouth/open.png"],
  ["closed.png は mouth/、open.png は 2 段下", [...base("A"), ...sprites("A/mouth", ["closed"]), ...sprites("A/mouth/Happy/v1", ["open"])], "不足: mouth/open.png"],
  ["backup_mouth/ の closed.png は数えない", [...base("A"), ...sprites("A/mouth", ["half"]), ...sprites("A/backup_mouth", ["closed"])], "不足: mouth/closed.png, mouth/open.png"],
]) {
  const env = setup();
  await env.engine.loadFiles(files);
  await settle();
  assert.equal(lastStatus(env), expected, label);
  assert.equal(env.engine.trackData, null, label);
  assert.equal(env.created.length, 0, label + ": 読み込まない");
}

// 17. 読み込んだ後に動画のエラーになった時（再生の途中で壊れたところに来た・HTTP で取れなくなった時など）は、
//     止めて、データを外して知らせる（onFileStatus。alert になる onError は使わない）。
//     前は、読み込みを待つ間しか見ておらず、「再生中」のまま、知らせも出なかった
const breakVideo = (env) => {
  env.video.error = { code: 3, message: "PIPELINE_ERROR_DECODE" };
  env.video.paused = true;
  env.video.dispatch("error");
};
{
  const env = await loaded("A");
  await env.engine.start();
  await settle();
  env.calls.length = 0;
  breakVideo(env);
  await settle();
  assert.equal(env.engine.isRunning, false);
  assert.deepEqual(playingOf(env), [false], "「開始」を押せる状態に戻す");
  assert.equal(env.engine.statusInterval, null, "状態表示のタイマーも止める");
  assert.match(lastStatus(env), /^動画のエラー: .*PIPELINE_ERROR_DECODE.*データフォルダを選び直してください$/);
  assert.deepEqual(errorsOf(env), [], "alert（onError）は出さない");
  assert.equal(env.engine.trackData, null);
  assert.equal(env.video.src, "");
  assert.deepEqual(videoListeners(env), {});
  assert.deepEqual(leakedUrls(env), []);
  await env.engine.start();
  assert.deepEqual(errorsOf(env), ["先にデータフォルダを選択してください"], "読めなくなった動画で「開始」しない");
}
{
  // URL で指定したアセット（assets）では、ページを開き直すよう知らせる
  const httpFiles = { "/c/track.json": { content: JSON.stringify(goodTrack()) } };
  const assets = { video: "/c/v_mouthless_h264.mp4", track: "/c/track.json", mouth_closed: "/c/closed.png", mouth_open: "/c/open.png" };
  const env = setup({ options: { assets }, httpFiles });
  await settle();
  assert.equal(env.engine.isRunning, true);
  breakVideo(env);
  await settle();
  assert.equal(env.engine.isRunning, false);
  assert.match(lastStatus(env), /^動画のエラー: .*ページを開き直してください$/);
}
{
  // 読み込みの途中（動画の準備ができた後、mouth_track.json を読む間）に動画のエラーになった時も、「読み込み完了」にしない
  const env = setup();
  let finishText = null;
  const files = folder("A").map((f) =>
    f.name === "mouth_track.json" ? { ...f, text: () => new Promise((done) => (finishText = () => done(JSON.stringify(goodTrack())))) } : f
  );
  const loading = env.engine.loadFiles(files);
  await settle();
  assert.equal(typeof finishText, "function", "mouth_track.json を読んでいる");
  breakVideo(env);
  finishText();
  await loading;
  await settle();
  assert.deepEqual(callsOf(env, "status").map((c) => c[1]), ["error"]);
  assert.match(lastStatus(env), /^動画のエラー: /);
  assert.equal(env.engine.trackData, null);
  assert.deepEqual(leakedUrls(env), []);
}
{
  // 次のフォルダに読み込み直した後に、前の動画のエラーが届いても、使っている物は外さない
  const env = await loaded("A");
  const previousWatcher = env.video.listeners.error[0];
  await env.engine.loadFiles(folder("B"));
  await settle();
  env.calls.length = 0;
  previousWatcher({ type: "error" });
  assert.deepEqual(callsOf(env, "status"), []);
  assert.notEqual(env.engine.trackData, null);
  env.engine.stop();
}

// 18. HQ Audio: 同じ大きさの声が続いても（のばした「あー」や、一定の値を渡す TTS）、声の途中で口を閉じない。
//     前は、感度 50・rms 0.15 で約 5 秒（ここでは 320 回目ほど）で閉じていた
function hqFeeder(env) {
  env.engine.setHQAudioEnabled(true);
  // rmsAt(秒) の音を、1 秒に 60 回（audio-worklet.js と同じ）渡して、口の状態の列を返す
  return (rmsAt, seconds) => {
    const states = [];
    for (let i = 0; i < seconds * 60; i += 1) {
      env.engine.lastMouthChange = -1e9;
      env.engine.processAudioData({ rms: rmsAt(i / 60) });
      states.push(env.engine.mouthState);
    }
    return states;
  };
}
{
  const feed = hqFeeder(await loaded("A"));
  const steady = feed(() => 0.15, 15);
  assert.ok(steady.slice(12).every((s) => s !== "closed"), "一定の声の 15 秒の間、閉じない");
  assert.equal(feed(() => 0.002, 0.5).at(-1), "closed", "声が止まれば閉じる");
  // 息つぎ（短い無音）の後は、また長くのばせる
  const shimmer = feed((t) => 0.15 * (1 + 0.05 * Math.sin(2 * Math.PI * 5 * t)), 15);
  const openRatio = shimmer.filter((s) => s !== "closed").length / shimmer.length;
  assert.ok(openRatio > 0.9, "声の大きさが ±5% 揺れても、ほとんど閉じない: " + openRatio);
  assert.equal(feed(() => 0.002, 0.5).at(-1), "closed");
}
{
  // 背景の雑音が急に大きくなった時は、しばらく口が動いても、やがて閉じる（雑音に反応し続けない）
  const feed = hqFeeder(await loaded("A"));
  feed(() => 0.003, 5);
  const noise = feed((t) => 0.02 * (1 + 0.05 * Math.sin(2 * Math.PI * 3 * t)), 20);
  assert.ok(noise.slice(-10 * 60).every((s) => s === "closed"), "雑音が増えて 10 秒たったら、もう動かない");
}
{
  // 話し声（音節の間が弱い）では、今までどおり、音節の間ごとに口を閉じる
  const feed = hqFeeder(await loaded("A"));
  const speech = feed((t) => ((t * 4) % 1 < 0.67 ? 0.15 : 0.01), 10);
  for (let start = 2 * 60; start < speech.length; start += 15) {
    assert.ok(speech.slice(start, start + 15).includes("closed"), "音節の間で閉じる: " + start / 60 + " 秒");
  }
}

// 19. mouth_track.json の大きさ（width・height。口の位置を調べた動画の大きさ）と、動画の大きさが違う時は、
//     本体（MotionPNGTuber）と同じく、口の位置を動画の大きさに合わせる（前は、そのまま使い、動画だけを縮めると口がずれていた）。
//     縦横の比が違う時・動画の方が長い時は、読み込みの知らせに書く
const drawnPoints = (env) => {
  env.engine.renderFrame(0);
  return env.ctx.points.map(([x, y]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000]);
};
// 口の 4 つの点 q0〜q3 を、2 つの三角形（q0 q1 q2・q0 q2 q3）で描く
const triangles = ([q0, q1, q2, q3]) => [q0, q1, q2, q0, q2, q3];
const scaled = (sx, sy, quad = QUAD) => triangles(quad.map(([x, y]) => [x * sx, y * sy]));
for (const [label, track, video, expected, note] of [
  ["同じ大きさ", goodTrack(), {}, scaled(1, 1), null],
  ["動画だけ半分に縮めた", goodTrack({ width: 200, height: 200 }), {}, scaled(0.5, 0.5), null],
  ["大きい動画", goodTrack(), { videoWidth: 300, videoHeight: 300 }, scaled(3, 3), null],
  ["width・height が無い（前と同じ）", goodTrack({ width: undefined, height: undefined }), {}, scaled(1, 1), null],
  ["width・height が正しくない（前と同じ）", goodTrack({ width: "x", height: 0 }), {}, scaled(1, 1), null],
  ["縦横の比が違う", goodTrack({ width: 100, height: 50 }), {}, scaled(1, 2), /mouth_track\.json は 100x50 で、動画と縦横の比が違います/],
  [
    "キャリブレーションは、mouth_track.json の座標で当ててから合わせる",
    goodTrack({ width: 200, height: 200, calibrationApplied: true, calibration: { offset: [6, 0], scale: 1, rotation: 0 } }),
    {},
    scaled(0.5, 0.5, QUAD.map(([x, y]) => [x + 6, y])),
    null,
  ],
]) {
  const env = await loaded("A", { track, video });
  assert.deepEqual(drawnPoints(env), expected, label);
  if (note) assert.match(lastStatus(env), note, label);
  else assert.doesNotMatch(lastStatus(env), /縦横の比/, label);
}
{
  // 動画（2 秒・30fps で 60 フレームぶん）の方が、mouth_track.json より 2 フレーム以上長い時だけ知らせる
  const frames = (n) => Array.from({ length: n }, () => ({ valid: true, quad: QUAD }));
  for (const [trackFrames, shown] of [[58, true], [59, false], [60, false], [61, false]]) {
    const env = await loaded("A", { track: goodTrack({ frames: frames(trackFrames) }), video: { duration: 2 } });
    assert.match(lastStatus(env), /^読み込み完了/);
    const pattern = new RegExp(`動画は 60 フレームぶんの長さで、mouth_track\\.json の ${trackFrames} フレームより長いため、動画の終わりの ${60 - trackFrames} フレームほどは`);
    assert.equal(pattern.test(lastStatus(env)), shown, trackFrames + " フレーム: " + lastStatus(env));
  }
  // 長さが分からない動画（ライブなど）では知らせない
  const env = await loaded("A", { track: goodTrack({ frames: frames(10) }), video: { duration: Infinity } });
  assert.doesNotMatch(lastStatus(env), /フレームぶんの長さ/);
}

console.log("lipsync engine checks passed");
