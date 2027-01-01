// 섯다: 화투 두 장으로 겨루는 게임. 딜러전(혼자)과 유저 대결(방)이 있어요
(() => {
  // 서버 sdRank / sdWinners와 동일한 족보 (강한 순서).
  const RANKS = [
    ['광땡', '38광땡 > 18광땡 > 13광땡'],
    ['땡', '장땡 > 9땡 > 8땡 > 7땡 > 6땡 > 5땡 > 4땡 > 3땡 > 2땡 > 1땡'],
    ['특수 족보', '알리(1·2) > 독사(1·4) > 구삥(1·9) > 장삥(1·10) > 장사(4·10) > 세륙(4·6)'],
    ['끗', '9끗 > 8끗 > 7끗 > 6끗 > 5끗 > 4끗 > 3끗 > 2끗 > 1끗 > 망통(0끗)'],
  ];
  function guide() {
    const p = el('section', 'panel sd-guide');
    p.setAttribute('aria-label', '섯다 족보');
    const title = el('div', 'sd-guide-title');
    title.append(el('h3', '', '섯다 족보'), el('span', '', '강한 순서 ↓'));
    p.append(title);
    const table = el('div', 'sd-ranks');
    for (const [name, ranks] of RANKS) {
      const row = el('div', 'sd-rank-row');
      row.append(el('b', '', name), el('span', '', ranks));
      table.append(row);
    }
    p.append(table);
    const special = el('div', 'sd-special');
    special.append(el('div', 'sd-special-title', '특수 승리 조건'));
    for (const [name, text] of [['땡잡이 (3·7)', '1~9땡을 잡음'], ['암행어사 (4·7)', '18·13광땡을 잡음']]) {
      const line = el('div', 'sd-special-row');
      line.append(el('b', '', name), el('span', '', text)); special.append(line);
    }
    p.append(special, el('p', 'sd-guide-foot', '광땡은 두 장 모두 광이어야 합니다. 끗은 두 달의 합의 일의 자리입니다.'));
    return p;
  }
  function exchangeControls(used, onExchange) {
    const panel = el('div', 'panel sd-exchange');
    const head = el('div', 'sd-exchange-head');
    head.append(el('b', '', '패 교환'), el('span', 'sd-exchange-count' + (used ? ' used' : ''), used ? '0/1회 · 사용 완료' : '1/1회 남음'));
    panel.append(head);
    if (!used) {
      panel.append(el('p', 'note', '교환할 패 한 장을 골라 주세요.'));
      const row = el('div', 'rowbtn sd-exchange-buttons');
      let pending = false;
      const buttons = ['왼쪽 패 교환', '오른쪽 패 교환'].map((label, index) => el('button', 'btn ghost', label, async () => {
        if (pending) return;
        pending = true; buttons.forEach(b => b.disabled = true);
        try { await onExchange(index); }
        finally { pending = false; buttons.forEach(b => b.disabled = false); }
      }));
      row.append(...buttons); panel.append(row);
    }
    return panel;
  }

  function open(duel = false, targetId = null) {
    const body = C.gameFrame('섯다');
    let stop = null;
    C.setCleanup(() => { if (stop) stop(); });
    if(duel) lobby(); else menu();
    function menu() {
      if (stop) { stop(); stop = null; }
      body.innerHTML = '';
      const p = el('div', 'panel'); p.append(el('p', 'note', '화투 두 장 중 한 장은 모두에게 보여요.\n패 한 장은 한 판에 한 번 교환할 수 있어요.\n패를 보고 승부할지 다이할지 골라요.')); body.append(p);
      body.append(el('button', 'btn red', '딜러와 하기 · 기본 하루 20회', dealer), el('button', 'btn', '유저와 하기 (2~4인) · 무제한', lobby), guide());
    }
    function lobby(notice) {
      body.innerHTML = '';
      const inner = el('div'); body.append(inner);
      stop = C.roomLobby(inner, 'sd', room => { stop = null; C.pvpRoom && roomPlay(room); }, typeof notice === 'string' ? notice : '',targetId);
      body.append(el('button', 'btn ghost', '뒤로', menu), guide());
    }
    function roomPlay(room) {
      C.pvpRoom(room, {
        title: '섯다 · 유저 대결', back: () => { C.setCleanup(null); open(); },
        render(box, r, act) {
          const felt = el('div', 'felt sd-pvp-felt'); box.append(felt);
          const waiting = r.status === 'play' && r.decided[r.me];
          felt.append(el('div', 'bigmsg', r.status === 'done' ? (r.log || '결과') : waiting ? '다른 사람을 기다려요…' : '승부할까요, 다이할까요?'));
          for (const p of r.players) {
            const mine = p === r.me, out = r.out.includes(p);
            const row = el('div', 'prow' + (mine ? ' me' : ''));
            const dec = r.dec && r.dec[p];
            const state = r.status === 'done' ? (dec === 'go' ? '승부' : '다이') : out ? '포기' : r.decided[p] ? '선택 완료' : '고민 중';
            const lab = el('div', 'lab'); lab.append(el('span', null, `${C.displayName(p)}${mine ? ' (나)' : ''}${r.status === 'done' && r.winners.includes(p) ? ' 👑' : ''}`), el('b', null, `${r.names[p] ? r.names[p] + ' · ' : ''}${state}`));
            const cards = el('div', 'cards'); (r.shown[p] || []).forEach(c => cards.append(C.hwatu(c)));
            row.append(lab, cards); felt.append(row);
          }
          box.append(el('div', 'note', `판돈 ${won(r.pot)} · 내 배팅 ${won(r.bet)} · 모두 고르면 한꺼번에 공개돼요`));
          if (r.status === 'play') {
            const tm = el('div', 'note'); tm.append('남은 시간 ', el('b', 'tm', '')); box.append(tm);
            if (!r.decided[r.me] && !r.out.includes(r.me)) {
              box.append(exchangeControls(r.exchanged, index => { C.sfx('card'); return act('gm_sd_exchange', { index }); }));
              const row = el('div', 'rowbtn');
              row.append(el('button', 'btn', '승부', () => { C.sfx('chip'); act('gm_sd', { pick: 'go' }); }), el('button', 'btn ghost', '다이', () => act('gm_sd', { pick: 'die' })));
              box.append(row);
            }
          } else box.append(C.pvpResult(r));
          box.append(C.pvpButtons(r, act, () => { C.setCleanup(null); open(); }));
          box.append(guide());
        },
      });
    }

    // ── 딜러전 ──
    function dealer() {
      body.innerHTML = '';
      let busy = false;
      const quota=el('p','note','딜러전 · 하루 20회 (자정 초기화)');body.append(quota);
      const updateQuota=q=>{if(q)quota.textContent=`딜러전 · 오늘 ${q.remaining}/${q.limit}회 남음${q.passActive?' · 이용권 +10회':''}${q.extra?' · 추가권 +'+q.extra+'회':''} · 자정 초기화`;};
      const felt = el('div', 'felt sd-dealer-felt'), dl = el('div', 'prow'), pl = el('div', 'prow me'), msg = el('div', 'bigmsg', ''), ctl = el('div');
      body.append(felt, ctl, guide()); felt.append(dl, msg, pl);
      const show = (row, name, cards, label, hw) => { row.innerHTML = ''; const lab = el('div', 'lab'); lab.append(el('span', null, name), el('b', null, label || '')); const c = el('div', 'cards'); cards.forEach(x => c.append(C.hwatu(x))); row.append(lab, c); };
      function bet() {
        dl.innerHTML = ''; pl.innerHTML = ''; ctl.innerHTML = ''; msg.className = 'bigmsg'; msg.textContent = '배팅하고 패를 받아 보세요';
        const panel = el('div', 'panel'); ctl.append(panel);
        C.betInput(panel, { goText: '패 받기', onGo: async n => { if (busy) return; busy = true; try { C.sfx('card'); play(await C.api({ do: 'sd_start', bet: n })); } catch (e) { C.toast(e.message);if(e.status===429)try{const r=await C.api({do:'sd_state'});updateQuota(r.dealerQuota);}catch{} } busy = false; } });
        panel.append(el('p', 'note', '승리하면 원금 포함 배팅의 2배를 지급해요. 동점은 딜러가 이겨요.\n다이하면 배팅의 절반만 돌려받아요.'));
        ctl.append(el('button', 'btn ghost', '뒤로', menu));
      }
      function play(v) {
        updateQuota(v.dealerQuota);show(dl, '딜러', v.dealer, v.dname); show(pl, `나 · 배팅 ${won(v.bet)}`, v.player, v.pname);
        ctl.innerHTML = '';
        if (v.final) return done(v);
        msg.className = 'bigmsg'; msg.textContent = `${v.pname} — 승부할까요?`;
        const row = el('div', 'rowbtn'), act = async (name, extra = {}) => {
          if (busy) return;
          busy = true;
          try { C.sfx(name === 'sd_exchange' ? 'card' : 'chip'); play(await C.api({ do: name, ...extra })); }
          catch (e) {
            C.toast(e.message);
            if (name === 'sd_exchange') {
              try { const r = await C.api({ do: 'sd_state' }); if (r.active) play(r.active); } catch {}
            }
          } finally { busy = false; }
        };
        ctl.append(exchangeControls(v.exchanged, index => act('sd_exchange', { index })));
        row.append(el('button', 'btn', '승부', () => act('sd_go')), el('button', 'btn ghost', `다이 (−${won(v.bet - Math.floor(v.bet / 2))})`, () => act('sd_die')));
        ctl.append(row);
      }
      function done(v) {
        const win = v.result === 'win';
        msg.className = 'bigmsg ' + (win ? 'win' : 'lose');
        msg.textContent = win ? `이겼어요!\n${won(v.payout)} 지급 (${v.boosted?'이벤트 적용':'2배'})` : v.result === 'die' ? '다이했어요' : v.result === 'tie' ? '동점 · 딜러 승리' : '딜러가 이겼어요';
        const settlement = el('div', 'panel sd-settlement');
        const line = (label, amount, cls = '') => {
          const r = el('div', 'sd-settlement-row ' + cls);
          r.append(el('span', '', label), el('b', '', amount));
          settlement.append(r);
        };
        line('배팅금', won(v.bet));
        line('총 지급액 (원금 포함)', won(v.payout), 'sd-total');
        line('순손익', `${v.net >= 0 ? '+' : '−'}${won(Math.abs(v.net))}`, win ? 'sd-profit' : 'sd-loss');
        if (typeof v.chips === 'number') line('정산 후 보유 칩', won(v.chips));
        C.sfx(win ? 'win' : 'lose'); if (win) C.confetti(24);
        ctl.append(settlement, el('button', 'btn', '한 판 더', bet), el('button', 'btn ghost', '뒤로', menu));
      }
      bet();
      C.api({ do: 'sd_state' }).then(r => { updateQuota(r.dealerQuota);if (r.active) play(r.active); }).catch(() => {});
    }
  }
  C.games.seotda = { id: 'seotda', name: '섯다', icon: '🎴', desc: '화투 두 장 · 딜러·유저', tag: '딜러·유저', open };
})();
