// 시작: 로그인 · 로비 · 탭
(() => {
  const ORDER = ['slots', 'blackjack', 'seotda', 'roulette', 'russian', 'yahtzee', 'oddeven', 'horse', 'curse'];
  let poll = 0;

  C.showTab = name => {
    if (C.cleanup) { try { C.cleanup(); } catch {} C.cleanup = null; }
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    const v = $('#view'); v.innerHTML = ''; v.scrollTop = 0;
    window.scrollTo(0, 0);
    if (name === 'lobby') return lobby(v);
    C.tabs[name](v);
  };

  function lobby(v) {
    v.append(el('h2', 'title', '카지노 플로어'));
    const hero = el('div', 'hero');
    hero.append(el('b', null, '행운의 밤이에요'), el('p', null, '한 판에 최대 200칩까지 걸 수 있어요.'));
    v.append(hero);
    if(C.duelLobby)v.append(C.duelLobby());
    const grid = el('div', 'games');
    ORDER.forEach(id => {
      const g = C.games[id]; if (!g) return;
      const c = el('button', 'gcard', null, () => { C.sfx('click'); C.openGame(id); });
      c.append(el('span', 'tg' + (g.tag === '싱글' ? ' solo' : ''), g.tag), el('span', 'ic', g.icon), el('span', 'nm', g.name), el('span', 'ds', g.desc));
      grid.append(c);
    });
    v.append(grid);
    // 기존 루미큐브 방이 있을 때만 이어서 진행·정산할 수 있게 둔다.
    const legacy=el('div');v.append(legacy);
    C.api({do:'gm_mine'}).then(r=>{
      if(legacy.isConnected&&r.rooms.some(x=>x.game==='tile'))legacy.append(el('button','btn ghost small','기존 루미큐브 방 확인',()=>C.openGame('rummy')));
    }).catch(()=>{});
  }
  C.openGame = id => { C.games[id].open(); window.scrollTo(0, 0); };

  // ── 접속 후 ──
  async function enterApp(fresh) {
    $('#login').hidden = true; $('#shell').hidden = false;
    $('#chips').hidden = false; $('#tabs').hidden = false;
    $('#whoName').textContent = C.displayName(C.state.name);
    try {
      const me = await C.api({ do: 'me' });
      $('#dailyDot').hidden = me.daily.claimed;
      if (fresh) C.toast('가입을 환영해요! 행운을 빌어요 ♠', 3600);
      else if (!me.daily.claimed) C.toast(`오늘의 출석 보너스 ${won(me.daily.reward)}이 기다려요!`, 3200);
    } catch { return; }
    C.showTab('lobby');
    clearInterval(poll);
    poll = setInterval(async () => { try { const me = await C.api({ do: 'me' }); $('#dailyDot').hidden = me.daily.claimed; } catch {} }, 20000);
  }

  C.onLogout = msg => {
    clearInterval(poll);
    C.resetShop?.(); C.resetLoan?.(); C.resetRankEmoji?.();
    document.querySelectorAll('#yz,#rummy').forEach(e => e.hidden = true);
    $('#shell').hidden = true; $('#login').hidden = false; $('#lpw').value = '';
    setMsg(msg || '', !!msg);
    const a = C.loadAuth(); if (a.name) $('#lname').value = a.name;
  };

  const lmsg = $('#lmsg');
  function setMsg(t, err) { lmsg.textContent = t || ''; lmsg.classList.toggle('err', !!err); }

  $('#loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const name = $('#lname').value.normalize('NFC').trim().slice(0, 12), pw = $('#lpw').value, go = $('#lgo');
    if (!name || !pw) return setMsg('이름과 비밀번호를 적어 주세요.', true);
    go.disabled = true; setMsg('확인하는 중…');
    try {
      if (name === '마스터') {
        await C.master.login(pw); setMsg(''); C.master.enter(); return;
      }
      const saved = C.loadAuth();
      let j = await C.rawApi({ do: 'enter', name, pw, token: saved.token || '', born: saved.name === name ? saved.born : 0 });
      if (j.moved) { // 마스터가 이름을 바꿔 준 계정
        C.state = { ...C.state, name: j.moved.name, born: j.moved.born, token: j.moved.token };
        C.saveAuth(); $('#lname').value = j.moved.name; return setMsg(`이름이 '${j.moved.name}'(으)로 바뀌었어요.\n그 이름으로 다시 입장해 주세요.`);
      }
      if (j.removed) { C.clearAuth(); return setMsg('이 계정은 삭제되었어요.', true); }
      if (j.token) {
        C.state.name = name; C.state.token = j.token; C.state.born = j.born; C.saveAuth(); setMsg('');
        return enterApp(j.fresh);
      }
      setMsg(j.error || '입장할 수 없어요.', j.status !== 409 || /다른 사람|달라|쓸 수 없|승인되지|서버가 닫/.test(j.error || ''));
    } catch (err) { setMsg(err.message, true); }
    finally { go.disabled = false; }
  });
  $('#lforgot').addEventListener('click', async () => {
    const name = $('#lname').value.normalize('NFC').trim();
    if (!name) return setMsg('이름을 먼저 적어 주세요.', true);
    if (!confirm('마스터에게 비밀번호 확인을 요청하시겠습니까?')) return;
    try { await C.rawApi({ do: 'pw_request', name }); setMsg('요청을 보냈어요.\n마스터가 알려 주거나 새 비밀번호로 바꿔 줄 거예요.'); } catch (err) { setMsg(err.message, true); }
  });

  document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => { C.sfx('click'); C.showTab(b.dataset.tab); }));
  $('#logout').addEventListener('click', () => { if (confirm('로그아웃할까요?')) C.logout(''); });
  const mute = $('#mute'); mute.textContent = C.isMuted() ? '🔇' : '🔊';
  mute.addEventListener('click', () => { mute.textContent = C.toggleMute() ? '🔇' : '🔊'; C.sfx('click'); });

  // ── 시작: 저장된 로그인으로 바로 들어가기 ──
  (async () => {
    const a = C.loadAuth();
    if (a.token && a.name) {
      Object.assign(C.state, a);
      try { await enterApp(false); if (!$('#shell').hidden) return; } catch {}
    }
    $('#login').hidden = false; $('#shell').hidden = true;
    if (a.name) $('#lname').value = a.name;
    try { const r = await fetch('/api/game'); const j = await r.json(); if (j.closed) setMsg('서버가 닫혀 있어요.\n가입 신청만 받을 수 있어요.'); } catch {}
  })();
})();
