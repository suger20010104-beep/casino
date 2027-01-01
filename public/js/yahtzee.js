// 야추 (세광특별시에서 가져옴): 1인 도전(300점↑ 2배 · 270점↑ 원금) · 유저 대결(2인, 점수 높은 쪽이 배팅 전부 수령)
(() => {
  const box = () => $('#yz'), frame = () => $('#yzf'), xbtn = () => $('#yzx'), done = () => $('#yzdone'), msgEl = () => $('#yzmsg'), okbtn = () => $('#yzok');
  const filled = a => (a || []).filter(x => x !== null && x !== undefined).length;
  let solo = null, vs = null, onClose = null;

  function show(src, closeText) {
    done().hidden = true; frame().src = src; xbtn().textContent = closeText; box().hidden = false;
  }
  function hide() { box().hidden = true; frame().src = 'about:blank'; solo = null; vs = null; }
  const fromFrame = e => e.source === frame().contentWindow && e.data;

  // 끝났을 때 가운데에 결과를 띄움
  function result(text, after) { msgEl().textContent = text; done().hidden = false; onClose = after; }
  okbtn().addEventListener('click', () => { const f = onClose; onClose = null; hide(); if (f) f(); });

  // 닫기 버튼: 1인 판은 두 번 눌러야 포기(건 칩을 잃음), 대결은 잠시 나가기(5분 안에 돌아와야 함)
  xbtn().addEventListener('click', () => {
    if (solo) {
      if (solo.done || solo.settling) return;
      const b = xbtn();
      if (!solo.sure) { solo.sure = setTimeout(() => { if (solo) { solo.sure = 0; b.textContent = '포기하고 나가기'; } }, 4000); b.textContent = '정말요? 칩을 잃어요'; return; }
      return soloEnd(true);
    }
    if (vs) return vsLeave();
    hide();
  });

  window.addEventListener('message', e => {
    if (!fromFrame(e)) return;
    const d = e.data;
    if (solo) {
      if (solo.done || solo.settling) return;
      if (d.yzForfeit) return soloEnd(true);
      if (typeof d.yz === 'number' && Array.isArray(d.s)) { solo.total = d.yz; solo.s = d.s; if (d.done && !solo.done) { solo.done = true; clearTimeout(solo.sure); xbtn().textContent = '결과 정산 중…'; setTimeout(() => soloEnd(false), Math.max(1800, solo.startedAt + 25100 - Date.now())); } }
      return;
    }
    if (vs) {
      if (d.yzReady) { vs.ready = true; vsPush(); return; }
      if (d.yzForfeit) return vsForfeit();
      if (typeof d.yz === 'number' && Array.isArray(d.s)) { const more = filled(d.s) > filled(vs.mine); vs.mine = d.s; if (more) vsTick(); } // 칸을 새로 적었을 때만 서버에 보냄
    }
  });

  // ── 1인 ──
  async function soloStart(n, back) {
    try { await C.api({ do: 'yzs_start', bet: n }); } catch (e) { return C.toast(e.message); }
    solo = { bet: n, total: 0, s: null, done: false, sure: 0, startedAt: Date.now(), settling: false, back };
    show('/yahtzee.html?solo=1&v=mobile1', '포기하고 나가기');
  }
  async function soloEnd(forfeit) {
    const y = solo; if (!y || y.settling || (forfeit && y.done)) return;
    clearTimeout(y.sure); y.settling = true;
    let r;
    try { r = await C.api({ do: 'yzs_end', s: y.s, forfeit: !!forfeit || !y.done }); } catch (e) { hide(); C.toast(e.message); return y.back(); }
    const t = r.total;
    solo = null;
    const text = r.result === 'win' ? `야추 ${t}점!\n${won(r.payout)} 지급 (${r.boosted?'이벤트 적용':'2배'})\n순이익 +${won(r.net)}` : r.result === 'push' ? `야추 ${t}점!\n건 ${won(y.bet)}을 돌려받아요.` : (r.forfeit ? `${forfeit ? '포기했어요…' : '정상 종료 점수 확인에 실패했어요.'}\n−${won(Math.abs(r.net??-y.bet))}` : `야추 ${t}점…\n270점이 안 됐어요.\n−${won(Math.abs(r.net??-y.bet))}`);
    C.sfx(r.result === 'win' ? 'jackpot' : r.result === 'push' ? 'chip' : 'lose'); if (r.result === 'win') C.confetti(50);
    result(text, y.back);
  }

  // ── 대결 ──
  async function vsStart(room, back) {
    vs = { m: room, room, busy: false, timer: 0, mine: null, ready: false, init: true, last: null, back, left: false };
    const wait = Math.max(0, room.starts_in || 0);
    C.toast(wait ? '곧 시작해요…' : '시작!', Math.max(1200, wait));
    await sleep(wait);
    if (!vs) return;
    try { await C.api({ do: 'gm_begin', id: room.id, device: C.deviceId }); } catch {} // 다시 들어온 경우는 '이미 시작'이라 무시
    show('/yahtzee.html?v=mobile1', '잠시 나가기');
    vs.timer = setTimeout(vsTick, 1500);
  }
  async function vsTick() {
    const v = vs; if (!v || v.busy) return;
    clearTimeout(v.timer); v.busy = true;
    try {
      const id = v.m.id, me = v.room.me; let room;
      if (v.mine && filled(v.mine) > filled((v.room.ys || {})[me])) {
        try { room = (await C.api({ do: 'gm_yz', id, ys: v.mine })).room; } catch { room = (await C.api({ do: 'gm_get', id })).room; }
      } else room = (await C.api({ do: 'gm_get', id })).room;
      if (vs !== v) return;
      v.room = room;
      if (room.status !== 'play') return vsDone(room);
      vsPush();
    } catch {}
    v.busy = false;
    if (vs === v) v.timer = setTimeout(vsTick, 1500);
  }
  function vsPush() {
    const v = vs; if (!v || !v.ready) return;
    const f = frame(); if (!f || !f.contentWindow) return;
    const room = v.room, me = room.me, other = room.players.find(p => p !== me), ys = room.ys || {};
    const mine = (v.mine && filled(v.mine) >= filled(ys[me])) ? v.mine : (ys[me] || Array(13).fill(null));
    const opp = ys[other] || Array(13).fill(null);
    const st = { mine: v.init ? (ys[me] || null) : undefined, opp, wait: filled(mine) > filled(opp), name: C.displayName(other) }, k = JSON.stringify(st);
    if (k === v.last) return; // 바뀐 게 없으면 화면을 다시 그리지 않음
    v.last = k; f.contentWindow.postMessage({ yzState: st }, '*'); v.init = false;
  }
  function vsLeave() {
    const v = vs; if (!v) return;
    clearTimeout(v.timer); const back = v.back; hide();
    C.toast('잠깐 나왔어요. 5분 안에 돌아오지 않으면 앞선 쪽이 이겨요.', 3600); back();
  }
  async function vsForfeit() {
    const v = vs; if (!v) return;
    clearTimeout(v.timer);
    try { const { room } = await C.api({ do: 'gm_forfeit', id: v.m.id }); vsDone(room); }
    catch { if (vs === v) v.timer = setTimeout(vsTick, 500); }
  }
  async function vsDone(room) {
    const v = vs; if (!v) return; clearTimeout(v.timer); vs = null;
    const me = room.me, win = (room.winners || []).includes(me), other = room.players.find(p => p !== me);
    const sc = room.scores || {};
    const tie = room.tie === true;
    const text = tie ? `무승부!\n${sc[me]} : ${sc[other]}\n각자 배팅한 ${won(room.bet)}을 돌려받아요.` : room.status === 'cancel' ? '판이 취소됐어요.\n건 칩은 돌려받아요.' : win ? `이겼어요!\n${sc[me] ?? ''}${sc[other] !== undefined ? ` : ${sc[other]}` : ''}\n+${won(room.payout??room.pot)}` : `${(room.winners || []).map(C.displayName).join(', ')}님이 이겼어요…\n${sc[me] ?? ''}${sc[other] !== undefined ? ` : ${sc[other]}` : ''}`;
    C.sfx(tie ? 'chip' : win ? 'win' : 'lose'); if (win && !tie) C.confetti(40);
    const s = await C.settleRoom(room); // 정산 (이긴 사람이 상금 수령)
    const extra = s && s.ok && s.payout ? '' : '';
    result(text + extra, v.back);
  }

  // ── 메뉴 ──
  function open(duel = false, targetId = null) {
    const body = C.gameFrame('야추');
    let stopLobby = null;
    C.setCleanup(() => { if (stopLobby) stopLobby(); if (solo || vs) { clearTimeout(vs && vs.timer); hide(); } });
    if(duel) lobby(); else menu();
    function menu() {
      if (stopLobby) { stopLobby(); stopLobby = null; }
      body.innerHTML = '';
      const intro = el('div', 'panel'); intro.append(el('p', 'note', '주사위 5개를 최대 3번 굴려 13칸을 채우는 게임이에요.\n혼자 도전하거나, 다른 사람과 점수를 겨룰 수 있어요. 동점이면 각각 배팅금을 돌려받아요.')); body.append(intro);
      body.append(el('button', 'btn red', '1인 도전 · 300점↑ 2배', solo_), el('button', 'btn', '유저와 대결 (2인)', lobby));
    }
    function solo_() {
      body.innerHTML = '';
      const p = el('div', 'panel'); body.append(p);
      p.append(el('p', 'note', '혼자서 13칸을 모두 채워요.\n300점 이상이면 원금 포함 2배, 270~299점이면 건 칩을 돌려받고, 그보다 낮으면 잃어요.\n중간에 나가면 건 칩을 잃어요.'));
      C.betInput(p, { goText: '걸고 시작하기', onGo: n => soloStart(n, menu) });
      body.append(el('button', 'btn ghost', '뒤로', menu));
    }
    function lobby(notice) {
      body.innerHTML = '';
      const inner = el('div'); body.append(inner);
      stopLobby = C.roomLobby(inner, 'yz', room => { stopLobby = null; vsStart(room, () => lobby()); }, typeof notice === 'string' ? notice : '',targetId);
      body.append(el('button', 'btn ghost', '뒤로', menu));
    }
  }
  C.games.yahtzee = { id: 'yahtzee', name: '야추', icon: '🎲', desc: '1인 도전 · 2인 대결', tag: '싱글·유저', open };
})();
