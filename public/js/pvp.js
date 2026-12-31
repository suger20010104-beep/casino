// 유저끼리 하는 카드 게임(블랙잭 · 섯다)의 방 화면. 서버가 모든 판정을 하고, 여기서는 상태를 받아 그리기만 해요.
(() => {
  const ICON = ['', '🎍', '🐦', '🌸', '🍃', '💐', '🌺', '🌱', '🌕', '🌼', '🍁'];
  const MON = ['', '송학', '매조', '벚꽃', '흑싸리', '난초', '모란', '홍싸리', '공산', '국화', '단풍'];
  // 화투: 0~9 는 1~10월의 첫 장(1·3·8월은 광), 10~19 는 둘째 장
  C.hwatu = c => {
    if (c < 0) return el('div', 'hcard back', '?');
    const m = (c % 10) + 1, gw = c < 10 && (m === 1 || m === 3 || m === 8);
    const d = el('div', 'hcard' + (gw ? ' gw' : ''));
    d.append(el('span', 'hm', `${m}월`), el('span', 'hi', ICON[m]), el('span', 'hn', gw ? '光 광' : MON[m]));
    return d;
  };

  // opt: { title, render(box, room, act), back() }
  C.pvpRoom = (room, opt) => {
    const body = C.gameFrame(opt.title, () => { stop(); opt.back(); });
    const box = el('div'); body.append(box);
    let badgeRevision=-1, failedRender=false;
    let alive = true, timer = 0, last = -1, cur = room, settled = false, acting=false;
    function lockActions(lock=true){if(!opt.actionLock)return;for(const b of box.querySelectorAll('button')){if(lock){if(!('pvpDisabled' in b.dataset))b.dataset.pvpDisabled=b.disabled?'1':'0';b.disabled=true;}else if('pvpDisabled' in b.dataset){b.disabled=b.dataset.pvpDisabled==='1';delete b.dataset.pvpDisabled;}}}
    const stop = () => { alive = false; clearTimeout(timer); };
    C.setCleanup(stop);

    async function finishUp(r) {
      if (settled) return; settled = true;
      const s = await C.settleRoom(r);
      try { await C.api({ do: 'me' }); } catch {}
      if (!s || !s.ok) return;
      const win = r.winners.includes(r.me);
      if (r.status === 'done') { C.sfx(win ? 'win' : 'lose'); if (win) C.confetti(30); }
    }
    function apply(r) {
      if (!alive || r.seq < last) return; // 늦게 도착한 조회로 교환 전 패가 다시 표시되지 않게 함
      cur = r;
      if (failedRender || r.seq !== last || badgeRevision!==C.rankEmojiRev) {
        box.innerHTML = '';
        try { opt.render(box,r,act); last=r.seq;badgeRevision=C.rankEmojiRev;failedRender=false;if(acting)lockActions(); }
        catch(e){ last=r.seq;failedRender=true;box.innerHTML=''; box.append(el('div','empty','게임 화면을 다시 불러오는 중이에요.'),el('button','btn ghost','다시 표시하기',()=>apply(cur)));console.error('게임 화면 렌더링 오류',e); }
      }
      const t = box.querySelector('.tm'); if (t) t.textContent = `${Math.ceil(r.wait_ms / 1000)}초`;
      if (r.status === 'done' || r.status === 'cancel') finishUp(r);
    }
    async function act(name, extra) {
      if(!alive||(opt.actionLock&&acting))return;
      if(opt.actionLock){acting=true;lockActions();}
      try { const x = await C.api({ do: name, id: cur.id, ...extra }); apply(x.room); }
      catch (e) { if(alive){C.toast(e.message);if(opt.actionLock)try{apply((await C.api({do:'gm_get',id:cur.id})).room);}catch{}} }
      finally {if(opt.actionLock){await sleep(420);acting=false;if(alive)lockActions(false);}}
    }
    async function poll() {
      if (!alive) return;
      try { apply((await C.api({ do: 'gm_get', id: cur.id })).room); } catch {}
      if (alive && cur.status !== 'done' && cur.status !== 'cancel') timer = setTimeout(poll, 1500);
    }
    apply(room); poll();
    return stop;
  };

  // 공통: 결과 문구
  C.pvpResult = r => {
    const win = r.winners.includes(r.me), n = r.winners.length, pay = r.payout ?? (win ? Math.floor(r.pot / n) : 0);
    const box = el('div', 'bigmsg ' + (win ? 'win' : 'lose'));
    box.textContent = r.status === 'cancel' ? '판이 취소됐어요 · 배팅을 돌려받아요'
      : win ? `${n > 1 ? '무승부 · 판돈을 나눠요' : '승리!'}\n${won(pay)} 지급 · 순손익 ${pay - r.bet >= 0 ? '+' : '−'}${won(Math.abs(pay - r.bet))}`
      : `${r.winners.map(C.displayName).join(', ')} 님이 이겼어요\n−${won(Math.abs(r.net ?? -r.bet))}`;
    return box;
  };
  C.pvpButtons = (r, act, back, quitName = 'gm_quit') => {
    const row = el('div');
    if (r.status === 'play' && !r.out.includes(r.me)) row.append(el('button', 'btn ghost small', '포기하기', () => act(quitName)));
    if (r.status === 'done' || r.status === 'cancel' || r.out.includes(r.me)) row.append(el('button', 'btn', '방 목록으로', back));
    return row;
  };
})();
