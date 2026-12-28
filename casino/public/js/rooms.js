// 방 목록 (야추 대결 · 루미큐브): 방을 열고 들어가고, 끝난 판은 자동으로 정산
(() => {
  const MAX = { yz: 2, tile: 4, bj: 4, sd: 4 }, NAME = { yz: '야추', tile: '루미큐브', bj: '블랙잭', sd: '섯다' };
  const ENTERED = new Set(); // 이미 들어갔던 방: 자동 입장은 방마다 한 번만
  C.deviceId = (() => { try { let d = localStorage.getItem('casino-dev'); if (!d) { d = newId(); localStorage.setItem('casino-dev', d); } return d; } catch { return newId(); } })();

  // game: 'yz' | 'tile'. onEnter(room): 시작된 방에 들어갈 때 부를 함수
  C.roomLobby = (body, game, onEnter, notice) => {
    let alive = true, timer = 0;
    const entered = ENTERED, settling = new Set();
    const mineBox = el('div', 'rooms'), openBox = el('div', 'rooms'), form = el('div', 'panel');
    body.innerHTML = '';
    if (notice) body.append(el('div', 'bigmsg', notice));
    body.append(el('h2', 'title', '내 방'), mineBox, el('h2', 'title', '열린 방'), openBox, el('h2', 'title', '방 만들기'), form);
    form.append(el('p', 'note', `배팅금을 정해 방을 열면, 같은 배팅으로 ${MAX[game] === 2 ? '1명' : '1~3명'}이 더 들어올 수 있어요.\n시작하면 전원의 배팅이 상금이 되고, 이긴 사람이 모두 가져가요.`));
    C.betInput(form, {
      goText: `${NAME[game]} 방 열기`, onGo: async n => {
        try { await C.api({ do: 'gm_create', id: newId(), game, bet: n }); await C.api({ do: 'me' }); C.toast('방을 열었어요!'); load(); }
        catch (e) { C.toast(e.message); }
      }
    });
    const stop = () => { alive = false; clearTimeout(timer); };

    async function settle(r) {
      if (settling.has(r.id)) return; settling.add(r.id);
      try {
        const s = await C.api({ do: 'gm_settle', id: r.id });
        await C.api({ do: 'gm_ack', id: r.id });
        if (s.ok) {
          if (r.status === 'done') {
            const win = r.winners.includes(r.me);
            C.toast(win ? `${NAME[r.game]} 승리! +${won(s.payout)}` : `${NAME[r.game]} 패배… ${r.winners.join(', ')}님이 이겼어요.`);
            if (win) { C.sfx('win'); C.confetti(30); } else C.sfx('lose');
          } else if (s.payout) C.toast(`취소된 방 · ${won(s.payout)} 돌려받았어요`);
        }
      } catch {}
    }

    async function load() {
      clearTimeout(timer);
      if (!alive) return;
      try {
        const [mine, open] = await Promise.all([C.api({ do: 'gm_mine' }), C.api({ do: 'gm_rooms', game })]);
        if (!alive) return;
        mineBox.innerHTML = '';
        for (const r of mine.rooms.filter(x => x.game === game)) {
          const leftEarly = r.out.includes(r.me) && !r.players.includes(r.me);
          if (r.status === 'done' || r.status === 'cancel' || leftEarly) { await settle(r); continue; }
          const row = el('div', 'room'), tx = el('div', 'tx');
          tx.append(el('b', null, `${r.host}님의 방 · 배팅 ${won(r.bet)}`), el('span', null, r.status === 'wait' ? `${r.players.join(', ')} (${r.players.length}/${MAX[game]})` : '진행 중'));
          row.append(tx);
          if (r.status === 'play') { row.append(el('button', 'btn small', '입장', () => { entered.add(r.id); stop(); onEnter(r); })); if (!entered.has(r.id) && r.starts_in !== undefined) { /* 한 번은 자동으로 들어감 */ entered.add(r.id); stop(); onEnter(r); return; } }
          else {
            if (r.host === r.me) { const go = el('button', 'btn small', '시작', async () => { try { const s = await C.api({ do: 'gm_start', id: r.id }); entered.add(r.id); stop(); onEnter(s.room); } catch (e) { C.toast(e.message); } }); go.disabled = r.players.length < 2; row.append(go); }
            row.append(el('button', 'btn small ghost', r.host === r.me ? '닫기' : '나가기', async () => { try { await C.api({ do: 'gm_leave', id: r.id }); await settleLater(r); load(); } catch (e) { C.toast(e.message); } }));
          }
          mineBox.append(row);
        }
        if (!mineBox.children.length) mineBox.append(el('div', 'empty', '참여 중인 방이 없어요.'));
        openBox.innerHTML = '';
        for (const r of open.rooms.filter(x => !x.joined && !x.gone)) {
          const row = el('div', 'room'), tx = el('div', 'tx');
          tx.append(el('b', null, `${r.host}님의 방`), el('span', null, `배팅 ${won(r.bet)} · ${r.count}/${r.max}`));
          const j = el('button', 'btn small', '들어가기', async () => { try { await C.api({ do: 'gm_join', id: r.id }); await C.api({ do: 'me' }); load(); } catch (e) { C.toast(e.message); } });
          j.disabled = C.state.chips < r.bet; row.append(tx, j); openBox.append(row);
        }
        if (!openBox.children.length) openBox.append(el('div', 'empty', '열린 방이 없어요. 직접 만들어 보세요!'));
      } catch (e) { /* 잠깐 끊겨도 다시 시도 */ }
      if (alive) timer = setTimeout(load, 3000);
    }
    async function settleLater() { await sleep(200); }
    load();
    return stop;
  };

  // 방에서 나오거나 끝난 뒤 결과 정산을 한 번 확인 (판 화면에서 쓰는 도우미)
  C.settleRoom = async r => {
    try {
      const s = await C.api({ do: 'gm_settle', id: r.id });
      await C.api({ do: 'gm_ack', id: r.id });
      return s;
    } catch { return null; }
  };
})();
