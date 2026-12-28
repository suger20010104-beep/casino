// 슬롯머신 (새로 만든 게임): 릴 3개, 가운데 줄. 결과는 서버에서 정함
(() => {
  const SYM = { cherry: '🍒', lemon: '🍋', bell: '🔔', star: '⭐', diamond: '💎', seven: '7' };
  const KEYS = Object.keys(SYM);
  const PAY = [['seven', 250], ['diamond', 75], ['star', 30], ['bell', 15], ['lemon', 10], ['cherry', 6]];
  const face = k => { const s = el('span', 'sym' + (k === 'seven' ? ' seven' : ''), SYM[k]); return s; };

  function open() {
    const body = C.gameFrame('슬롯머신');
    let busy = false, alive = true;
    C.setCleanup(() => { alive = false; });

    const machine = el('div', 'slot');
    machine.append(el('div', 'head', '✦ 괴담 7 ✦'));
    const reelsBox = el('div', 'reels'), reels = [0, 1, 2].map(() => el('div', 'reel'));
    reels.forEach((r, i) => { r.append(face(['cherry', 'bell', 'seven'][i])); reelsBox.append(r); });
    const line = el('div', 'payline'); reelsBox.style.position = 'relative'; reelsBox.append(line);
    machine.append(reelsBox);
    const msg = el('div', 'bigmsg', '배팅하고 레버를 당겨 보세요!');
    machine.append(msg);
    body.append(machine);

    const panel = el('div', 'panel'); body.append(panel);
    const bet = C.betInput(panel, { goText: '🎰  스핀!', start: 10, onGo: spin });

    const pt = el('div', 'paytable');
    for (const [k, m] of PAY) { const s = el('span'); s.append(`${SYM[k].repeat(3)} `, el('b', null, `×${m}`)); pt.append(s); }
    const two = el('span'); two.append('🍒🍒 ', el('b', null, '×2')); pt.append(two);
    panel.append(el('p', 'note', '같은 그림 3개가 가운데 줄에 맞으면 배수만큼, 체리 2개면 2배를 돌려받아요.'), pt);

    async function spin(n) {
      if (busy) return;
      busy = true; bet.go.disabled = true; reelsBox.classList.remove('win');
      msg.className = 'bigmsg'; msg.textContent = '돌아가는 중…';
      C.setChips(C.state.chips - n); C.sfx('spin');
      reels.forEach(r => { r.classList.remove('stop'); r.classList.add('spin'); });
      const tick = setInterval(() => reels.forEach(r => { if (r.classList.contains('spin')) r.replaceChildren(face(KEYS[Math.floor(Math.random() * KEYS.length)])); }), 90);
      const t0 = Date.now();
      let res, err = null;
      try { res = await C.api({ do: 'slot_spin', bet: n, defer: true }); } catch (e) { err = e; }
      if (err) {
        clearInterval(tick); reels.forEach(r => r.classList.remove('spin'));
        busy = false; bet.go.disabled = false; msg.textContent = err.message; msg.classList.add('lose');
        try { const me = await C.api({ do: 'me' }); C.setChips(me.chips); } catch {}
        return;
      }
      for (let i = 0; i < 3; i++) {
        const wait = Math.max(0, 900 + i * 450 - (Date.now() - t0));
        await sleep(wait);
        if (!alive) { clearInterval(tick); return; }
        reels[i].classList.remove('spin'); reels[i].classList.add('stop');
        reels[i].replaceChildren(face(res.reels[i])); C.sfx('stop');
      }
      clearInterval(tick);
      C.setChips(res.chips);
      if (res.mult > 0) {
        reelsBox.classList.add('win');
        const big = res.mult >= 30;
        msg.className = 'bigmsg win';
        msg.textContent = `${res.mult}배! +${won(res.net)}${res.net <= 0 ? ' (본전)' : ''}\n${res.reels.every(r => r === 'seven') ? '★ JACKPOT ★' : ''}`.trim();
        C.sfx(big ? 'jackpot' : 'win'); if (big) C.confetti(60);
      } else { msg.className = 'bigmsg lose'; msg.textContent = `아쉬워요…  −${won(n)}`; C.sfx('lose'); }
      busy = false; bet.go.disabled = false;
      if (C.state.chips < 1) msg.textContent += '\n칩이 없어요. 출석 보너스를 받아 보세요!';
    }
  }
  C.games.slots = { id: 'slots', name: '슬롯머신', icon: '🎰', desc: '릴 3개 · 최대 250배', tag: '싱글', open };
})();
