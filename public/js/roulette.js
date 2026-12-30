// 룰렛 (유럽식 0~36): 숫자 · 색 · 홀짝 · 구간 · 줄에 칩을 걸고 돌림
(() => {
  const ORDER = [0, 32, 15, 19, 4, 21, 2, 25, 17, 34, 6, 27, 13, 36, 11, 30, 8, 23, 10, 5, 24, 16, 33, 1, 20, 14, 31, 9, 22, 18, 29, 7, 28, 12, 35, 3, 26];
  const RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
  const colorOf = n => n === 0 ? 'green' : RED.has(n) ? 'red' : 'black';
  const NS = 'http://www.w3.org/2000/svg';
  const OUT = [['d1', '1~12', '×2'], ['d2', '13~24', '×2'], ['d3', '25~36', '×2'], ['low', '1~18', '×2'], ['even', '짝수', '×2'], ['red', '빨강', '×2'], ['black', '검정', '×2'], ['odd', '홀수', '×2'], ['high', '19~36', '×2']];

  function wheel() {
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '-100 -100 200 200');
    const add = (p, n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); p.append(e); return e; };
    add(svg, 'circle', { r: 99, fill: 'var(--theme-tint-10,#1a0613)', stroke: 'var(--neon)', 'stroke-width': 2 });
    const g = add(svg, 'g', { class: 'rot' }), step = 360 / 37, rad = d => (d - 90) * Math.PI / 180;
    ORDER.forEach((n, i) => {
      const a0 = rad(i * step - step / 2), a1 = rad(i * step + step / 2), R = 92, r = 62;
      const p = (rr, a) => `${(rr * Math.cos(a)).toFixed(2)},${(rr * Math.sin(a)).toFixed(2)}`;
      add(g, 'path', { d: `M${p(r, a0)} L${p(R, a0)} A${R},${R} 0 0 1 ${p(R, a1)} L${p(r, a1)} A${r},${r} 0 0 0 ${p(r, a0)}Z`, fill: { red: '#c8102e', black: '#070006', green: '#0b7a45' }[colorOf(n)], stroke: 'var(--neon)', 'stroke-width': .5 });
      const t = add(g, 'text', { x: 0, y: -77, 'text-anchor': 'middle', 'dominant-baseline': 'middle', fill: '#fff', 'font-size': 7.4, 'font-weight': 700, transform: `rotate(${i * step})` });
      t.textContent = n;
    });
    add(g, 'circle', { r: 56, fill: 'var(--bg2)', stroke: 'var(--neon)', 'stroke-width': 1.5 });
    add(g, 'circle', { r: 30, fill: 'var(--theme-tint-20,#3a0a2a)', stroke: 'var(--neon)', 'stroke-width': 1 });
    return { svg, rot: g, step };
  }

  function open() {
    const body = C.gameFrame('룰렛');
    body.classList.add('roulette-body');
    let alive = true, busy = false, rot = 0, chipV = 5;
    const bets = []; // {t, v, a}
    C.setCleanup(() => { alive = false; });

    const head = el('div', 'roulette-head');
    const wrap = el('div', 'wheelwrap'), w = wheel();
    const res = el('div', 'rlres'); wrap.append(w.svg, el('div', 'ptr'), res); head.append(wrap);
    const msg = el('div', 'bigmsg', '칩을 골라 칸을 눌러 걸어 보세요'); head.append(msg); body.append(head);

    const total = () => bets.reduce((a, b) => a + b.a, 0);
    const sel = el('div', 'chipsel');
    for (const v of [1, 5, 10, 25, 50]) { const b = el('button', v === chipV ? 'on' : '', String(v), () => { chipV = v; C.sfx('chip'); [...sel.children].forEach(x => x.classList.toggle('on', x === b)); }); sel.append(b); }
    body.append(sel);

    const table = el('div', 'rltable'), cells = new Map();
    const key = b => b.t + (b.v ?? '');
    const mk = (t, v, label, cls) => { const c = el('button', 'rl ' + cls, label, () => place(t, v)); cells.set(t + (v ?? ''), c); return c; };
    table.append(Object.assign(mk('n', 0, '0', 'zero green'), {}));
    for (let n = 1; n <= 36; n++) table.append(mk('n', n, String(n), colorOf(n)));
    body.append(table);
    const outs = el('div', 'outs');
    for (const [t, label, x] of OUT.slice(0, 3)) outs.append(mk(t, null, `${label} ${x}`, 'out'));
    body.append(outs);
    const outs2 = el('div', 'outs'); outs2.style.gridTemplateColumns = 'repeat(3,1fr)';
    for (const [t, label, x] of OUT.slice(3)) outs2.append(mk(t, null, `${label} ${x}`, 'out'));
    body.append(outs2);
    // 줄 (3줄)
    const cols = el('div', 'outs');
    for (const [t, label] of [['c1', '1줄 ×2'], ['c2', '2줄 ×2'], ['c3', '3줄 ×2']]) cols.append(mk(t, null, label, 'out'));
    body.append(cols);
    cells.get('n0').style.gridColumn = 'span 3';

    const info = el('p', 'note', ''); info.style.textAlign = 'center'; info.style.marginTop = '3cqw';
    const act = el('div', 'rowbtn');
    const undo = el('button', 'btn ghost', '되돌리기', () => { bets.pop(); C.sfx('click'); paint(); });
    const clear = el('button', 'btn ghost', '비우기', () => { bets.length = 0; C.sfx('click'); paint(); });
    act.append(undo, clear);
    const go = el('button', 'btn', '🎡  돌리기', spin);
    body.append(info, act, go);
    body.append(el('p', 'note', '숫자·색·홀짝·구간·줄 모두 적중한 칸에 건 금액의 2배를 지급해요. 0이 나오면 숫자 0에 건 칩만 이겨요.'));

    function place(t, v) {
      if (busy) return;
      if (total() + chipV > C.MAX_BET) return C.toast(`한 판에 ${C.MAX_BET}칩까지만 걸 수 있어요.`);
      if (total() + chipV > C.state.chips) return C.toast('칩이 모자라요.');
      C.sfx('chip');
      const f = bets.find(b => b.t === t && (b.v ?? null) === (v ?? null));
      if (f) f.a += chipV; else bets.push({ t, v: v ?? undefined, a: chipV });
      paint();
    }
    function paint(hit) {
      cells.forEach(c => { c.querySelector('.chip')?.remove(); c.classList.remove('hit'); });
      for (const b of bets) { const c = cells.get(key(b)); if (c) c.append(el('span', 'chip', String(b.a))); }
      if (hit != null) cells.get('n' + hit)?.classList.add('hit');
      info.textContent = bets.length ? `걸린 칩 ${total()} / ${C.MAX_BET}` : `칩을 눌러 걸어 보세요 (최대 ${C.MAX_BET})`;
      go.disabled = busy || !bets.length; undo.disabled = clear.disabled = busy || !bets.length;
    }

    async function spin() {
      if (busy || !bets.length) return;
      busy = true; paint(); const sent = bets.map(b => ({ ...b })), tot = total();
      C.setChips(C.state.chips - tot); C.sfx('spin'); res.classList.remove('on'); msg.className = 'bigmsg'; msg.textContent = '돌아가는 중…';
      let r;
      try { r = await C.api({ do: 'rl_spin', bets: sent, defer: true }); }
      catch (e) { busy = false; msg.textContent = e.message; msg.classList.add('lose'); try { C.setChips((await C.api({ do: 'me' })).chips); } catch {} paint(); return; }
      const idx = ORDER.indexOf(r.n);
      rot += 1440 + ((((-idx * w.step - rot) % 360) + 360) % 360);
      w.rot.style.transform = `rotate(${rot}deg)`;
      await sleep(4300);
      if (!alive) return;
      res.textContent = r.n; res.className = 'rlres on ' + r.color;
      paint(r.n); C.setChips(r.chips); C.sfx('stop');
      const colorKo = { red: '빨강', black: '검정', green: '초록' }[r.color];
      if (r.net >= 0 && r.payout > 0) { msg.className = 'bigmsg win'; msg.textContent = `${r.n} ${colorKo}!\n${won(r.payout)} 지급\n순손익 ${r.net >= 0 ? '+' : '−'}${won(Math.abs(r.net))}`; C.sfx('win'); if (r.net >= 100) C.confetti(); }
      else { msg.className = 'bigmsg lose'; msg.textContent = `${r.n} ${colorKo}\n아쉬워요  −${won(Math.abs(r.net??-r.total))}`; C.sfx('lose'); }
      // 같은 배팅을 그대로 두어 한 번 더 돌리기 쉽게 (칩이 모자라면 비움)
      if (total() > C.state.chips) bets.length = 0;
      busy = false; paint(r.n);
    }
    paint();
  }
  C.games.roulette = { id: 'roulette', name: '룰렛', icon: '🎡', desc: '유럽식 · 적중 2배', tag: '싱글', open };
})();
