// 러시안 룰렛 (세광특별시에서 가져옴): 6칸 중 한 칸이 꽝, 번갈아 당기고 걸린 쪽이 짐
// 딜러전(이기면 3배, 하루 6번) · 유저전(진 사람은 건 칩만 잃음, 이긴 사람이 양쪽 배팅을 모두 가져감)
(() => {
  const GUN_SVG = (() => {
    const box = (x, y, w, h, c) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${c}"/>`;
    return '<svg viewBox="0 0 48 24" shape-rendering="crispEdges" aria-hidden="true">' + [
      [23, 4, 24, 7, '#15171d'], [24, 5, 22, 3, '#aab3c2'], [24, 8, 22, 2, '#5d6678'], [43, 2, 3, 2, '#15171d'], [23, 11, 16, 2, '#3b4150'],
      [10, 3, 15, 12, '#15171d'], [11, 4, 13, 10, '#7c869a'], [11, 6, 13, 2, '#c3cbd8'], [11, 10, 13, 2, '#4a5264'], [6, 5, 5, 8, '#5d6678'], [5, 2, 4, 4, '#15171d'],
      [3, 11, 10, 6, '#15171d'], [2, 15, 9, 5, '#15171d'], [1, 19, 9, 4, '#15171d'], [4, 12, 8, 4, '#8a5230'], [3, 16, 7, 4, '#8a5230'], [2, 20, 7, 2, '#6b3d22'],
      [13, 15, 9, 1, '#15171d'], [21, 15, 1, 4, '#15171d'], [13, 19, 9, 1, '#15171d'], [16, 15, 2, 3, '#c3cbd8']
    ].map(v => box(...v)).join('') + '</svg>';
  })();

  // 핏자국: 화면 전체(blood)면 잠시 뒤 사라짐
  function bloodSplash(at, cls) {
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'), R = (a, b) => a + Math.random() * (b - a), full = cls === 'blood';
    svg.setAttribute('viewBox', full ? '0 0 90 160' : '0 0 60 28'); svg.setAttribute('class', cls); svg.setAttribute('aria-hidden', 'true');
    if (full) svg.setAttribute('preserveAspectRatio', 'none');
    const add = (name, a) => { const n = document.createElementNS(NS, name); for (const k in a) n.setAttribute(k, a[k]); svg.append(n); };
    const blot = (x, y, r_) => {
      const fill = Math.random() < .5 ? '#8e0b10' : '#b3141a';
      add('circle', { cx: x, cy: y, r: r_, fill });
      for (let i = 0; i < 9; i++) { const a = R(0, 6.28), d = r_ * R(.9, 2.4); add('circle', { cx: x + Math.cos(a) * d, cy: y + Math.sin(a) * d, r: r_ * R(.08, .4), fill }); }
    };
    if (full) {
      for (const [x, y, r_] of [[12, 22, 9], [76, 40, 11], [24, 118, 7], [70, 132, 12], [50, 72, 5], [8, 80, 5]]) {
        const cx = x + R(-5, 5), cy = y + R(-7, 7); blot(cx, cy, r_);
        add('rect', { x: cx - 1, y: cy, width: R(1.2, 2.4), height: R(12, 34), rx: 1, fill: '#8e0b10' });
      }
    } else for (let i = 0; i < 4; i++) blot(R(14, 46), R(8, 20), R(2, 5));
    at.append(svg);
    if (full) setTimeout(() => svg.remove(), 4500);
    return svg;
  }

  // 테이블 위의 권총: 총구는 당길 차례인 쪽을 향함 (나=아래, 상대=위)
  function gunTable(root, otherName) {
    const t = el('div', 'rtable'), top = el('span', 'rname top', otherName), me = el('span', 'rname bottom', '나'), gun = el('div', 'rgun'), kick = el('div', 'rkick');
    const count = el('span', 'rcount', ''); kick.innerHTML = GUN_SVG; kick.append(el('i', 'rflash')); gun.append(kick);
    t.append(top, gun, me, count); root.append(t);
    let angle = 0;
    const turn = a => gun.style.transform = `translate(-50%,-50%) rotate(${a}deg)`;
    turn(0);
    return {
      t,
      aim(mine) { angle = mine ? 90 : -90; turn(angle); top.classList.toggle('on', !mine); me.classList.toggle('on', mine); t.setAttribute('aria-label', `권총이 ${mine ? '내' : otherName} 쪽을 향해 있어요`); },
      left(n) { count.textContent = `남은 칸\n${n}`; },
      // 방아쇠를 당긴 순간. victimMe: 총구가 향한 쪽이 나인지
      async fire(hit, victimMe) {
        t.classList.remove('fire', 'click'); t.querySelector('.rword')?.remove(); void t.offsetWidth;
        t.classList.add(hit ? 'fire' : 'click'); t.append(el('span', 'rword', hit ? '탕!' : '철컥'));
        if (!hit) { C.sfx('dry'); await sleep(700); return; }
        C.sfx('bang');
        if (victimMe) bloodSplash(document.body, 'blood'); else { const stain = bloodSplash(t, 'rstain'); stain.style.top = '0'; }
        await sleep(1300);
      }
    };
  }

  const refresh = () => C.api({ do: 'me' }).catch(() => {});

  function open() {
    const body = C.gameFrame('러시안 룰렛');
    let alive = true, timer = 0;
    C.setCleanup(() => { alive = false; clearTimeout(timer); });
    menu();

    async function menu() {
      clearTimeout(timer); body.innerHTML = '';
      const p = el('div', 'panel'); body.append(p);
      p.append(el('p', 'note', '6칸 중 한 칸이 꽝이에요.\n번갈아 방아쇠를 당기고, 걸린 쪽이 져요.'));
      const st = await C.api({ do: 'rd_status' }).catch(() => null);
      if (!alive) return;
      const left = st ? st.remaining : '?';
      body.append(el('button', 'btn red', `딜러와 하기 · 3배 (오늘 ${left}번 남음)`, () => dealer(st)));
      body.append(el('button', 'btn', '유저와 하기', pvp));
    }

    // ── 딜러전 ──
    function dealer(st) {
      body.innerHTML = '';
      if (st && st.active) return play(st.active.bet, st.active.n);
      if (st && !st.remaining) { body.append(el('div', 'empty', '오늘은 딜러와 6번을 모두 했어요.\n내일 다시 오세요!')); body.append(el('button', 'btn ghost', '뒤로', menu)); return; }
      const p = el('div', 'panel'); body.append(p);
      p.append(el('p', 'note', `이기면 건 칩의 3배를 받아요.\n딜러전은 하루 6번까지, 한 번에 최대 ${C.MAX_BET}칩이에요.`));
      C.betInput(p, {
        goText: '걸고 시작하기', onGo: async n => {
          try { const r = await C.api({ do: 'rd_start', bet: n }); play(r.bet, r.n || 0); } catch (e) { C.toast(e.message); }
        }
      });
      body.append(el('button', 'btn ghost', '뒤로', menu));
    }
    function play(bet, n0) {
      body.innerHTML = '';
      let n = n0, busy = false;
      const msg = el('div', 'bigmsg', `배팅 ${won(bet)}\n여섯 칸 중 한 칸이 꽝이에요.\n먼저 당기세요!`);
      body.append(msg);
      const g = gunTable(body, '딜러'); g.aim(true); g.left(6 - n);
      const row = el('div'); body.append(row);
      const pullBtn = el('button', 'btn red', '방아쇠 당기기', pull), quit = el('button', 'btn ghost', '포기하기 (건 칩을 잃어요)', async () => {
        if (busy) return;
        if (!quit.dataset.sure) { quit.dataset.sure = 1; quit.textContent = '정말 포기할까요? 한 번 더'; setTimeout(() => { delete quit.dataset.sure; quit.textContent = '포기하기 (건 칩을 잃어요)'; }, 3000); return; }
        try { await C.api({ do: 'rd_quit' }); } catch {}
        C.toast(`포기했어요. −${won(bet)}`); menu();
      });
      row.append(pullBtn, quit);
      async function pull() {
        if (busy) return; busy = true; pullBtn.disabled = true; quit.disabled = true;
        g.aim(true); await sleep(450);
        let r;
        try { r = await C.api({ do: 'rd_pull', defer: true }); }
        catch (e) { busy = false; pullBtn.disabled = false; quit.disabled = false; C.toast(e.message); return; }
        for (const ev of r.events) {
          if (!alive) return;
          if (ev.who === 'dealer') { msg.textContent = '딜러의 차례…'; g.aim(false); await sleep(700); }
          await g.fire(ev.hit, ev.who === 'me');
          if (!ev.hit) { n++; g.left(6 - n); msg.textContent = ev.who === 'me' ? '철컥… 빈칸이에요!\n이제 딜러의 차례예요.' : '딜러도 빈칸이에요!\n당기세요!'; }
        }
        if (!alive) return;
        C.setChips(r.chips);
        if (!r.done) { g.aim(true); busy = false; pullBtn.disabled = false; quit.disabled = false; return; }
        row.innerHTML = '';
        if (r.win) { msg.className = 'bigmsg win'; msg.textContent = `딜러가 걸렸어요!\n+${won(r.payout)} (3배)`; C.sfx('win'); C.confetti(40); }
        else { msg.className = 'bigmsg lose'; msg.textContent = `탕! 당신이 걸렸어요…\n−${won(bet)}`; C.sfx('lose'); }
        row.append(el('button', 'btn', '다시 하기', () => menu()), el('button', 'btn ghost', '로비로', () => C.home()));
      }
    }

    // ── 유저전 ──
    async function pvp() {
      clearTimeout(timer); body.innerHTML = '';
      const list = el('div', 'rooms'), form = el('div', 'panel');
      body.append(el('p', 'note', '상대의 이름과 배팅금을 적어 도전하세요.\n상대가 받으면 바로 시작하고, 이긴 사람이 양쪽 배팅을 모두 가져가요.'), list, form);
      const who = el('input'); who.placeholder = '상대 이름'; who.maxLength = 12; who.style.cssText = 'width:100%;margin-bottom:10px;padding:12px;font-size:16px;color:var(--cream);background:#0c0609;border:1px solid #5b4216;border-radius:8px';
      form.append(who);
      C.betInput(form, {
        goText: '도전하기', onGo: async n => {
          const to = who.value.normalize('NFC').trim();
          if (!to) return C.toast('상대 이름을 적어 주세요.');
          try { await C.api({ do: 'rr_invite', id: newId(), to, bet: n }); await refresh(); C.toast(`${to}님에게 도전장을 보냈어요!`); load(); } catch (e) { C.toast(e.message); }
        }
      });
      body.append(el('button', 'btn ghost', '뒤로', menu));
      const load = async () => {
        clearTimeout(timer);
        let matches;
        try { matches = (await C.api({ do: 'rr_list' })).matches; } catch (e) { if (alive) timer = setTimeout(load, 4000); return; }
        if (!alive) return;
        list.innerHTML = '';
        for (const m of matches) {
          const other = m.a === m.me ? m.b : m.a;
          if (m.status === 'done' || m.status === 'cancel') { await settle(m); continue; }
          const row = el('div', 'room'), tx = el('div', 'tx'); tx.append(el('b', null, `${other}님 · ${won(m.bet)}`));
          if (m.status === 'play') {
            tx.append(el('span', null, m.turn === m.me ? '내 차례!' : '상대 차례'));
            row.append(tx, el('button', 'btn small', '입장', () => match(m.id)));
          } else if (m.a === m.me) {
            tx.append(el('span', null, '대답을 기다리는 중'));
            row.append(tx, el('button', 'btn small ghost', '취소', async () => { try { await C.api({ do: 'rr_cancel', id: m.id }); load(); } catch (e) { C.toast(e.message); } }));
          } else {
            tx.append(el('span', null, '도전이 왔어요'));
            const acc = el('button', 'btn small', '받기', async () => { try { await C.api({ do: 'rr_accept', id: m.id }); await refresh(); match(m.id); } catch (e) { C.toast(e.message); load(); } });
            acc.disabled = C.state.chips < m.bet;
            row.append(tx, acc, el('button', 'btn small ghost', '거절', async () => { try { await C.api({ do: 'rr_cancel', id: m.id }); load(); } catch (e) { C.toast(e.message); } }));
          }
          list.append(row);
        }
        if (!list.children.length) list.append(el('div', 'empty', '진행 중인 대결이 없어요.'));
        timer = setTimeout(load, 3000);
      };
      load();
    }
    // 끝난 판 정산: 이긴 사람이 2배, 취소된 판은 건 칩을 돌려받음
    async function settle(m) {
      try {
        const r = await C.api({ do: 'rr_settle', id: m.id });
        await C.api({ do: 'rr_ack', id: m.id });
        if (r.ok && m.status === 'done') C.toast(m.winner === m.me ? `러시안룰렛 승리! +${won(r.payout)}` : `${m.winner}님이 이겼어요. −${won(m.bet)}`);
        else if (r.ok && r.payout) C.toast(`취소된 대결 · ${won(r.payout)} 돌려받았어요`);
      } catch {}
    }
    async function match(id) {
      clearTimeout(timer); body.innerHTML = '';
      let m;
      try { m = (await C.api({ do: 'rr_get', id })).match; } catch (e) { C.toast(e.message); return pvp(); }
      const other = m.a === m.me ? m.b : m.a;
      const info = el('div', 'bigmsg', ''); body.append(info);
      const g = gunTable(body, other); g.left(6 - m.n);
      const row = el('div'); body.append(row);
      let seen = m.n, busy = false, finished = false;
      const pullBtn = el('button', 'btn red', '방아쇠 당기기', async () => {
        if (busy || finished) return; busy = true; pullBtn.disabled = true;
        try { const r = await C.api({ do: 'rr_pull', id, n: cur.n }); await show(r.match); } catch (e) { C.toast(e.message); }
        busy = false;
      });
      const giveUp = el('button', 'btn ghost', '포기하기 (진 것으로 처리)', async () => {
        if (finished) return;
        if (!giveUp.dataset.sure) { giveUp.dataset.sure = 1; giveUp.textContent = '정말 포기할까요? 한 번 더'; setTimeout(() => { delete giveUp.dataset.sure; giveUp.textContent = '포기하기 (진 것으로 처리)'; }, 3000); return; }
        try { await show((await C.api({ do: 'rr_forfeit', id })).match); } catch (e) { C.toast(e.message); }
      });
      row.append(pullBtn, giveUp, el('button', 'btn ghost', '대결 목록으로', pvp));
      let cur = m;
      async function show(nm) {
        if (!alive || finished) return;
        const mineTurn = nm.status === 'play' && nm.turn === nm.me;
        if (nm.n > seen) { // 상대가 당긴 것(또는 내가 당긴 것): 빈칸
          g.aim(((nm.n - 1) % 2 ? nm.b : nm.a) === nm.me); // 방금 당긴 사람 쪽을 향함
          await g.fire(false, false); seen = nm.n; g.left(6 - seen);
        }
        cur = nm;
        if (nm.status === 'done') {
          finished = true;
          const loser = nm.winner === nm.a ? nm.b : nm.a, loserMe = loser === nm.me;
          g.aim(loserMe);
          await sleep(500);
          if (nm.shot) await g.fire(true, loserMe);
          const win = nm.winner === nm.me;
          info.className = 'bigmsg ' + (win ? 'win' : 'lose');
          info.textContent = nm.shot ? (win ? `${other}님이 걸렸어요!\n+${won(nm.bet * 2)}` : `탕! 당신이 걸렸어요…\n−${won(nm.bet)}`) : (win ? `${other}님이 나갔어요.\n+${won(nm.bet * 2)}` : `졌어요…\n−${won(nm.bet)}`);
          C.sfx(win ? 'win' : 'lose'); if (win) C.confetti(30);
          pullBtn.hidden = true; giveUp.hidden = true;
          await settle(nm); await refresh();
          return;
        }
        if (nm.status === 'cancel') { info.textContent = '대결이 취소됐어요.\n건 칩은 돌려받아요.'; finished = true; await settle(nm); await refresh(); return; }
        g.aim(mineTurn);
        info.className = 'bigmsg'; info.textContent = `배팅 ${won(nm.bet)}\n` + (mineTurn ? '당신의 차례예요!' : `${other}님의 차례예요…`);
        pullBtn.disabled = !mineTurn; pullBtn.hidden = false;
      }
      await show(m);
      (function poll() {
        timer = setTimeout(async () => {
          if (!alive || finished) return;
          if (!busy) { try { const r = await C.api({ do: 'rr_get', id }); if (!busy) await show(r.match); } catch {} }
          poll();
        }, 2000);
      })();
    }
  }
  C.games.russian = { id: 'russian', name: '러시안 룰렛', icon: '🔫', desc: '딜러 3배 · 유저 대결', tag: '딜러·유저', open };
})();
