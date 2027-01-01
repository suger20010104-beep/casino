// 슬롯머신 (새로 만든 게임): 릴 3개, 가운데 줄. 결과는 서버에서 정함
(() => {
  const SYM = { cherry: '🍒', lemon: '🍋', bell: '🔔', star: '⭐', diamond: '💎', seven: '7' };
  const KEYS = Object.keys(SYM);
  const PAY = ['seven', 'diamond', 'star', 'bell', 'lemon', 'cherry'].map(k => [k, 2]);
  const setFace = (s, k) => {
    s.className = 'gd-machine-symbol' + (k === 'seven' ? ' is-seven' : '');
    s.textContent = SYM[k];
  };

  function open() {
    const body = C.gameFrame('슬롯머신');
    let busy = false, alive = true, tick = null, quota=null, resetTimer=0;
    const stopTick = () => { if (tick !== null) { clearInterval(tick); tick = null; } };
    C.setCleanup(() => { alive = false; stopTick(); clearTimeout(resetTimer); });

    const machine = el('div', 'gd-machine');
    machine.append(el('div', 'gd-machine-title', '✦ 괴담 7 ✦'));
    const reelsBox = el('div', 'gd-machine-reels'), reels = [0, 1, 2].map(() => el('div', 'gd-machine-reel'));
    const symbols = reels.map((r, i) => {
      const symbol = el('span', 'gd-machine-symbol');
      setFace(symbol, ['cherry', 'bell', 'seven'][i]);
      r.append(symbol); reelsBox.append(r); return symbol;
    });
    reelsBox.append(el('div', 'gd-machine-payline'));
    machine.append(reelsBox);
    const msg = el('div', 'bigmsg', '배팅하고 레버를 당겨 보세요!');
    msg.setAttribute('role', 'status');
    machine.append(msg);
    body.append(machine);

    const panel = el('div', 'panel'); body.append(panel);
    const quotaLabel=el('p','note','하루 100회 · 남은 횟수 확인 중…');panel.append(quotaLabel);
    const bet = C.betInput(panel, { goText: '🎰  스핀!', start: 10, onGo: spin });
    function updateQuota(q){if(q)quota=q;quotaLabel.textContent=quota?`오늘 ${quota.remaining}/${quota.limit}회 남음 · 자정 초기화`:'하루 100회 · 남은 횟수 확인 중…';bet.go.disabled=busy||!quota||quota.remaining<=0;if(quota&&Number.isFinite(quota.nextResetAt)&&Number.isFinite(quota.now)){clearTimeout(resetTimer);resetTimer=setTimeout(()=>{if(alive)syncQuota();},Math.max(50,quota.nextResetAt-quota.now+100));}}
    async function syncQuota(){try{const state=await C.api({do:'slot_state'});if(alive)updateQuota(state.slotQuota);}catch(e){if(alive){quotaLabel.textContent='횟수를 확인하지 못했어요. 다시 확인해 주세요.';bet.go.disabled=true;}}}
    panel.append(el('button','btn small ghost','남은 횟수 확인',syncQuota));updateQuota();syncQuota();

    const pt = el('div', 'gd-machine-paytable');
    for (const [k, m] of PAY) { const s = el('span'); s.append(`${SYM[k].repeat(3)} `, el('b', null, `×${m}`)); pt.append(s); }
    const two = el('span'); two.append('🍒🍒 ', el('b', null, '×2')); pt.append(two);
    panel.append(el('p', 'note', '같은 그림 3개 또는 체리 2개가 나오면 원금 포함 배팅의 2배를 지급해요.'), pt);

    async function spin(n) {
      if (busy||!quota||quota.remaining<=0) return;
      busy = true; bet.go.disabled = true; reelsBox.classList.remove('is-winning');
      msg.className = 'bigmsg'; msg.textContent = '돌아가는 중…';
      C.setChips(C.state.chips - n); C.sfx('spin');
      const previous = symbols.map(s => KEYS.find(k => SYM[k] === s.textContent));
      reels.forEach(r => { r.classList.remove('is-stopped'); r.classList.add('is-spinning'); });
      const advance = () => reels.forEach((r, i) => {
        if (!r.classList.contains('is-spinning')) return;
        const choices = KEYS.filter(k => SYM[k] !== symbols[i].textContent);
        setFace(symbols[i], choices[Math.floor(Math.random() * choices.length)]);
      });
      advance(); tick = setInterval(advance, 90);
      const t0 = Date.now();
      let res, err = null;
      try { res = await C.api({ do: 'slot_spin', bet: n, request:newId(), defer: true }); } catch (e) { err = e; }
      if (err) {
        stopTick();
        if (!alive) return;
        reels.forEach((r, i) => { r.classList.remove('is-spinning'); setFace(symbols[i], previous[i]); });
        busy = false; msg.textContent = err.message; msg.classList.add('lose');
        await syncQuota();
        return;
      }
      for (let i = 0; i < 3; i++) {
        const wait = i === 0 ? Math.max(0, 900 - (Date.now() - t0)) : 450;
        await sleep(wait);
        if (!alive) { stopTick(); return; }
        reels[i].classList.remove('is-spinning'); reels[i].classList.add('is-stopped');
        setFace(symbols[i], res.reels[i]); C.sfx('stop');
      }
      stopTick();
      C.setChips(res.chips);
      if (res.mult > 0) {
        reelsBox.classList.add('is-winning');
        const big = res.reels.every(r => r === 'seven');
        msg.className = 'bigmsg win';
        msg.textContent = `${won(res.payout)} 지급 (${res.boosted?'이벤트 적용':'2배'})\n순이익 +${won(res.net)}${big ? '\n★ JACKPOT ★' : ''}`.trim();
        C.sfx(big ? 'jackpot' : 'win'); if (big) C.confetti(60);
      } else { msg.className = 'bigmsg lose'; msg.textContent = `아쉬워요…  −${won(Math.abs(res.net ?? -n))}`; C.sfx('lose'); }
      busy = false;updateQuota(res.slotQuota);
      if (C.state.chips < 1) msg.textContent += '\n칩이 없어요. 출석 보너스를 받아 보세요!';
    }
  }
  C.games.slots = { id: 'slots', name: '슬롯머신', icon: '🎰', desc: '하루 100회 · 당첨 2배', tag: '싱글', open };
})();
