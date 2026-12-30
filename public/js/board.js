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
    const reward=C.state.loanStatus?.overdue?Math.floor(d.reward*7/10):d.reward;
    view.innerHTML = ''; view.append(el('h2', 'title', '출석 보너스'));
    const hero = el('div', 'hero');
    hero.append(el('b', null, d.claimed ? `${d.day}일차 출석 완료!` : `오늘은 ${d.day}일차`), el('p', null, d.claimed ? '내일 또 오면 보상이 더 커져요.' : d.day === 1 ? `출석하면 ${won(reward)}을 받아요.` : `${d.day}일 연속! 오늘 보상은 ${won(reward)}이에요.`));
    view.append(hero);
    const grid = el('div', 'days');
    d.table.forEach((v, i) => {
      const n = i + 1, c = el('div', 'day' + (n <= d.streak ? ' done' : '') + (n === d.day && !d.claimed ? ' today' : '') + (n === 10 ? ' big' : ''));
      c.append(el('small', null, `${n}일차`), el('b', null, String(v))); grid.append(c);
    });
    view.append(grid);
    const btn = el('button', 'btn', d.claimed ? '오늘은 이미 받았어요' : `${won(reward)} 받기`, async () => {
      btn.disabled = true;
      try {
        const r = await C.api({ do: 'daily_claim' });
        C.sfx('jackpot'); C.confetti(50); C.toast(`${r.day}일차 출석! +${won(r.reward)}`);
        $('#dailyDot').hidden = true; paint(view, r.daily);
      } catch (e) { C.toast(e.message); btn.disabled = false; }
    });
    btn.disabled = d.claimed; view.append(btn);
    if(C.state.loanStatus?.overdue)view.append(el('p','note','연체 중 출석 보상의 30%가 차감돼요.'));
    view.append(el('p', 'note', '\n연속으로 출석할수록 보상이 커져요.\n하루라도 거르면 1일차(10칩)부터 다시 시작하고,\n10일 연속 출석하면 150칩을 받은 뒤 다시 1일차로 돌아가요.\n출석 기준은 매일 0시(한국 시간)예요.'));
  }

  const rankDate = ms => new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit'
  }).format(new Date(ms));

  function paintRanking(view, r) {
    view.innerHTML = ''; view.append(el('h2', 'title', '랭킹 · 보유 칩'));
    if (r.hidden) {
      const lock = el('div', 'hero rank-notice');
      lock.append(el('div', 'rank-medal', '🔒'), el('b', null, '랭킹 비공개 중'),
        el('p', null, '금요일 0시부터 일요일 오후 6시까지 랭킹을 숨겨요.'),
        el('p', 'rank-open-time', `${rankDate(r.opensAt)} 공개`),
        el('p', null, '공개 시점의 1등에게 주간 보상 기회가 주어져요.'));
      view.append(lock); return;
    }
    const mine = r.me;
    if (r.frozen) {
      const hero = el('div', 'hero rank-notice');
      hero.append(el('div', 'rank-medal', '♛'), el('b', null, r.winner ? (r.winner.hidden?'이번 주 1등 · 비공개':`이번 주 1등 · ${r.winner.name}`) : '이번 주 랭킹 확정'),
        el('p', null, `${rankDate(r.cutoff)} 기준 확정 순위`));
      if (r.winner && !r.winner.hidden) hero.append(el('p', 'rank-open-time', won(r.winner.chips)),
        el('p', null, r.winner.status === 'pending_item' ? '1등 보상 지급 대기' : `1등 보상 · ${r.winner.item??'랜덤 아이템'} 지급 완료`));
      view.append(hero);
      if (mine.rank === 1) view.append(el('div', 'panel rank-mine', '축하해요! 이번 주 1등이에요!\n상점 보관함에서 랜덤 보상 아이템을 확인해 주세요.'));
    } else {
      view.append(el('p', 'note', '첫 주간 랭킹 확정 전이에요. 일요일 오후 6시 기준으로 1등을 확정해요.'));
    }
    view.append(el('p', 'note', r.ownHidden?'내 랭킹 숨기기 적용 중':mine.rank == null ? `전체 ${r.total}명 · 확정된 내 순위가 없어요.` : `전체 ${r.total}명 중 내 순위는 ${mine.rank}위 (${won(mine.chips)})`));
    r.board.forEach((u, i) => {
      const place = u.place ?? i + 1;
      const row = el('div', 'rank' + (mine.rank === place && u.name === mine.name ? ' me' : ''));
      row.append(el('div', 'no', place < 4 ? ['♛', '♕', '♗'][place - 1] : String(place)), el('div', 'nm', u.name), el('div', 'v', won(u.chips)));
      view.append(row);
    });
    if (!r.board.length) view.append(el('div', 'empty', '아직 아무도 없어요.'));
    view.append(el('p', 'note', '보유 칩이 같으면 먼저 가입한 회원이 우선이에요.'));
  }

  C.tabs.board = view => {
    let alive = true, timer = null, boundaryTimer = null, pending = false, boundary = 0;
    const loading = () => { view.innerHTML = ''; view.append(el('h2', 'title', '랭킹 · 보유 칩'), el('div', 'empty', '랭킹 공개 여부 확인 중…')); };
    const refresh = async () => {
      if (!alive || pending) return;
      clearTimeout(timer); pending = true;
      const started = performance.now();
      if (boundary && started >= boundary) loading(); // 금요일 0시가 되면 기존 순위부터 가림
      let delay = 30000;
      try {
        const r = await C.api({ do: 'board' });
        if (!alive) return;
        const left = Math.max(0, r.nextChangeAt - r.now - (performance.now() - started));
        boundary = performance.now() + left;
        clearTimeout(boundaryTimer);
        // 일반 폴링 요청이 지연되더라도 공개 종료 시각에 이미 렌더된 보유 칩을 지운다.
        if (!r.hidden) boundaryTimer = setTimeout(() => { if (alive) { loading(); refresh(); } }, Math.max(0, left));
        if (!r.hidden && left <= 0) { loading(); delay = 250; }
        else { paintRanking(view, r); delay = Math.min(30000, Math.max(100, left)); }
      } catch (e) {
        if (!alive) return;
        view.innerHTML = ''; view.append(el('h2', 'title', '랭킹 · 보유 칩'), el('div', 'empty', e.message));
        delay = 5000;
      } finally {
        pending = false;
        if (alive) timer = setTimeout(refresh, delay);
      }
    };
    const visibility = () => { if (!document.hidden && alive) { loading(); refresh(); } };
    document.addEventListener('visibilitychange', visibility);
    C.setCleanup(() => { alive = false; clearTimeout(timer); clearTimeout(boundaryTimer); document.removeEventListener('visibilitychange', visibility); });
    loading(); refresh();
  };
})();
