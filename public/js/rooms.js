// 모든 공개 유저 대결 방: 모집, 방장 시작 알림, 정산
(() => {
  const MAX = { yz: 2, tile: 4, bj: 4, sd: 4, rr: 3, curse: 3, horse: 6 }, NAME = { yz: '야추', tile: '루미큐브', bj: '블랙잭', sd: '섯다', rr: '러시안 룰렛', curse: '저주탄 룰렛', horse: '경마' };
  const ENTERED = new Set(); // 이미 들어갔던 방: 자동 입장은 방마다 한 번만
  C.deviceId = (() => { try { let d = localStorage.getItem('casino-dev'); if (!d) { d = newId(); localStorage.setItem('casino-dev', d); } return d; } catch { return newId(); } })();

  const ROSTERS = new Map(), HORSE_READY=new Set(); // 방별 지난 인원; 재조회마다 같은 알림을 반복하지 않음
  // onEnter(room): 시작된 방으로 입장
  C.roomLobby = (body, game, onEnter, notice, targetId = null) => {
    let alive = true, timer = 0, loading = false, reload = false, prompt = null, promptedRoom = null;
    const starting = new Set();
    const entered = ENTERED, settling = new Set();
    const mineBox = el('div', 'rooms'), openBox = el('div', 'rooms'), form = el('div', 'panel');
    body.innerHTML = '';
    if (notice) body.append(el('div', 'bigmsg', notice));
    body.append(el('h2', 'title', '내 방'), mineBox, el('h2', 'title', '열린 방'), openBox, el('h2', 'title', '방 만들기'), form);
    if(game==='tile'){form.hidden=true;openBox.hidden=true;for(const h of body.querySelectorAll('h2'))if(h.textContent!=='내 방')h.hidden=true;}
    form.append(el('p', 'note', game==='horse'?'2~6인 · 1인당 같은 배팅금 · 한 마리씩 선택\n1등 말 당첨자끼리 총 배팅금 +200칩을 나눠요. 아무도 맞히지 못하면 전원 패배예요.':`배팅금을 정해 방을 열면, 같은 배팅으로 ${MAX[game] === 2 ? '1명' : `1~${MAX[game]-1}명`}이 더 들어올 수 있어요.\n시작하면 전원의 배팅이 상금이 되고, 이긴 사람이 모두 가져가요.`));
    const lockNote=el('p','note','대출 연체 중에는 새 유저 대결을 이용할 수 없어요.');lockNote.hidden=!C.state.loanStatus?.overdue;form.append(lockNote);
    const betControl=C.betInput(form, {
      goText: `${NAME[game]} 방 열기`, onGo: async n => {
        try { await C.api({ do: 'gm_create', id: newId(), game, bet: n }); await C.api({ do: 'me' }); C.toast('방을 열었어요!'); load(); }
        catch (e) { C.toast(e.message); }
      }
    });
    const dismiss = () => {
      if (prompt) { if (prompt.open) prompt.close(); prompt.remove(); }
      prompt = null; promptedRoom = null;
    };
    const stop = () => { alive = false; clearTimeout(timer); dismiss(); };
    async function startRoom(r) {
      if (!alive || starting.has(r.id)) return;
      starting.add(r.id);
      if (prompt && promptedRoom === r.id) prompt.querySelectorAll('button').forEach(b => b.disabled = true);
      try {
        const s = await C.api({ do: 'gm_start', id: r.id });
        if (!alive) return;
        if (!['play','done'].includes(s.room?.status)) throw Error('게임을 시작할 수 없어요. 인원을 다시 확인해 주세요.');
        entered.add(r.id); stop(); onEnter(s.room);
      } catch (e) {
        if (alive) { dismiss(); C.toast(e.message); load(); }
      } finally { starting.delete(r.id); }
    }
    function notifyReady(r, full, sound = true) {
      if (!alive || starting.has(r.id)) return;
      dismiss();
      prompt = el('dialog', 'room-start-dialog');
      promptedRoom = r.id;
      const title = el('h3', '', full ? '인원이 다 찼어요. 시작할까요?' : '상대방이 들어왔어요. 시작할까요?');
      const count = el('p', 'note', `${NAME[game]} · ${r.players.length}/${r.private?2:MAX[game]}명\n${r.players.map(C.displayName).join(', ')}`);
      const actions = el('div', 'rowbtn');
      actions.append(el('button', 'btn', '시작하기', () => startRoom(r)), el('button', 'btn ghost', '더 기다리기', dismiss));
      prompt.append(title, count, actions);
      prompt.setAttribute('aria-label', '게임 시작 안내');
      prompt.addEventListener('cancel', e => { e.preventDefault(); dismiss(); });
      document.body.append(prompt);
      if (typeof prompt.showModal === 'function') prompt.showModal();
      else prompt.setAttribute('open', '');
      if (sound) C.sfx(full ? 'room_full' : 'room_join');
    }
    function checkRoster(r) {
      if(r.forced)return;
      const prev = ROSTERS.get(r.id);
      const names = r.players.slice();
      ROSTERS.set(r.id, names);
      if (r.host !== r.me || r.status !== 'wait') {
        if (promptedRoom === r.id) dismiss();
        return;
      }
      const joined = !prev || names.some(n => !prev.includes(n));
      const full = (r.private?names.length===2:MAX[game] > 2 && names.length === MAX[game]);
      if (names.length < 2 || (game==='horse'&& !r.horsePicks?.every(p=>p.horse))) {
        if(game==='horse'){HORSE_READY.delete(r.id);if(names.length>=2&&joined){C.sfx(full?'room_full':'room_join');C.toast(full?'인원이 다 찼어요! 말 선택을 기다려 주세요.':'참가자가 들어왔어요! 말 선택을 기다려 주세요.');}}
        if (promptedRoom === r.id) dismiss();
        return;
      }
      const newlyReady=game==='horse'&&!HORSE_READY.has(r.id);if(game==='horse')HORSE_READY.add(r.id);
      if (joined||newlyReady) notifyReady(r, full);
      else if (promptedRoom === r.id && prev?.length !== names.length) notifyReady(r, full, false);
    }

    async function settle(r) {
      if (settling.has(r.id)) return; settling.add(r.id);
      try {
        const s = await C.api({ do: 'gm_settle', id: r.id });
        await C.api({ do: 'gm_ack', id: r.id });
        if (s.ok || r.forced || r.tie) {
          if (r.tie) { C.toast(`${NAME[r.game]} 무승부 · ${won(r.bet)} 돌려받았어요`); C.sfx('chip'); }
          else if (r.status === 'done') {
            const win = r.winners.includes(r.me);
            C.toast(win ? `${NAME[r.game]} 승리! ${won(r.payout??s.payout)} 지급` : `${NAME[r.game]} 패배… ${r.winners.map(C.displayName).join(', ')}님이 이겼어요.`);
            if (win) { C.sfx('win'); C.confetti(30); } else C.sfx('lose');
          } else if (s.payout||r.payout) C.toast(`취소된 방 · ${won(s.payout||r.payout)} 돌려받았어요`);
        }
      } catch {}
      finally { settling.delete(r.id); }
    }

    async function load() {
      clearTimeout(timer);
      if (!alive) return;
      if (loading) { reload = true; return; }
      loading = true;
      try {
        const [mine, open] = await Promise.all([C.api({ do: 'gm_mine' }), C.api({ do: 'gm_rooms', game })]);
        if (!alive) return;
        const restricted=!!C.state.loanStatus?.overdue;lockNote.hidden=!restricted;if(betControl?.go)betControl.go.disabled=restricted;
        mineBox.innerHTML = '';
        const myRooms = mine.rooms.filter(x => x.game === game).sort((a,b)=>Number(b.id===targetId)-Number(a.id===targetId));
        if (promptedRoom && !myRooms.some(r => r.id === promptedRoom && r.status === 'wait')) dismiss();
        for (const r of myRooms) {
          const leftEarly = r.out.includes(r.me) && !r.players.includes(r.me);
          if(game==='horse'&&r.status==='done'&&!leftEarly){entered.add(r.id);stop();onEnter(r);return;}
          if (r.status === 'done' || r.status === 'cancel' || leftEarly) { ROSTERS.delete(r.id); if (promptedRoom === r.id) dismiss(); await settle(r); continue; }
          checkRoster(r);
          const row = el('div', 'room'), tx = el('div', 'tx');
          tx.append(el('b', null, `${r.forced?'⚔️ 야차 · ':r.private?'비공개 · ':''}${C.displayName(r.host)}님의 방 · 배팅 ${won(r.bet)}`), el('span', null, r.status === 'wait' ? `${r.players.map(C.displayName).join(', ')} (${r.players.length}/${r.private?2:MAX[game]})` : '진행 중'));
          row.append(tx);
          if (r.status === 'play') { row.append(el('button', 'btn small', '입장', () => { entered.add(r.id); stop(); onEnter(r); })); if ((!targetId||r.id===targetId) && !entered.has(r.id) && r.starts_in !== undefined) { /* 한 번은 자동으로 들어감 */ entered.add(r.id); stop(); onEnter(r); return; } }
          else if(r.forced){
            tx.append(el('span','room-ready','거절 불가 · 200칩 차감 완료 · 승리 800칩'));
            if(r.ready?.[r.me])tx.append(el('span','room-waiting','상대방 준비 대기 중 (24시간)'));
            else row.append(el('button','btn small','준비하기',async()=>{try{await C.api({do:'gm_ready',id:r.id});load();}catch(e){C.toast(e.message);}}));
          } else {
            if(game==='horse'&&C.horsePickControl){row.classList.add('horse-room');tx.append(C.horsePickControl(r,async horse=>{try{await C.api({do:'gm_horse_pick',id:r.id,horse});load();}catch(e){C.toast(e.message);}}));}
            if (r.host === r.me && r.players.length >= 2) {
              const go = el('button', 'btn small', '시작하기', () => startRoom(r));
              go.disabled = starting.has(r.id)||restricted||(game==='horse'&&!r.horsePicks?.every(p=>p.horse)); row.append(go);
              tx.append(el('span', 'room-ready', game==='horse'&&!r.horsePicks?.every(p=>p.horse)?'모든 참가자의 말 선택을 기다리는 중':r.players.length === (r.private?2:MAX[game]) ? '인원이 다 찼어요!' : '시작할 수 있어요!'));
            } else tx.append(el('span', 'room-waiting', r.host === r.me ? '참가자를 기다리는 중' : '방장이 시작할 때까지 기다려 주세요.'));
            row.append(el('button', 'btn small ghost', r.host === r.me ? '닫기' : '나가기', async () => { try { await C.api({ do: 'gm_leave', id: r.id }); await settleLater(r); load(); } catch (e) { C.toast(e.message); } }));
          }
          mineBox.append(row);
        }
        if (!mineBox.children.length) mineBox.append(el('div', 'empty', '참여 중인 방이 없어요.'));
        openBox.innerHTML = '';
        for (const r of open.rooms.filter(x => !x.joined && !x.gone)) {
          const row = el('div', 'room'), tx = el('div', 'tx');
          tx.append(el('b', null, `${C.displayName(r.host)}님의 방`), el('span', null, `배팅 ${won(r.bet)} · ${r.count}/${r.max}`));
          const j = el('button', 'btn small', '들어가기', async () => { try { await C.api({ do: 'gm_join', id: r.id }); await C.api({ do: 'me' }); load(); } catch (e) { C.toast(e.message); } });
          j.disabled = restricted||C.state.chips < r.bet || r.count >= r.max; if (r.count >= r.max) j.textContent = '만석'; row.append(tx, j); openBox.append(row);
        }
        if (!openBox.children.length) openBox.append(el('div', 'empty', '열린 방이 없어요. 직접 만들어 보세요!'));
      } catch (e) { /* 잠깐 끊겨도 다시 시도 */ }
      finally {
        loading = false;
        if (alive) {
          if (reload) { reload = false; timer = setTimeout(load, 0); }
          else timer = setTimeout(load, 2000);
        }
      }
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
