// 시작: 로그인 · 로비 · 탭
(() => {
  const ORDER = ['slots', 'blackjack', 'seotda', 'roulette', 'russian', 'yahtzee', 'oddeven', 'horse', 'curse'];
  let poll = 0;
  const androidBrowser=()=>/Android/i.test(navigator.userAgent)&&!/GoeadamCasinoApp/i.test(navigator.userAgent);
  function installPrompt(force=false){
    if(!androidBrowser())return;
    const key='casino-apk-prompt:'+C.state.name;
    try{if(!force&&localStorage.getItem(key))return;localStorage.setItem(key,'1');}catch{}
    const dialog=el('dialog','room-start-dialog');
    dialog.append(el('h3',null,'괴담카지노 앱을 설치하시겠습니까?'),el('p','note','앱을 설치하고 알림을 켜면 매일 오후 5시에 카지노 이용 가능 알림을 받을 수 있어요.'));
    const row=el('div','rowbtn');
    const close=()=>{if(dialog.open)dialog.close();dialog.remove();};
    row.append(el('button','btn','APK 설치하기',()=>{close();const a=document.createElement('a');a.href='/casino.apk';a.download='casino.apk';document.body.append(a);a.click();a.remove();}),el('button','btn ghost','나중에',close));
    dialog.append(row);dialog.addEventListener('cancel',e=>{e.preventDefault();close()});document.body.append(dialog);if(typeof dialog.showModal==='function')dialog.showModal();else dialog.setAttribute('open','');
  }

  C.showTab = name => {
    if (C.cleanup) { try { C.cleanup(); } catch {} C.cleanup = null; }
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
    const v = $('#view'); v.innerHTML = ''; v.scrollTop = 0;
    window.scrollTo(0, 0);
    if (name === 'lobby') return lobby(v);
    C.tabs[name](v);
  };

  // 서버 시간 기준으로 로비에 영업 상태 표시. 게임 버튼은 기존 판을 조회할 수 있도록 유지.
  C.updateHours=()=>{
    const box=$('#casinoHours');if(!box)return;
    const status=C.state.casinoHours;
    const scheduleText='화·수·목 24시간 · 그 외 오전 8시까지 / 오후 5시부터 (한국 시간)';
    const detail=$('#casinoHoursDetail');
    if(!status){box.textContent='카지노 영업시간';if(detail)detail.textContent=scheduleText;return;}
    const now=status.now+Math.max(0,performance.now()-C.state.casinoHoursAt);
    const kst=new Date(now+9*3600e3),hour=kst.getUTCHours(),weekday=kst.getUTCDay();
    const fullDay=weekday>=2&&weekday<=4,open=fullDay||hour>=17||hour<8,pass=status.unlimitedUntil>now;
    let until='';
    if(status.nextChangeAt>now){
      const t=new Date(status.nextChangeAt+9*3600e3),h=t.getUTCHours();
      until=' · '+(['일','월','화','수','목','금','토'][t.getUTCDay()])+'요일 '+(h<12?'오전 ':'오후 ')+(h%12||12)+'시까지';
    }
    box.textContent=open?(fullDay?'● 24시간 영업 중':'● 영업 중')+until:pass?'● 24시간 이용권 이용 중 · 영업시간 외 게임 가능':'● 영업 종료 · 오늘 오후 5시에 다시 열어요';
    if(detail)detail.textContent=scheduleText+(open?'':pass?' · 영업시간 외 유저 대결은 모든 참가자의 24시간 이용권이 필요해요.':' · 24시간 이용권 사용 시 새 게임 가능. 진행 중인 판은 마무리할 수 있어요.');
  };
  function lobby(v) {
    const hero = el('section', 'hero noir-hero');
    const brand=el('div','noir-hero-brand');
    const heading=el('h1',null,'괴담 카지노');
    const copy=el('div','noir-hero-copy');copy.append(heading,el('p',null,'한 판 최대 200칩'));
    const seal=el('div','hero-seal','♠');seal.setAttribute('aria-hidden','true');
    brand.append(copy,seal);
    const hours=el('div','noir-hours');const label=el('b');label.id='casinoHours';const detail=el('p','note');detail.id='casinoHoursDetail';hours.append(label,detail);
    hero.append(brand,hours);v.append(hero);C.updateHours();
    if(C.duelLobby)v.append(C.duelLobby());if(C.requestLobby)v.append(C.requestLobby());
    const gameHead=el('div','noir-games-head');gameHead.append(el('h2','title','게임 선택'),el('span',null,'9개 게임'));v.append(gameHead);
    const grid = el('div', 'games');
    ORDER.forEach(id => {
      const g = C.games[id]; if (!g) return;
      const c = el('button', 'gcard', null, () => { C.sfx('click'); C.openGame(id); });
      c.dataset.game=id;c.setAttribute('aria-label',g.name+' · '+g.tag);
      const icon=el('span','ic');icon.style.setProperty('--game-icon',`url('/img/noir/${id}.png')`);icon.setAttribute('aria-hidden','true');
      c.append(icon,el('span','nm',g.name),el('span','tg'+(g.tag==='싱글'?' solo':''),g.tag));
      grid.append(c);
    });
    v.append(grid);
    if(androidBrowser())v.append(el('button','btn ghost small','괴담카지노 앱 설치',()=>installPrompt(true)));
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
    if(fresh)installPrompt();
    clearInterval(poll);
    poll = setInterval(async () => { try { const me = await C.api({ do: 'me' }); $('#dailyDot').hidden = me.daily.claimed; } catch {} }, 10000);
  }

  C.onLogout = msg => {
    clearInterval(poll);
    delete C.state.casinoHours;delete C.state.casinoHoursAt;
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
