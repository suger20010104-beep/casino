// 블랙잭: 딜러는 17에서 멈춤 · 블랙잭도 2배 · 더블다운 가능
(() => {
  const TEXT = { win: '이겼어요!', blackjack: '블랙잭!', push: '무승부 · 배팅을 돌려받아요', lose: '딜러가 이겼어요', bust: '버스트! 21을 넘었어요' };

  function dealer(back) {
    const body = C.gameFrame('블랙잭', back);
    let alive = true, busy = false;
    C.setCleanup(() => { alive = false; });

    const felt = el('div', 'felt bj-dealer-felt'); body.append(felt);
    const dealer = el('div', 'hand'), player = el('div', 'hand');
    const msg = el('div', 'bigmsg', ''); const ctl = el('div');
    felt.append(dealer, msg, player);
    body.append(ctl);

    const draw = (box, name, cards, val) => {
      box.innerHTML = '';
      const lab = el('div', 'lab'); lab.append(`${name} `, el('b', null, val == null ? '?' : String(val))); box.append(lab);
      const row = el('div', 'cards'); cards.forEach(c => row.append(C.card(c))); box.append(row);
    };
    const render = v => {
      draw(dealer, '딜러', v.dealer, v.final ? v.dv : (v.dealer[1] === -1 ? v.dv : v.dv));
      draw(player, `나 · 배팅 ${won(v.bet)}${v.doubled ? ' (더블)' : ''}`, v.player, v.pv);
    };

    function betScreen(note) {
      dealer.innerHTML = ''; player.innerHTML = ''; ctl.innerHTML = '';
      msg.className = 'bigmsg'; msg.textContent = note || '배팅하고 카드를 받아 보세요';
      const panel = el('div', 'panel'); ctl.append(panel);
      C.betInput(panel, { goText: '카드 받기', onGo: deal });
      panel.append(el('p', 'note', '딜러는 16 이하면 계속 뽑고 17 이상에서 멈춰요.\n일반 승리와 블랙잭 모두 원금 포함 2배를 지급해요. 더블다운은 추가 배팅을 포함한 총 배팅금의 2배를 지급해요.'));
    }
    async function deal(n) {
      if (busy) return; busy = true;
      try { C.sfx('card'); const v = await C.api({ do: 'bj_start', bet: n }); play(v); }
      catch (e) { C.toast(e.message); }
      busy = false;
    }
    function play(v) {
      if (!alive) return;
      render(v); ctl.innerHTML = '';
      if (v.final) return finish(v);
      msg.className = 'bigmsg'; msg.textContent = `${v.pv}점 — 어떻게 할까요?`;
      const row = el('div', 'rowbtn');
      const act = async name => {
        if (busy) return; busy = true; C.sfx('card');
        try { const r = await C.api({ do: name }); busy = false; play(r); }
        catch (e) { busy = false; C.toast(e.message); }
      };
      row.append(el('button', 'btn', '히트', () => act('bj_hit')), el('button', 'btn ghost', '스탠드', () => act('bj_stand')));
      ctl.append(row);
      if (v.canDouble) { const d = el('button', 'btn red', `더블다운 (+${won(v.bet)})`, () => act('bj_double')); d.disabled = C.state.chips < v.bet; ctl.append(d); }
    }
    function finish(v) {
      const win = v.result === 'win' || v.result === 'blackjack';
      msg.className = 'bigmsg ' + (win ? 'win' : v.result === 'push' ? '' : 'lose');
      msg.textContent = `${TEXT[v.result]}\n${win ? `${won(v.payout)} 지급 (${v.boosted?'이벤트 적용':'2배'})\n순이익 +${won(v.net)}` : v.result === 'push' ? `${won(v.payout)} 반환 · 순손익 0칩` : `−${won(Math.abs(v.net ?? -v.bet))}`}`;
      C.sfx(win ? 'win' : v.result === 'push' ? 'chip' : 'lose'); if (v.result === 'blackjack') C.confetti();
      ctl.innerHTML = '';
      ctl.append(el('button', 'btn', '한 판 더', () => betScreen()), el('button', 'btn ghost', '뒤로', back));
    }

    betScreen();
    C.api({ do: 'bj_state' }).then(r => { if (r.active && alive) play(r.active); }).catch(() => {}); // 하던 판이 있으면 이어서
  }
  function open(duel = false) {
    const body = C.gameFrame('블랙잭');
    let stop = null;
    C.setCleanup(() => { if (stop) stop(); });
    if(duel) lobby(); else menu();
    function menu() {
      if (stop) { stop(); stop = null; }
      body.innerHTML = '';
      const p = el('div', 'panel'); p.append(el('p', 'note', '딜러와 겨루거나, 다른 유저와 21에 더 가까운 쪽이 판돈을 가져가는 대결을 할 수 있어요.')); body.append(p);
      body.append(el('button', 'btn red', '딜러와 하기 · 승리 2배', () => dealer(() => { C.setCleanup(null); open(); })), el('button', 'btn', '유저와 하기 (2~4인)', lobby));
    }
    function lobby(notice) {
      body.innerHTML = '';
      const inner = el('div'); body.append(inner);
      stop = C.roomLobby(inner, 'bj', room => { stop = null; C.bjPvp(room, () => { C.setCleanup(null); open(); }); }, typeof notice === 'string' ? notice : '');
      body.append(el('button', 'btn ghost', '뒤로', menu));
    }
  }
  C.games.blackjack = { id: 'blackjack', name: '블랙잭', icon: '🃏', desc: '21에 가까이 · 딜러·유저', tag: '딜러·유저', open };
})();
