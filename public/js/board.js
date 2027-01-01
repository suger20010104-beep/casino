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

  const emojis=['👑','💎','🌙','⭐','✨','🔥','🖤','💜','💖','🌹','🦋','🐈‍⬛','🐱','🐶','🦊','🐺','🐻','🐰','🐹','🐥','🦦','🐉','🦅','🦉','🐍','🦈','🍀','🍒','🍓','🍋','🎀','🎲','🎰','🃏','⚡','🕯️','🎵','☠️','👻','🔮','🧸','🍷'];
  const display=name=>C.displayName?.(name)??name;
  const rankName=u=>(u.contractOwner?u.contractOwner+' 주인님 노예 ':'')+(u.emoji?u.emoji+' '+u.name:display(u.name));
  const colorName=(node,color)=>{if(typeof color==='string'&&/^#[0-9a-f]{6}$/i.test(color))node.style.color=color;return node;};
  function emojiPanel(view,r,select){
    const b=r.rankEmoji;if(!b?.eligible)return;
    const box=el('div','panel rank-emoji');
    box.append(el('h3',null,'주간 랭킹 이모지'),el('p','note','축하해요! 이번 주 1~3위 특전으로 닉네임 앞에 이모지를 달 수 있어요.'),el('div','rank-emoji-preview',b.emoji?b.emoji+' '+C.state.name:C.state.name),el('p','note',rankDate(b.expires)+'까지 적용 · 언제든 변경 가능'));
    const grid=el('div','rank-emoji-grid');
    for(const emoji of emojis){const btn=el('button','rank-emoji-option'+(b.emoji===emoji?' on':''),emoji,()=>select(emoji,b.cutoff));btn.setAttribute('aria-label',emoji+' 선택');btn.setAttribute('aria-pressed',String(b.emoji===emoji));grid.append(btn);}
    box.append(grid,el('div','rowbtn'));
    box.children[box.children.length-1].append(el('button','btn ghost small','직접 입력',()=>{const v=prompt('원하는 이모지 한 개를 입력해 주세요.',b.emoji);if(v!==null&&v.trim())select(v.trim(),b.cutoff);}),el('button','btn ghost small','이모지 해제',()=>select('',b.cutoff)));
    view.append(box);
  }
  function winnerLabel(winner){
    if(!winner||winner.hidden)return el('b',null,winner?'이번 주 1등 · 비공개':'이번 주 랭킹 확정');
    const label=el('b',null,'이번 주 1등 · ');label.append(colorName(el('span',null,rankName(winner)),winner.color));return label;
  }
  function paintRanking(view, r,select) {
    view.innerHTML = ''; view.append(el('h2', 'title', '랭킹 · 보유 칩'));
    if (r.hidden) {
      const lock = el('div', 'hero rank-notice');
      lock.append(el('div', 'rank-medal', '🔒'), el('b', null, '랭킹 비공개 중'),
        el('p', null, '금요일 0시부터 일요일 오후 6시까지 랭킹을 숨겨요.'),
        el('p', 'rank-open-time', `${rankDate(r.opensAt)} 공개`),
        el('p', null, '공개 시점의 1등에게 아이템, 1~3위에게 주간 이모지 권한이 주어져요.'));
      view.append(lock); emojiPanel(view,r,select); return;
    }
    const mine = r.me;
    if (r.frozen) {
      const hero = el('div', 'hero rank-notice');
      hero.append(el('div', 'rank-medal', '♛'), winnerLabel(r.winner),
        el('p', null, `${rankDate(r.cutoff)} 기준 확정 순위`));
      if (r.winner && !r.winner.hidden) hero.append(el('p', 'rank-open-time', won(r.winner.chips)),
        el('p', null, r.winner.status === 'pending_item' ? '1등 보상 지급 대기' : `1등 보상 · ${r.winner.item??'랜덤 아이템'} 지급 완료`));
      view.append(hero);
      if (mine.rank === 1) view.append(el('div', 'panel rank-mine', '축하해요! 이번 주 1등이에요!\n상점 보관함에서 랜덤 보상 아이템을 확인해 주세요.'));
    } else {
      view.append(el('p', 'note', '첫 주간 랭킹 확정 전이에요. 일요일 오후 6시 기준으로 주간 순위를 확정해요.'));
    }
    emojiPanel(view,r,select);
    view.append(el('p', 'note', r.ownHidden?'내 랭킹 숨기기 적용 중':mine.rank == null ? `전체 ${r.total}명 · 확정된 내 순위가 없어요.` : `전체 ${r.total}명 중 내 순위는 ${mine.rank}위 (${won(mine.chips)})`));
    r.board.forEach((u, i) => {
      const place = u.place ?? i + 1;
      const row = el('div', 'rank' + (mine.rank === place && u.name === mine.name ? ' me' : ''));
      row.append(el('div', 'no', place < 4 ? ['♛', '♕', '♗'][place - 1] : String(place)), colorName(el('div', 'nm', rankName(u)),u.color), el('div', 'v', won(u.chips)));
      view.append(row);
    });
    if (!r.board.length) view.append(el('div', 'empty', '아직 아무도 없어요.'));
    view.append(el('p', 'note', '보유 칩이 같으면 먼저 가입한 회원이 우선이에요.'));
  }

  function chipRanking(view) {
    let alive = true, timer = null, boundaryTimer = null, pending = false, boundary = 0, saving = false;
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
        else { paintRanking(view, r,select); delay = Math.min(30000, Math.max(100, left)); }
      } catch (e) {
        if (!alive) return;
        view.innerHTML = ''; view.append(el('h2', 'title', '랭킹 · 보유 칩'), el('div', 'empty', e.message));
        delay = 5000;
      } finally {
        pending = false;
        if (alive) timer = setTimeout(refresh, delay);
      }
    };
    async function select(emoji,cutoff){
      if(saving||!alive)return;saving=true;
      try{await C.api({do:'rank_emoji_set',emoji,cutoff});C.toast(emoji?'닉네임 이모지를 설정했어요.':'이모지를 해제했어요.');}
      catch(e){C.toast(e.message);}
      finally{saving=false;if(alive){if(pending){setTimeout(refresh,300);}else refresh();}}
    }
    const visibility = () => { if (!document.hidden && alive) { loading(); refresh(); } };
    document.addEventListener('visibilitychange', visibility);
    C.setCleanup(() => { alive = false; clearTimeout(timer); clearTimeout(boundaryTimer); document.removeEventListener('visibilitychange', visibility); });
    loading(); refresh();
  };
  function gameKingRanking(view){
    let alive=true,pending=false,timer=null,boundaryTimer=null;
    const loading=()=>{view.innerHTML='';view.append(el('h2','title','이번 주 게임 왕'),el('div','empty','공개 여부 확인 중…'));};
    function paint(r){
      view.innerHTML='';view.append(el('h2','title','이번 주 게임 왕'));
      if(r.hidden){const lock=el('div','hero rank-notice');lock.append(el('div','rank-medal','🔒'),el('b',null,'게임 왕 랭킹 비공개 중'),el('p',null,'매주 일요일 오후 6시부터 자정까지만 공개돼요.'),el('p','rank-open-time',rankDate(r.opensAt)+' 공개'));view.append(lock);return;}
      const hero=el('div','hero rank-notice');
      hero.append(el('div','rank-medal','♛'),el('b',null,'주간 최다 플레이 랭킹'),el('p',null,`${rankDate(r.from)} ~ ${rankDate(r.cutoff)}`),el('p',null,'일요일 자정까지 공개 · 완료된 게임 횟수 기준'));view.append(hero);
      if(r.ownHidden)view.append(el('p','note','내 랭킹 숨기기 적용 중'));
      for(const u of r.board){
        const card=el('div','king-card'),row=el('div','rank'+(u.name===C.state.name?' me':''));
        row.append(el('div','no',u.place<4?['♛','♕','♗'][u.place-1]:String(u.place)),colorName(el('div','nm',rankName(u)),u.color),el('div','v',`총 ${u.plays}회`));
        const games=el('div','king-games');for(const g of u.games)games.append(el('div',null,`${g.label} ${g.plays}회`));
        card.append(row,games);view.append(card);
      }
      if(!r.board.length)view.append(el('div','empty','이번 주에 공개할 완료 게임 기록이 없어요.'));
      view.append(el('p','note','완료한 게임만 집계해요. 동률이면 먼저 가입한 회원이 우선이에요.'));
    }
    async function refresh(){
      if(!alive||pending)return;pending=true;clearTimeout(timer);let delay=30000;const started=performance.now();
      try{const r=await C.api({do:'game_king'});if(!alive)return;
        const left=Math.max(0,r.nextChangeAt-r.now-(performance.now()-started));clearTimeout(boundaryTimer);
        if(!r.hidden)boundaryTimer=setTimeout(()=>{if(alive){loading();refresh();}},left);
        if(!r.hidden&&left<=0){loading();delay=250;}else{paint(r);delay=Math.min(30000,Math.max(100,left));}
      }catch(e){if(alive){view.innerHTML='';view.append(el('h2','title','이번 주 게임 왕'),el('div','empty',e.message));}delay=5000;}
      finally{pending=false;if(alive)timer=setTimeout(refresh,delay);}
    }
    const visibility=()=>{if(!document.hidden&&alive){loading();refresh();}};
    document.addEventListener('visibilitychange',visibility);
    C.setCleanup(()=>{alive=false;clearTimeout(timer);clearTimeout(boundaryTimer);document.removeEventListener('visibilitychange',visibility);});
    loading();refresh();
  }
  C.tabs.board=view=>{
    view.innerHTML='';const nav=el('div','rowbtn rank-switch'),content=el('div');view.append(nav,content);
    let selected=null;
    function pick(mode){
      if(selected===mode)return;
      if(selected!==null&&C.cleanup){C.cleanup();C.cleanup=null;}
      selected=mode;nav.innerHTML='';
      for(const [key,label] of [['chips','보유 칩 랭킹'],['king','이번 주 게임 왕']]){
        const b=el('button','btn small'+(mode===key?'':' ghost'),label,()=>pick(key));b.setAttribute('aria-pressed',String(mode===key));nav.append(b);
      }
      if(mode==='chips')chipRanking(content);else gameKingRanking(content);
    }
    pick('chips');
  };
})();
