import {Machine, SAMPLES, BUTTONS, validSave} from './core.js';

const $ = selector => document.querySelector(selector);
const player = $('#player');
const screen = $('canvas');
const ctx = screen.getContext('2d', {alpha: false});
const keyMap = {
  ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
  KeyX: 'A', KeyZ: 'B', Enter: 'start', Space: 'select', Backspace: 'select',
};
const padButtons = {A: 0, B: 1, select: 8, start: 9, up: 12, down: 13, left: 14, right: 15};
const padUI = Object.fromEntries(BUTTONS.map(k => [k, $('[data-key="' + k + '"]')]));
const SAVE_KEY = 'blue-dash.gbc.sram.v1';
let machine, frame, audio, output, image, startClock, audioTime;
let running = false, loading = false, muted = false, dirty = false;
let lastSave = null, storageValue = null;
const held = new Map();
const pressedAt = new Map();
let gamepadAvailable = !!navigator.getGamepads;

function notice(text) { $('#notice').textContent = text; }

function loadSave() {
  try {
    storageValue = localStorage.getItem(SAVE_KEY);
    if (storageValue === null) return null;
    const bytes = Uint8Array.from(atob(storageValue), c => c.charCodeAt(0));
    if (validSave(bytes)) return bytes;
  } catch {
    notice('ブラウザの保存領域を利用できません。記録は終了前にゲーム情報から書き出してください。');
    return null;
  }
  notice('以前の記録を読み込めません。元のデータは上書きしません。');
  storageValue = undefined;
  return null;
}

function persist() {
  if (!dirty) return;
  const bytes = machine.readSave();
  // A game write can span several frames. Never commit a partial record.
  if (!validSave(bytes)) return;
  dirty = false;
  lastSave = bytes;
  try {
    if (localStorage.getItem(SAVE_KEY) !== storageValue) {
      notice('保存先に別の記録があります。上書きを避けたため、ゲーム情報から書き出してください。');
      return;
    }
    const text = btoa(String.fromCharCode(...bytes));
    localStorage.setItem(SAVE_KEY, text);
    storageValue = text;
  } catch {
    notice('自動保存できません。ゲーム情報から記録を書き出せます。');
  }
}

$('#export').onclick = () => {
  if (!lastSave) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([lastSave], {type: 'application/octet-stream'}));
  link.download = 'BlueDash.sav';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
};

$('#about-version').textContent = $('#version').textContent;
const shots = Array.from(document.querySelectorAll('.thumbnails button'));
let selectedShot = shots.findIndex(b => b.getAttribute('aria-pressed') === 'true');
function showShot(index) {
  shots[selectedShot].setAttribute('aria-pressed', 'false');
  selectedShot = (index + shots.length) % shots.length;
  const button = shots[selectedShot];
  const img = button.querySelector('img');
  button.setAttribute('aria-pressed', 'true');
  const preview = $('#screenshot');
  preview.src = img.src;
  preview.alt = img.alt;
  if (preview.getBoundingClientRect().top < $('#guide .bar').getBoundingClientRect().bottom) {
    $('#guide').scrollTop = 0;
  }
  $('#shot-name').textContent = button.getAttribute('aria-label');
  $('#shot-count').textContent = (selectedShot + 1) + ' / ' + shots.length;
}
shots.forEach((button, index) => { button.onclick = () => showShot(index); });
$('#previous-shot').onclick = () => showShot(selectedShot - 1);
$('#next-shot').onclick = () => showShot(selectedShot + 1);
$('#guide').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  showShot(selectedShot + (e.key === 'ArrowLeft' ? -1 : 1));
  if (shots.includes(e.target)) shots[selectedShot].focus({preventScroll: true});
});

function openPanel(panel) {
  if (running) pause();
  if (panel.id === 'about') {
    const save = lastSave || loadSave();
    if (save) lastSave = save;
    $('#export').disabled = !save;
    $('#save-info').textContent = save ? 'GBC用のセーブデータ（8 KiB）をダウンロードします。' :
      '手動プレイで曲をクリアすると記録を書き出せます。';
  }
  panel.showModal();
  panel.scrollTop = 0;
  panel.scrollTop = 0;
}
for (const b of document.querySelectorAll('[data-open]')) {
  b.onclick = () => openPanel(document.getElementById(b.dataset.open));
}
for (const b of document.querySelectorAll('[data-close]')) {
  b.onclick = () => b.closest('dialog').close();
}
for (const panel of document.querySelectorAll('.panel')) {
  panel.onclick = event => {
    if (event.target !== panel) return;
    const r = panel.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) panel.close();
  };
}

