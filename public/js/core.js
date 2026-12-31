// 공통: 서버 통신, 칩 표시, 효과음, 배팅 입력, 카드 그리기
'use strict';
const C = window.C = { games: {}, state: { token: '', name: '', born: 0, chips: 0 }, MAX_BET: 200, cleanup: null };
const $ = (s, r = document) => r.querySelector(s);
function el(tag, cls, text, on) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  if (on) e.addEventListener('click', on);
  return e;
}
const won = n => `${Number(n).toLocaleString('ko-KR')}칩`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), b => (b % 36).toString(36)).join('');

// ── 저장된 로그인 ──
const AUTH = 'casino-auth';
C.loadAuth = () => { try { return JSON.parse(localStorage.getItem(AUTH)) || {}; } catch { return {}; } };
C.saveAuth = () => { try { localStorage.setItem(AUTH, JSON.stringify({ name: C.state.name, token: C.state.token, born: C.state.born })); } catch {} };
C.clearAuth = () => { try { localStorage.removeItem(AUTH); } catch {} };

// ── 서버 통신 ──
C.rawApi = async body => {
  let r;
  try { r = await fetch('/api/game', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
  catch { const e = new Error('연결할 수 없어요. 잠시 뒤에 다시 해 주세요.'); e.status = 0; throw e; }
  let j;
  try { j = await r.json(); } catch { const e = new Error('서버 응답을 읽을 수 없어요.'); e.status = r.status; throw e; }
  j.status = r.status;
  return j;
};
C.api = async (rawBody, retry = true) => {
  const { defer, ...body } = rawBody; // defer: 연출이 끝난 뒤에 칩 표시를 바꾸려고 미룸
  const j = await C.rawApi({ token: C.state.token, ...body });
  if (j.removed) { C.logout('이 계정은 삭제되었어요.'); throw Object.assign(new Error('계정이 삭제되었어요.'), { status: 410 }); }
  if (j.moved && retry) { // 마스터가 이름을 바꿔 준 경우: 새 이름으로 이어서
    Object.assign(C.state, { name: j.moved.name, born: j.moved.born, token: j.moved.token }); C.saveAuth();
    $('#whoName').textContent = C.displayName(C.state.name);
    return C.api(rawBody, false);
  }
  if (j.status === 401) { C.logout('다시 로그인해 주세요.'); throw Object.assign(new Error('다시 로그인해 주세요.'), { status: 401 }); }
  if (j.status >= 400 || j.error) throw Object.assign(new Error(j.error || '오류가 났어요.'), { status: j.status });
  if (typeof j.chips === 'number' && !defer) C.setChips(j.chips);
  if(j.casinoHours){C.state.casinoHours=j.casinoHours;C.state.casinoHoursAt=performance.now();C.updateHours?.();}
  if(j.rankEmoji) C.applyRankEmoji(j.rankEmoji);
  if(C.onLoanState && j.loanStatus) C.onLoanState(j.loanStatus);
  if (C.onItemState && (j.preferences || j.effects || j.duels)) C.onItemState(j);
  return j;
};
C.logout = msg => { C.clearAuth(); C.state.token = ''; if (C.cleanup) { try { C.cleanup(); } catch {} } C.cleanup = null; if (C.onLogout) C.onLogout(msg); };

// 주간 이모지는 표시 전용. 로그인명, 상대 선택 값, 게임 상태 키는 그대로 유지.
let badgeTimer=0,badgeUntil=0;
C.rankEmojiRev=0;
C.displayName=name=>{
  const b=C.state.rankEmoji;
  const emoji=b&&performance.now()<badgeUntil&&Object.hasOwn(b.names,name)?b.names[name]:'';
  return emoji?emoji+' '+name:name;
};
function drawBadgeName(){const target=$('#whoName');if(target)target.textContent=C.displayName(C.state.name);}
C.applyRankEmoji=b=>{
  const old=C.state.rankEmoji;
  if(old&&old.now>b.now)return;
  if(!old||old.cutoff!==b.cutoff||JSON.stringify(old.names)!==JSON.stringify(b.names))C.rankEmojiRev++;
  C.state.rankEmoji=b;badgeUntil=performance.now()+Math.max(0,b.expires-b.now);
  clearTimeout(badgeTimer);drawBadgeName();
  badgeTimer=setTimeout(()=>{C.rankEmojiRev++;drawBadgeName();},Math.max(0,b.expires-b.now));
};
C.resetRankEmoji=()=>{clearTimeout(badgeTimer);badgeUntil=0;delete C.state.rankEmoji;C.rankEmojiRev++;drawBadgeName();};

// ── 칩 표시 ──
C.setChips = n => {
  const old = C.state.chips; C.state.chips = n;
  const box = $('#chips'), num = $('#chipNum');
  if (!num) return;
  num.textContent = Number(n).toLocaleString('ko-KR');
  if (n > old) { box.classList.remove('up'); void box.offsetWidth; box.classList.add('up'); }
};

// ── 알림 ──
C.toast = (msg, ms = 2600) => {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = el('div', 'toast', msg); document.body.append(t);
  setTimeout(() => t.remove(), ms);
};

// ── 효과음 (파일 없이 소리를 만들어 냄) ──
let ac = null, muted = false;
try { muted = localStorage.getItem('casino-mute') === '1'; } catch {}
const actx = () => { if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch {} } if (ac && ac.state === 'suspended') ac.resume(); return ac; };
function tone(freq, t0, dur, type = 'sine', vol = .15, slide = 0) {
  const a = actx(); if (!a || muted) return;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, a.currentTime + t0);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), a.currentTime + t0 + dur);
  g.gain.setValueAtTime(vol, a.currentTime + t0); g.gain.exponentialRampToValueAtTime(.0001, a.currentTime + t0 + dur);
  o.connect(g).connect(a.destination); o.start(a.currentTime + t0); o.stop(a.currentTime + t0 + dur + .02);
}
function noise(t0, dur, vol = .3, hp = 800) {
  const a = actx(); if (!a || muted) return;
  const buf = a.createBuffer(1, Math.floor(a.sampleRate * dur), a.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
  const s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
  s.buffer = buf; f.type = 'highpass'; f.frequency.value = hp; g.gain.value = vol;
  s.connect(f).connect(g).connect(a.destination); s.start(a.currentTime + t0);
}
C.sfx = name => {
  switch (name) {
    case 'room_join': tone(660, 0, .14, 'sine', .17); tone(880, .16, .22, 'sine', .17); break;
    case 'room_full': tone(660, 0, .12, 'sine', .2); tone(880, .14, .12, 'sine', .2); tone(1047, .28, .3, 'sine', .2); break;
    case 'chip': tone(1800, 0, .06, 'square', .06); tone(1200, .04, .08, 'square', .05); break;
    case 'click': tone(900, 0, .04, 'square', .05); break;
    case 'card': noise(0, .07, .25, 2500); break;
    case 'dice_shake': for(let i=0;i<10;i++)noise(i*.075,.035,.14,900+i*30); break;
    case 'spin': for (let i = 0; i < 6; i++) tone(500 + i * 40, i * .07, .05, 'square', .04); break;
    case 'stop': tone(220, 0, .12, 'triangle', .2); break;
    case 'win': [523, 659, 784, 1047].forEach((f, i) => tone(f, i * .09, .22, 'triangle', .16)); break;
    case 'jackpot': for (let i = 0; i < 14; i++) tone(700 + (i % 4) * 220, i * .07, .15, 'square', .1); break;
    case 'lose': tone(300, 0, .3, 'sawtooth', .1, -180); break;
    case 'bang': noise(0, .35, .7, 200); tone(120, 0, .25, 'sawtooth', .25, -80); break;
    case 'dry': tone(2200, 0, .03, 'square', .08); noise(0, .04, .15, 4000); break;
  }
};
C.toggleMute = () => { muted = !muted; try { localStorage.setItem('casino-mute', muted ? '1' : '0'); } catch {} return muted; };
C.isMuted = () => muted;

// ── 번쩍이는 효과 ──
C.confetti = (n = 36) => {
  const box = el('div'); box.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:120;overflow:hidden';
  const cols = ['var(--neon)', 'var(--gold2)', 'var(--user-accent,#ff2bb0)', 'var(--cream)', 'var(--ok)'];
  for (let i = 0; i < n; i++) {
    const p = el('i'); const s = 6 + Math.random() * 8;
    p.style.cssText = `position:absolute;top:-20px;left:${Math.random() * 100}%;width:${s}px;height:${s * 1.6}px;background:${cols[i % cols.length]};border-radius:2px;opacity:.95;transition:transform ${1.6 + Math.random() * 1.4}s ease-in,top ${1.6 + Math.random()}s ease-in`;
    box.append(p);
    requestAnimationFrame(() => requestAnimationFrame(() => { p.style.top = '105%'; p.style.transform = `translateX(${(Math.random() - .5) * 160}px) rotate(${Math.random() * 720}deg)`; }));
  }
  document.body.append(box); setTimeout(() => box.remove(), 3400);
};

// ── 배팅 입력: 빠른 선택 + 직접 입력 (한 판에 최대 200칩) ──
C.betInput = (root, { label = '걸 칩', onGo, goText = '시작하기', start = 10 } = {}) => {
  const wrap = el('div', 'bet'), max = () => Math.min(C.MAX_BET, Math.max(1, C.state.chips));
  const quick = el('div', 'q'), amt = el('div', 'amt'), input = el('input'), go = el('button', 'btn', goText);
  input.type = 'number'; input.inputMode = 'numeric'; input.min = 1; input.value = Math.min(start, max()); input.setAttribute('aria-label', label);
  const set = v => { v = Math.max(1, Math.min(max(), Math.floor(Number(v)) || 1)); input.value = v; mark(); };
  const mark = () => quick.querySelectorAll('button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) === Number(input.value)));
  for (const v of [10, 25, 50, 100, 200]) { const b = el('button', null, String(v), () => { C.sfx('chip'); set(v); }); b.dataset.v = v; quick.append(b); }
  const minus = el('button', null, '−', () => { C.sfx('click'); set(Number(input.value) - 10); }), plus = el('button', null, '+', () => { C.sfx('click'); set(Number(input.value) + 10); });
  input.addEventListener('input', mark);
  amt.append(minus, input, plus);
  wrap.append(quick, amt, el('div', 'cap', `한 판에 ${C.MAX_BET}칩까지 걸 수 있어요`), go);
  go.addEventListener('click', () => {
    const n = Number(input.value);
    if (!Number.isInteger(n) || n < 1) return C.toast('1칩부터 숫자로 적어 주세요.');
    if (n > C.MAX_BET) return C.toast(`한 판에 ${C.MAX_BET}칩까지만 걸 수 있어요.`);
    if (n > C.state.chips) return C.toast('칩이 모자라요.');
    onGo(n);
  });
  mark(); root.append(wrap);
  return { set, input, go };
};

// ── 카드 ──
const SUITS = ['♠', '♥', '♦', '♣'], RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
C.card = c => {
  if (c < 0) return el('div', 'pcard back', '?');
  const s = Math.floor(c / 13) % 4, r = RANKS[c % 13], d = el('div', 'pcard' + (s === 1 || s === 2 ? ' red' : ''));
  d.append(el('span', 'r', `${r}${SUITS[s]}`), el('span', 'c', SUITS[s]), el('span', 'r b', `${r}${SUITS[s]}`));
  return d;
};

// ── 게임 화면 틀 ──
C.gameFrame = (title, onBack) => {
  const v = $('#view'); v.innerHTML = ''; v.scrollTop = 0;
  const bar = el('div', 'gbar'), back = el('button', 'back', '← 로비', () => { C.sfx('click'); onBack ? onBack() : C.home(); });
  bar.append(back, el('h3', null, title), el('span')); v.append(bar);
  const body = el('div', 'game-body'); v.append(body);
  return body;
};
C.setCleanup = fn => { C.cleanup = fn; };
C.home = () => { if (C.cleanup) { try { C.cleanup(); } catch {} C.cleanup = null; } C.showTab('lobby'); };
