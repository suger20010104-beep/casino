// 마스터(관리자) 화면: 가입 승인 · 회원 관리 · 칩 지급/회수 · 일괄 지급 · 서버 열기/닫기 · 활동 기록
(() => {
  let token = '';
  const call = async body => {
    const j = await C.rawApi({ token, ...body });
    if (j.status === 401) { token = ''; C.onLogout('마스터 로그인이 만료됐어요.'); throw new Error('다시 로그인해 주세요.'); }
    if (j.status >= 400 || j.error) throw new Error(j.error || '오류가 났어요.');
    return j;
  };
  const ago = t => { if (!t) return '기록 없음'; const m = Math.floor((Date.now() - t) / 60000); return m < 1 ? '방금' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`; };

  C.master = {
    async login(pw) {
      const j = await C.rawApi({ do: 'master_login', name: '마스터', pw });
      if (j.status >= 400 || j.error) throw new Error(j.error || '로그인할 수 없어요.');
      token = j.token; return true;
    },
    enter() {
      $('#login').hidden = true; $('#shell').hidden = false;
      $('#whoName').textContent = '마스터'; $('#chips').hidden = true; $('#tabs').hidden = true;
      const view = $('#view'); let tab = 'signups';
      const tabs = [['signups', '가입 요청'], ['users', '회원'], ['rankings', '주간 보상'], ['loans','대출'], ['bulk', '일괄 지급'], ['server', '서버'], ['log', '활동 기록']];
      const draw = async () => {
        view.innerHTML = ''; view.append(el('h2', 'title', '마스터'));
        const bar = el('div', 'mtabs'); tabs.forEach(([k, n]) => bar.append(el('button', tab === k ? 'on' : '', n, () => { tab = k; draw(); }))); view.append(bar);
        const box = el('div'); view.append(box);
        try { await ({ signups, users, rankings, loans, bulk, server, log })[tab](box, draw); } catch (e) { box.append(el('div', 'empty', e.message)); }
      };
      draw();
    }
  };

  async function signups(box, redraw) {
    const r = await call({ do: 'master_list' });
    if (!r.signups.length) return box.append(el('div', 'empty', '대기 중인 가입 요청이 없어요.'));
    for (const s of r.signups) {
      const row = el('div', 'muser'), h = el('div', 'h'); h.append(el('b', null, s.name), el('span', null, ago(s.at)));
      const acts = el('div', 'acts');
      acts.append(el('button', null, '승인', async () => { try { await call({ do: 'master_approve', name: s.name }); redraw(); } catch (e) { C.toast(e.message); } }),
        el('button', null, '거절', async () => { try { await call({ do: 'master_reject', name: s.name }); redraw(); } catch (e) { C.toast(e.message); } }));
      row.append(h, acts); box.append(row);
    }
  }

  async function users(box, redraw) {
    const r = await call({ do: 'master_list' });
    box.append(el('p', 'note', `회원 ${r.users.length}명 · 칩 순서`));
    for (const u of r.users) {
      const row = el('div', 'muser'), h = el('div', 'h');
      h.append(el('b', null, `${u.name}${u.pwask ? '  🔑' : ''}`), el('span', null, won(u.chips)));
      row.append(h, el('div', 'sub', `출석 ${u.streak}일차 · 마지막 접속 ${ago(u.seen)}${u.pwask ? ' · 비밀번호 확인 요청' : ''}`));
      const acts = el('div', 'acts'), n = el('input'); n.type = 'number'; n.placeholder = '칩 수'; n.inputMode = 'numeric';
      const go = (kind, label) => el('button', null, label, async () => {
        const v = Number(n.value); if (!Number.isInteger(v) || v < 1) return C.toast('칩 수를 적어 주세요.');
        try { await call({ do: 'master_grant', to: u.name, kind, n: v }); C.toast(`${u.name}: ${label} ${v}`); redraw(); } catch (e) { C.toast(e.message); }
      });
      acts.append(n, go('coin', '지급'), go('uncoin', '회수'),
        el('button', null, '비번 보기', async () => { try { const p = await call({ do: 'master_pw_show', to: u.name }); alert(`${u.name}의 비밀번호: ${p.pw ?? '(알 수 없음)'}`); await call({ do: 'master_pw_done', to: u.name }); redraw(); } catch (e) { C.toast(e.message); } }),
        el('button', null, '비번 변경', async () => { const pw = prompt(`${u.name}의 새 비밀번호 (1~30자)`); if (!pw) return; try { await call({ do: 'master_pw_set', to: u.name, pw }); C.toast('바꿨어요.'); redraw(); } catch (e) { C.toast(e.message); } }),
        el('button', null, '이름 변경', async () => { const nn = prompt(`${u.name}의 새 이름`); if (!nn) return; try { await call({ do: 'master_rename', to: u.name, name: nn }); redraw(); } catch (e) { C.toast(e.message); } }),
        el('button', null, '탈퇴', async () => { if (!confirm(`${u.name}님을 탈퇴시킬까요? 칩과 기록이 모두 사라져요.`)) return; try { await call({ do: 'master_delete', to: u.name }); redraw(); } catch (e) { C.toast(e.message); } }));
      row.append(acts); box.append(row);
    }
  }

  async function rankings(box, redraw) {
    const r = await call({ do: 'master_rankings' });
    const format = ms => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
    const hero = el('div', 'hero');
    hero.append(el('b', null, '주간 랭킹 보상'), el('p', null, '매주 일요일 오후 6시 확정 · 1등 자동 기록'),
      el('p', null, `다음 공개: ${format(r.opensAt)}`));
    box.append(hero, el('p', 'note', '1등에게 상점의 7개 아이템 중 하나가 무작위로 자동 지급돼요.'));
    box.append(el('button', 'btn small ghost', '새로고침', redraw));
    if (!r.weeks.length) { box.append(el('div', 'empty', '아직 확정된 주간 랭킹이 없어요.')); return; }
    for (const week of r.weeks) {
      const row = el('div', 'muser'), h = el('div', 'h');
      h.append(el('b', null, format(week.cutoff)), el('span', null, week.status === 'pending_item' ? '지급 대기' : (week.name ? '지급 완료' : '참가자 없음')));
      row.append(h, el('div', 'sub', week.name ? `♛ 1등: ${week.name} · ${won(week.chips)}` : '확정된 참가자가 없어요.'));
      if (week.item) row.append(el('div', 'sub', `아이템: ${week.item}`));
      box.append(row);
    }
  }

  async function loans(box,redraw){
    const r=await call({do:'master_loans'});
    box.append(el('p','note',`미상환 대출 ${r.loans.length}건 · 연체 ${r.loans.filter(x=>x.overdue).length}건`),el('button','btn small ghost','새로고침',redraw));
    for(const u of r.loans){const c=el('div','muser'),h=el('div','h');h.append(el('b',null,u.name),el('span',null,u.overdue?'연체':'상환 중'));c.append(h,el('div','sub',`상환 잔액 ${won(u.active?.dueAmount??0)} · 등급 ${u.grade} · 정상 상환 ${u.normalCount}회`),el('div','sub',`마감 ${new Date(u.active?.due??u.now).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'})}`));box.append(c);}
  }
  async function bulk(box) {
    const p = el('div', 'panel'); box.append(p);
    p.append(el('p', 'note', '가입한 모든 사람에게 같은 칩을 한 번에 지급해요.'));
    const n = el('input'); n.type = 'number'; n.placeholder = '지급할 칩'; n.inputMode = 'numeric';
    n.style.cssText = 'width:100%;margin-bottom:10px;padding:12px;font-size:18px;text-align:center;color:var(--gold2);background:var(--bg);border:1px solid var(--gold3);border-radius:8px';
    p.append(n, el('button', 'btn', '모두에게 지급', async () => {
      const v = Number(n.value); if (!Number.isInteger(v) || v < 1) return C.toast('칩 수를 적어 주세요.');
      if (!confirm(`가입한 모든 사람에게 ${v.toLocaleString()}칩을 지급할까요?`)) return;
      try { const r = await call({ do: 'master_bulk', n: v }); C.toast(`${r.people}명에게 지급했어요.`); n.value = ''; } catch (e) { C.toast(e.message); }
    }));
  }

  async function server(box, redraw) {
    const r = await call({ do: 'master_list' });
    const p = el('div', 'panel'); box.append(p);
    p.append(el('b', null, r.closed ? '서버가 닫혀 있어요' : '서버가 열려 있어요'),
      el('p', 'note', '\n닫으면 마스터를 뺀 모든 사람이 로그인할 수 없고, 이미 들어와 있는 사람도 막혀요. 가입 신청만 받을 수 있어요.'),
      el('button', r.closed ? 'btn' : 'btn red', r.closed ? '서버 열기' : '서버 닫기', async () => { try { await call({ do: 'master_server', closed: !r.closed }); redraw(); } catch (e) { C.toast(e.message); } }));
  }

  async function log(box) {
    const r = await call({ do: 'master_activity' });
    if (!r.logs.length) return box.append(el('div', 'empty', '기록이 없어요.'));
    for (const l of r.logs) {
      const d = l.detail ? ' ' + Object.entries(l.detail).map(([k, v]) => `${k}:${v}`).join(' ') : '';
      const row = el('div', 'mlog'); row.append(el('b', null, l.user || ''), ` ${l.action}${l.target ? ' → ' + l.target : ''}${d} · ${ago(l.at)}`); box.append(row);
    }
  }
})();