// Keep at least one GBC frame for quick taps, including two fingers on the same key.
function input(id, key) {
  if (!running || !key || held.has(id)) return;
  held.set(id, key);
  if (!pressedAt.has(key)) machine.press(key, true);
  pressedAt.set(key, machine.target);
  padUI[key].classList.add('held');
}
function release(id) { held.delete(id); }
function poll() {
  let pad;
  if (gamepadAvailable) {
    try {
      pad = Array.from(navigator.getGamepads()).find(p => p?.mapping === 'standard');
    } catch {
      // An embedding site can disable gamepads. The keyboard and touch still work.
      gamepadAvailable = false;
    }
  }
  for (const key of BUTTONS) {
    const id = 'pad-' + key;
    if (pad?.buttons[padButtons[key]]?.pressed) input(id, key);
    else release(id);
  }
  for (const [key, at] of pressedAt) {
    if (machine.target - at < 70224 || Array.from(held.values()).includes(key)) continue;
    machine.press(key, false);
    pressedAt.delete(key);
    padUI[key].classList.remove('held');
  }
}
function resetKeys() {
  held.clear();
  pressedAt.clear();
  for (const key of BUTTONS) {
    machine?.press(key, false);
    padUI[key].classList.remove('held');
  }
}
window.addEventListener('keydown', e => {
  if (!running || e.altKey || e.metaKey || e.ctrlKey || !Object.hasOwn(keyMap, e.code)) return;
  if (e.target.closest('button') && ['Space', 'Enter'].includes(e.code)) return;
  e.preventDefault();
  if (!e.repeat) input(e.code, keyMap[e.code]);
});
window.addEventListener('keyup', e => release(e.code));
for (const [key, b] of Object.entries(padUI)) {
  b.onpointerdown = e => {
    if (!running || e.button !== 0) return;
    e.preventDefault();
    b.setPointerCapture(e.pointerId);
    input(e.pointerId, key);
  };
  b.onlostpointercapture = b.onpointercancel = b.onpointerup = e => release(e.pointerId);
  b.oncontextmenu = e => e.preventDefault();
  b.onclick = e => {
    if (e.detail === 0) { input('activate', key); release('activate'); }
    if (running) screen.focus({preventScroll: true});
  };
}

function enableSound() {
  if (!audio) {
    audio = new AudioContext({latencyHint: 'interactive'});
    output = audio.createGain();
    output.gain.value = muted ? 0 : .8;
    const dc = audio.createBiquadFilter();
    dc.type = 'highpass';
    dc.frequency.value = 20;
    output.connect(dc).connect(audio.destination);
  }
  return audio.resume();
}

function enqueue(bytes) {
  if (muted) return;
  const now = audio.currentTime;
  // Keep the queue short and recover instead of replaying late buffers after a stall.
  if (audioTime < now + .002 || audioTime > now + .085) audioTime = now + .026;
  const block = audio.createBuffer(2, SAMPLES, audio.sampleRate);
  for (let i = 0; i < 2; i++) {
    const samples = block.getChannelData(i);
    for (let k = 0; k < SAMPLES; k++) samples[k] = bytes[2*k+i] / 255;
  }
  const source = audio.createBufferSource();
  source.buffer = block;
  source.connect(output);
  source.start(audioTime);
  audioTime += block.duration;
}

function tick() {
  if (!running) return;
  try {
    const now = audio.currentTime;
    // Do not make a long frame (e.g. resizing the window) skip a whole phrase.
    const elapsed = Math.min(now - startClock, .05);
    if (audio.state !== 'running') {
      pause();
      return;
    }
    poll();
    if (elapsed > 0 && machine.advance(elapsed, enqueue)) ctx.putImageData(image, 0, 0);
    startClock = now;
    if (machine.saveChanged()) dirty = true;
    persist();
    // Drive the core from the sound clock even on slow or high-refresh displays.
    frame = setTimeout(tick, 7);
  } catch (error) {
    failed(error);
  }
}

function overlay(message, canResume) {
  $('#message').textContent = message;
  $('#resume').hidden = !canResume;
  $('#cover').hidden = false;
  $('#freeze').disabled = true;
}
function pause() {
  if (!running) return;
  running = false;
  clearTimeout(frame);
  resetKeys();
  persist();
  audio.suspend().catch(() => {});
  overlay('一時停止中', true);
  $('#resume').focus({preventScroll: true});
}
function begin() {
  if (!player.open || document.hidden || $('.panel[open]')) {
    audio.suspend();
    overlay('一時停止中', true);
    return;
  }
  running = true;
  $('#freeze').disabled = false;
  $('#cover').hidden = true;
  startClock = audio.currentTime;
  audioTime = 0;
  screen.focus({preventScroll: true});
  tick();
}
function failed(error) {
  console.error(error);
  running = false;
  clearTimeout(frame);
  resetKeys();
  audio?.suspend().catch(() => {});
  overlay('起動できませんでした。通信環境と音声設定を確認してください。', true);
  $('#resume').textContent = '再試行';
}
async function play() {
  if (running || loading) return;
  loading = true;
  overlay('読み込み中…', false);
  if (!player.open) player.showModal();
  try {
    const sound = enableSound();
    if (!machine) {
      const [mod, rom] = await Promise.all([
        window.Binjgb({print: () => {}}),
        fetch($('#rom').href, {cache: 'no-cache'}).then(r => {
          if (!r.ok) throw new Error('ROM: ' + r.status);
          return r.arrayBuffer();
        }), sound,
      ]);
      lastSave = loadSave();
      machine = new Machine(mod, new Uint8Array(rom), audio.sampleRate, lastSave);
      image = new ImageData(machine.pixels, 160, 144);
      $('#play-text').textContent = 'プレイを再開';
    } else await sound;
    $('#resume').textContent = 'プレイを再開';
    begin();
  } catch (error) {
    failed(error);
  } finally {
    loading = false;
  }
}
$('#play').onclick = $('#resume').onclick = play;
$('#freeze').onclick = pause;
$('#leave').onclick = () => { pause(); player.close(); };
player.onclose = () => {
  pause();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
};
player.oncancel = () => pause();
$('#sound').onclick = () => {
  muted = !muted;
  if (output) output.gain.setTargetAtTime(muted ? 0 : .8, audio.currentTime, .006);
  $('#sound').setAttribute('aria-pressed', String(!muted));
  if (running) screen.focus({preventScroll: true});
};
$('#expand').hidden = !document.fullscreenEnabled;
$('#expand').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch { notice('この環境では全画面にできません。'); }
  if (running) screen.focus({preventScroll: true});
};
window.addEventListener('blur', resetKeys);
window.addEventListener('pagehide', pause);
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
