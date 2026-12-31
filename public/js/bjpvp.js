// 블랙잭 유저 대결: 딜러 없이, 21에 가장 가까운 사람이 판돈을 모두 가져가요
(() => {
  C.bjPvp = (room, back) => C.pvpRoom(room, {
    actionLock:true,
    title: '블랙잭 · 유저 대결', back,
    render(box, r, act) {
      const felt = el('div', 'felt bj-pvp-felt'); box.append(felt);
      felt.append(el('div', 'bigmsg', r.status === 'done' ? (r.log || '결과') : r.turn === r.me ? '내 차례예요 — 히트 또는 스탠드' : `${C.displayName(r.turn)} 님 차례예요`));
      for (const p of r.players) {
        const out = r.out.includes(p), mineRow = p === r.me;
        const row = el('div', 'prow' + (r.turn === p && r.status === 'play' ? ' turn' : '') + (mineRow ? ' me' : ''));
        const tot = r.totals[p];
        const state = out ? '포기' : r.fin[p] ? (tot > 21 ? '버스트' : '멈춤') : '';
        const lab = el('div', 'lab'); lab.append(el('span', null, `${C.displayName(p)}${mineRow ? ' (나)' : ''}`), el('b', null, `${tot !== undefined ? tot + '점 ' : ''}${state}`));
        const cards = el('div', 'cards'); (r.shown[p] || []).forEach(c => cards.append(C.card(c)));
        row.append(lab, cards); felt.append(row);
      }
      box.append(el('div', 'note', `판돈 ${won(r.pot)} · 내 배팅 ${won(r.bet)} · 첫 장은 다른 사람에게 보이지 않아요`));
      if (r.status === 'play') {
        const tm = el('div', 'note'); tm.append('남은 시간 ', el('b', 'tm', '')); box.append(tm);
        if (r.turn === r.me) {
          const row = el('div', 'rowbtn');
          row.append(el('button', 'btn', '히트', () => { C.sfx('card'); act('gm_hit',{seq:r.seq}); }), el('button', 'btn ghost', '스탠드', () => act('gm_stand',{seq:r.seq})));
          box.append(row);
        }
      } else box.append(C.pvpResult(r));
      box.append(C.pvpButtons(r, act, back));
    },
  });
})();
