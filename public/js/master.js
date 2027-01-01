// 마스터(관리자) 화면: 가입 승인 · 회원 관리 · 칩 지급/회수 · 일괄 지급 · 서버 열기/닫기 · 활동 기록
(() => {
  let token = '';
  const logTimers=new Set();
  const stopLogs=()=>{for(const stop of [...logTimers])stop();};
  const call = async body => {
    const j = await C.rawApi({ token, ...body });
    if (j.status === 401) { token = ''; C.logout('마스터 로그인이 만료됐어요.'); throw new Error('다시 로그인해 주세요.'); }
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
      const tabs = [['signups', '가입 요청'], ['users', '회원'], ['liveRank','랭킹'], ['rankings', '주간 보상'], ['loans','대출'], ['bulk', '일괄 지급'], ['server', '서버'], ['log', '활동 기록']];
      C.setCleanup(()=>{stopLogs();token='';});
      const draw = async () => {
        stopLogs();view.innerHTML = ''; view.append(el('h2', 'title', '마스터'));
        const bar = el('div', 'mtabs'); tabs.forEach(([k, n]) => bar.append(el('button', tab === k ? 'on' : '', n, () => { tab = k; draw(); }))); view.append(bar);
        const box = el('div'); view.append(box);
        try { await ({ signups, users, liveRank, rankings, loans, bulk, server, log })[tab](box, draw); } catch (e) { box.append(el('div', 'empty', e.message)); }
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
      const panel=el('div','m-game-log');panel.hidden=true;
      const logs=el('button',null,'로그 보기',()=>{
        panel.hidden=!panel.hidden;logs.textContent=panel.hidden?'로그 보기':'로그 닫기';
        if(!panel.hidden)memberGameLog(panel,u.name);else panel.stopLog?.();
      });
      acts.append(logs);
      const gift=el('div','m-gift-panel'),giftRow=el('div','m-gift-fields'),select=el('select'),qty=el('input');
      select.setAttribute('aria-label',u.name+' 아이템 선택');qty.type='number';qty.min='1';qty.max='100';qty.step='1';qty.value='1';qty.inputMode='numeric';qty.setAttribute('aria-label',u.name+' 아이템 수량');
      for(const [kind,entry] of Object.entries(r.catalog||{})){const opt=el('option',null,entry.name);opt.value=kind;select.append(opt);}
      let pending=null,busy=false;
      const send=async random=>{
        if(busy)return;
        const kind=random?'random':select.value,n=random?1:Number(qty.value);
        if(!random&&(!kind||!Number.isInteger(n)||n<1||n>100))return C.toast('아이템과 수량 1~100개를 확인해 주세요.');
        const label=random?'랜덤 아이템 1개':r.catalog[kind].name+' '+n+'개';
        if(!confirm(u.name+'님에게 '+label+'를 증정할까요?'))return;
        if(!pending||pending.kind!==kind||pending.n!==n)pending={kind,n,id:newId()};
        busy=true;give.disabled=randomGive.disabled=select.disabled=qty.disabled=true;msg.textContent='지급 중…';
        try{
          const result=await call({do:'master_item_gift',to:u.name,...pending});pending=null;
          msg.textContent=result.label+' '+result.amount+'개 지급 완료';C.toast(u.name+'님 · '+msg.textContent);
        }catch(e){msg.textContent=e.message;C.toast(e.message);}
        finally{busy=false;give.disabled=randomGive.disabled=select.disabled=qty.disabled=false;}
      };
      const give=el('button','btn small','아이템 지급',()=>send(false)),randomGive=el('button','btn small ghost','랜덤 아이템 증정',()=>send(true)),msg=el('div','sub m-gift-status');
      msg.setAttribute('role','status');
      giftRow.append(select,qty);const giftActions=el('div','rowbtn m-gift-actions');giftActions.append(give,randomGive);
      gift.append(el('b',null,'아이템 증정'),giftRow,giftActions,msg);row.append(acts,gift,panel);box.append(row);
    }
  }

  const signed=n=>(n>0?'+':'')+won(n);
  const gameNames={slot:'슬롯머신',bj:'블랙잭',sd:'섯다',rl:'룰렛',rr:'러시안 룰렛',yz:'야추',tile:'루미큐브',odd:'홀짝',horse:'경마',curse:'저주탄 룰렛'};
  const modeNames={dealer:'딜러전',solo:'혼자 하기',pvp:'유저 대결',duel:'야차'};
  const resultNames={win:'승리',lose:'패배',tie:'무승부',push:'무승부',blackjack:'블랙잭',bust:'버스트',die:'기권',forfeit:'중단',cancel:'취소'};
  const logDate=ms=>new Date(ms).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'});
  // Refresh only the log content; stable filters and the enclosing member list stay unchanged.
  function liveLog(holder,load,render,{auto=true,onReset=null}={}){
    let alive=true,timer=0,busy=false,signature=null,dayStart=null,resetLocal=null;
    const controls=el('div','m-log-controls m-live-controls'),status=el('span','note','불러오는 중…'),list=el('div','m-live-content');
    const refresh=el('button','btn small ghost','로그 새로고침',()=>update());
    controls.append(refresh,status);holder.append(controls,list);
    const stop=()=>{alive=false;clearTimeout(timer);logTimers.delete(stop);};
    logTimers.add(stop);
    async function update(){
      if(!alive||busy)return;
      if(!holder.isConnected||holder.hidden){stop();return;}
      clearTimeout(timer);
      if(resetLocal!==null&&Date.now()>=resetLocal){
        list.replaceChildren(el('div','empty','새로운 하루의 로그를 불러오는 중…'));signature=null;resetLocal=null;
        if(onReset){stop();onReset();return;}
      }
      busy=true;refresh.disabled=true;status.textContent='갱신 중…';
      try{
        const data=await load();
        if(!alive||!holder.isConnected||holder.hidden){stop();return;}
        if(Number.isFinite(data.dayStart)&&Number.isFinite(data.nextResetAt)&&Number.isFinite(data.now)){
          if(dayStart!==null&&dayStart!==data.dayStart&&onReset){stop();onReset();return;}
          dayStart=data.dayStart;resetLocal=Date.now()+Math.max(0,data.nextResetAt-data.now);
        }
        const next=JSON.stringify({...data,now:undefined});
        if(next!==signature){render(list,data);signature=next;}
        const time=new Date().toLocaleTimeString('ko-KR',{hour12:false,timeZone:'Asia/Seoul'});
        status.textContent=(auto?'자동 갱신 5초 · ':'')+'최근 '+time;
      }catch(e){if(alive){status.textContent='갱신 실패 · '+e.message;if(signature===null)list.replaceChildren(el('div','empty',e.message));}}
      finally{busy=false;refresh.disabled=false;if(alive){const until=resetLocal===null?Infinity:Math.max(0,resetLocal-Date.now());const delay=auto?Math.min(5000,until):until;if(Number.isFinite(delay))timer=setTimeout(update,Math.max(10,delay));}}
    }
    update();return stop;
  }
  function memberGameLog(panel,name,page=0,game='',scope='solo'){
    panel.stopLog?.();panel.innerHTML='';
    panel.append(el('h3',null,'오늘의 게임별 수익 로그'),el('p','note','한국 시간 매일 00:00 초기화'));
    const modes=el('div','mtabs');for(const [k,label] of [['solo','혼자 / 딜러전'],['pvp','유저 대결'],['all','전체']])modes.append(el('button',scope===k?'on':'',label,()=>memberGameLog(panel,name,0,game,k)));panel.append(modes);
    const filters=el('div','m-log-controls'),filter=el('select');
    for(const [value,label] of [['','전체 게임'],...Object.entries(gameNames)]){const o=el('option',null,label);o.value=value;filter.append(o);}
    filter.value=game;filter.setAttribute('aria-label','게임 필터');filter.addEventListener('change',()=>memberGameLog(panel,name,0,filter.value,scope));filters.append(filter);panel.append(filters);
    panel.stopLog=liveLog(panel,()=>call({do:'master_game_log',to:name,page,game,scope}),(list,r)=>{
      list.innerHTML='';
      const total=r.summary.reduce((a,g)=>({plays:a.plays+g.plays,won:a.won+g.won,lost:a.lost+g.lost,net:a.net+g.net}),{plays:0,won:0,lost:0,net:0});
      list.append(el('b',null,`오늘 완료 ${total.plays}회 · 순손익 ${signed(total.net)}`),
        el('div','sub',`획득 +${won(total.won)} · 손실 -${won(total.lost)}`));
      for(const g of r.summary){
        const item=el('div','m-log-summary');
        item.append(el('b',null,`${g.label} · ${g.plays}회`),el('div','sub',`획득 +${won(g.won)} · 손실 -${won(g.lost)} · 순손익 ${signed(g.net)}${g.pending?' · 정산 대기 '+g.pending+'건':''}`));list.append(item);
      }
      for(const g of r.logs){
        const item=el('div','m-log-entry');
        item.append(el('b',null,`${g.label} · ${modeNames[g.mode]??g.mode} · ${resultNames[g.result]??g.result}`),
          el('div','sub',`${logDate(g.at)}${g.counted?'':' · 집계 제외'}`));
        if(g.opponents?.length)item.append(el('div','sub','상대: '+g.opponents.join(', ')));
        item.append(el('div','sub',`배팅 ${won(g.bet)} · ${g.payout==null?'정산 대기': '지급 '+won(g.payout)+' · 순손익 '+signed(g.net)}`));list.append(item);
      }
      if(!r.logs.length)list.append(el('div','empty','오늘의 게임 기록이 없어요.'));
      const nav=el('div','m-log-controls'),prev=el('button','btn small ghost','이전',()=>memberGameLog(panel,name,page-1,game,scope)),next=el('button','btn small ghost','다음',()=>memberGameLog(panel,name,page+1,game,scope));prev.disabled=page===0;next.disabled=!r.more;nav.append(prev,el('span','note',`${page+1}쪽`),next);list.append(nav);
    },{auto:page===0,onReset:page>0?()=>memberGameLog(panel,name,0,game,scope):null});
  }

  async function liveRank(box,redraw){
    // 이전 서버도 master_list를 지원한다. 랭킹 전용 응답이 없으면 실제 회원 칩으로 순위를 계산한다.
    const data=await call({do:'master_list',view:'rank'});
    const legacy=!Array.isArray(data.board);
    if(legacy&&!Array.isArray(data.users))throw new Error('회원 랭킹 데이터를 불러오지 못했어요.');
    const nameOrder=(a,b)=>{const x=new TextEncoder().encode(a),y=new TextEncoder().encode(b);for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];return x.length-y.length;};
    const board=legacy?[...data.users].sort((a,b)=>b.chips-a.chips||(a.joined??0)-(b.joined??0)||nameOrder(a.name,b.name)).map((u,i)=>({...u,place:i+1})):data.board;
    const r={...data,board};
    box.append(el('h3',null,'실시간 칩 랭킹'),el('p','note',`마스터 전용 · ${legacy?'숨김 회원 포함':(r.publicHidden?'일반 회원 비공개 중':'일반 회원 공개 중')+' · 숨김 회원 포함'} · ${r.board.length}명`),el('button','btn small ghost','새로고침',redraw));
    if(legacy)box.append(el('p','note','이전 서버와 호환 모드로 조회 중이에요. 숨김 표시와 게임 왕을 확인하려면 최신 worker.js와 functions 폴더도 배포해 주세요.'+(board.length>=500?' (최대 500명 표시)':'')));
    for(const u of r.board){const row=el('div','muser'),h=el('div','h');h.append(el('b',null,`${u.place}위 · ${u.name}${u.hidden?' (숨김)':''}`),el('span',null,won(u.chips)));row.append(h);box.append(row);}
    if(!r.board.length)box.append(el('div','empty','등록된 회원이 없어요.'));
    if(legacy||!Array.isArray(r.games))return;
    box.append(el('h3',null,'이번 주 게임 왕 · 실시간 TOP 5'),el('p','note',`${logDate(r.from)}부터 현재까지 · 마스터 전용`));
    for(const u of r.games){const row=el('div','muser'),h=el('div','h');h.append(el('b',null,`${u.place}위 · ${u.name}`),el('span',null,`${u.plays}회`));row.append(h,el('div','sub',u.games.map(g=>`${g.label} ${g.plays}회`).join(' · ')));box.append(row);}
    if(!r.games.length)box.append(el('div','empty','이번 주 완료된 게임이 없어요.'));
  }

  async function rankings(box, redraw) {
    const r = await call({ do: 'master_rankings' });
    const format = ms => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ms));
    const hero = el('div', 'hero');
    hero.append(el('b', null, '주간 랭킹 보상'), el('p', null, '매주 일요일 오후 6시 확정 · 1등 자동 기록'),
      el('p', null, `다음 공개: ${format(r.opensAt)}`));
    box.append(hero, el('p', 'note', '1등에게 보상 대상 8개 아이템 중 하나가 무작위로 자동 지급돼요.'));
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

  function log(box) {
    box.append(el('h3',null,'오늘의 로그'),el('p','note','한국 시간 매일 00:00 초기화'));
    const tabs=el('div','mtabs'),holder=el('div');box.append(tabs,holder);let stop;
    const show=scope=>{stop?.();tabs.innerHTML='';holder.innerHTML='';
    for(const [k,label] of [['activity','일반 활동'],['pvp','유저 대결']])tabs.append(el('button',scope===k?'on':'',label,()=>show(k)));
    holder.append(el('p','note',scope==='pvp'?'유저 대결 · 야차 · 최신순':'가입·아이템 지급 등 활동 · 최신순'));
    stop=liveLog(holder,()=>call({do:'master_activity',scope}),(list,r)=>{
      list.innerHTML='';
      if (!r.logs.length) return list.append(el('div', 'empty', '오늘의 기록이 없어요.'));
      for (const l of r.logs) {
        const row = el('div', 'mlog');
        if(l.type==='game'){
          row.classList.add('m-pvp-log');
          row.append(el('b',null,l.label+' · '+(modeNames[l.mode]??l.mode)),el('div','sub',logDate(l.at)));
          for(const p of l.participants){
            const result=el('div','m-pvp-player');
            result.append(el('b',null,p.name+' · '+(resultNames[p.result]??p.result)),el('div','sub','배팅 '+won(p.bet)+' · '+(p.payout==null?'정산 대기':'지급 '+won(p.payout)+' · 순손익 '+signed(p.net))));
            row.append(result);
          }
        }else{
          const d = l.detail ? ' ' + Object.entries(l.detail).map(([k, v]) => `${k}:${v}`).join(' ') : '';
          row.append(el('b', null, l.user || ''), ` ${l.action}${l.target ? ' → ' + l.target : ''}${d} · ${logDate(l.at)}`);
        }
        list.append(row);
      }
    });};show('activity');
  }
})();
