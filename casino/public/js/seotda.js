// 섯다: 화투 두 장으로 겨루는 게임. 딜러전(혼자)과 유저 대결(방)이 있어요
(() => {
  const GUIDE = '족보 (센 순서)\n38광땡 › 18광땡 › 13광땡 › 장땡 › 9땡~1땡 › 알리(1·2) › 독사(1·4) › 구삥(1·9) › 장삥(1·10) › 장사(4·10) › 세륙(4·6) › 9끗~1끗 › 망통(0끗)\n광은 1·3·8월의 한 장이에요. 땡잡이(3·7)는 1~9땡을, 암행어사(4·7)는 18·13광땡을 잡아요.';
  const guide = () => { const p = el('div', 'panel'); p.append(el('p', 'note', GUIDE)); return p; };

  function open() {
    const body = C.gameFrame('섯다');
    let stop = null;
    C.setCleanup(() => { if (stop) stop(); });
    menu();
    function menu() {
      if (stop) { stop(); stop = null; }
      body.innerHTML = '';
      const p = el('div', 'panel'); p.append(el('p', 'note', '화투 두 장 중 한 장은 모두에게 보여요.\n패를 보고 승부할지 다이할지 골라요.')); body.append(p, guide());
      body.append(el('button', 'btn red', '딜러와 하기 · 이기면 2배', dealer), el('button', 'btn', '유저와 하기 (2~4인)', lobby));
    }
    function lobby(notice) {
      body.innerHTML = '';
      const inner = el('div'); body.append(inner);
      stop = C.roomLobby(inner, 'sd', room => { stop = null; C.pvpRoom && roomPlay(room); }, typeof notice === 'string' ? notice : '');
      body.append(el('button', 'btn ghost', '뒤로', menu));
    }
    function roomPlay(room) {
      C.pvpRoom(room, {
        title: '섯다 · 유저 대결', back: () => { C.setCleanup(null); open(); },
        render(box, r, act) {
          const felt = el('div', 'felt'); box.append(felt);
          const waiting = r.status === 'play' && r.decided[r.me];
          felt.append(el('div', 'bigmsg', r.status === 'done' ? (r.log || '결과') : waiting ? '다른 사람을 기다려요…' : '승부할까요, 다이할까요?'));
          for (const p of r.players) {
            const mine = p === r.me, out = r.out.includes(p);
            const row = el('div', 'prow' + (mine ? ' me' : ''));
            const dec = r.dec && r.dec[p];
            const state = r.status === 'done' ? (dec === 'go' ? '승부' : '다이') : out ? '포기' : r.decided[p] ? '선택 완료' : '고민 중';
            const lab = el('div', 'lab'); lab.append(el('span', null, `${p}${mine ? ' (나)' : ''}${r.status === 'done' && r.winners.includes(p) ? ' 👑' : ''}`), el('b', null, `${r.names[p] ? r.names[p] + ' · ' : ''}${state}`));
            const cards = el('div', 'cards'); (r.shown[p] || []).forEach(c => cards.append(C.hwatu(c)));
            row.append(lab, cards); felt.append(row);
          }
          box.append(el('div', 'note', `판돈 ${won(r.pot)} · 내 배팅 ${won(r.bet)} · 모두 고르면 한꺼번에 공개돼요`));
          if (r.status === 'play') {
            const tm = el('div', 'note'); tm.append('남은 시간 ', el('b', 'tm', '')); box.append(tm);
            if (!r.decided[r.me] && !r.out.includes(r.me)) {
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
      const felt = el('div', 'felt'), dl = el('div', 'prow'), pl = el('div', 'prow me'), msg = el('div', 'bigmsg', ''), ctl = el('div');
      body.append(felt, ctl, guide()); felt.append(dl, msg, pl);
      const show = (row, name, cards, label, hw) => { row.innerHTML = ''; const lab = el('div', 'lab'); lab.append(el('span', null, name), el('b', null, label || '')); const c = el('div', 'cards'); cards.forEach(x => c.append(C.hwatu(x))); row.append(lab, c); };
      function bet() {
        dl.innerHTML = ''; pl.innerHTML = ''; ctl.innerHTML = ''; msg.className = 'bigmsg'; msg.textContent = '배팅하고 패를 받아 보세요';
        const panel = el('div', 'panel'); ctl.append(panel);
        C.betInput(panel, { goText: '패 받기', onGo: async n => { if (busy) return; busy = true; try { C.sfx('card'); play(await C.api({ do: 'sd_start', bet: n })); } catch (e) { C.toast(e.message); } busy = false; } });
        panel.append(el('p', 'note', '이기면 배팅의 2배를 받아요. 동점은 딜러가 이겨요.\n다이하면 배팅의 절반만 돌려받아요.'));
        ctl.append(el('button', 'btn ghost', '뒤로', menu));
      }
      function play(v) {
        show(dl, '딜러', v.dealer, v.dname); show(pl, `나 · 배팅 ${won(v.bet)}`, v.player, v.pname);
        ctl.innerHTML = '';
        if (v.final) return done(v);
        msg.className = 'bigmsg'; msg.textContent = `${v.pname} — 승부할까요?`;
        const row = el('div', 'rowbtn'), act = async name => { if (busy) return; busy = true; try { C.sfx('chip'); play(await C.api({ do: name })); } catch (e) { C.toast(e.message); } busy = false; };
        row.append(el('button', 'btn', '승부', () => act('sd_go')), el('button', 'btn ghost', `다이 (−${won(v.bet - Math.floor(v.bet / 2))})`, () => act('sd_die')));
        ctl.append(row);
      }
      function done(v) {
        const win = v.result === 'win';
        msg.className = 'bigmsg ' + (win ? 'win' : 'lose');
        msg.textContent = (win ? '이겼어요!' : v.result === 'die' ? '다이했어요' : '딜러가 이겼어요') + `\n${v.net >= 0 ? '+' : '−'}${won(Math.abs(v.net))}`;
        C.sfx(win ? 'win' : 'lose'); if (win) C.confetti(24);
        ctl.append(el('button', 'btn', '한 판 더', bet), el('button', 'btn ghost', '뒤로', menu));
      }
      bet();
      C.api({ do: 'sd_state' }).then(r => { if (r.active) play(r.active); }).catch(() => {});
    }
  }
  C.games.seotda = { id: 'seotda', name: '섯다', icon: '🎴', desc: '화투 두 장 · 딜러·유저', tag: '딜러·유저', open };
})();
