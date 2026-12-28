// 출석 보너스 · 랭킹
(() => {
  C.tabs = C.tabs || {};

  // 출석: 연속으로 오면 1일차 10칩 → 10일차 150칩. 하루라도 거르면 1일차(10칩)부터, 10일차 뒤에는 다시 1일차
  C.tabs.daily = async view => {
    view.innerHTML = '';
    view.append(el('h2', 'title', '출석 보너스'));
    let me;
    try { me = await C.api({ do: 'me' }); } catch (e) { view.append(el('div', 'empty', e.message)); return; }
    paint(view, me.daily);
  };
  function paint(view, d) {
    view.innerHTML = ''; view.append(el('h2', 'title', '출석 보너스'));
    const hero = el('div', 'hero');
    hero.append(el('b', null, d.claimed ? `${d.day}일차 출석 완료!` : `오늘은 ${d.day}일차`), el('p', null, d.claimed ? '내일 또 오면 보상이 더 커져요.' : d.day === 1 ? `출석하면 ${won(d.reward)}을 받아요.` : `${d.day}일 연속! 오늘 보상은 ${won(d.reward)}이에요.`));
    view.append(hero);
    const grid = el('div', 'days');
    d.table.forEach((v, i) => {
      const n = i + 1, c = el('div', 'day' + (n <= d.streak ? ' done' : '') + (n === d.day && !d.claimed ? ' today' : '') + (n === 10 ? ' big' : ''));
      c.append(el('small', null, `${n}일차`), el('b', null, String(v))); grid.append(c);
    });
    view.append(grid);
    const btn = el('button', 'btn', d.claimed ? '오늘은 이미 받았어요' : `${won(d.reward)} 받기`, async () => {
      btn.disabled = true;
      try {
        const r = await C.api({ do: 'daily_claim' });
        C.sfx('jackpot'); C.confetti(50); C.toast(`${r.day}일차 출석! +${won(r.reward)}`);
        $('#dailyDot').hidden = true; paint(view, r.daily);
      } catch (e) { C.toast(e.message); btn.disabled = false; }
    });
    btn.disabled = d.claimed; view.append(btn);
    view.append(el('p', 'note', '\n연속으로 출석할수록 보상이 커져요.\n하루라도 거르면 1일차(10칩)부터 다시 시작하고,\n10일 연속 출석하면 150칩을 받은 뒤 다시 1일차로 돌아가요.\n출석 기준은 매일 0시(한국 시간)예요.'));
  }

  C.tabs.board = async view => {
    view.innerHTML = ''; view.append(el('h2', 'title', '랭킹 · 보유 칩'));
    let r;
    try { r = await C.api({ do: 'board' }); } catch (e) { view.append(el('div', 'empty', e.message)); return; }
    const mine = r.me;
    view.append(el('p', 'note', `전체 ${r.total}명 중 내 순위는 ${mine.rank}위 (${won(mine.chips)})`));
    r.board.forEach((u, i) => {
      const row = el('div', 'rank' + (u.name === mine.name ? ' me' : ''));
      row.append(el('div', 'no', i < 3 ? ['♛', '♕', '♗'][i] : String(i + 1)), el('div', 'nm', u.name), el('div', 'v', won(u.chips)));
      view.append(row);
    });
    if (!r.board.length) view.append(el('div', 'empty', '아직 아무도 없어요.'));
  };
})();
