// 경마: 프로필과 확률은 별개. 서버가 확정한 9마리 순위를 경주로 연출.
(() => {
  const HORSES=[
    {name:'미호노 브루봉',coat:'#a15a39',mane:'#3c242a',tack:'#df6d68',look:'밤색 말 · 붉은 마구'},
    {name:'라이스 샤워',coat:'#332a35',mane:'#170f1d',tack:'#8b90d8',look:'검은 갈색 말 · 푸른 마구'},
    {name:'골드쉽',coat:'#e1d8cc',mane:'#b2a6a5',tack:'#dbab43',look:'밝은 회색 말 · 금빛 마구'},
    {name:'메지로 맥퀸',coat:'#b5b9ca',mane:'#62667b',tack:'#76acda',look:'은회색 말 · 하늘색 마구'},
    {name:'오구리 캡',coat:'#a5a1a1',mane:'#55515c',tack:'#8fcdb8',look:'회색 말 · 민트색 마구'},
    {name:'스페셜 위크',coat:'#79452f',mane:'#292029',tack:'#b999ea',look:'갈색 말 · 보라색 마구'},
    {name:'사일런스 스즈카',coat:'#c07745',mane:'#5a332c',tack:'#61be8a',look:'적갈색 말 · 초록색 마구'},
    {name:'다이와 스칼렛',coat:'#b75136',mane:'#6d3028',tack:'#e9a5a0',look:'적갈색 말 · 분홍색 마구'},
    {name:'심볼리 루돌프',coat:'#654036',mane:'#251d23',tack:'#d5b16a',look:'짙은 갈색 말 · 황금색 마구'}
  ];
  const name=n=>HORSES[n-1].name;
  function sprite(n){
    const h=HORSES[n-1],s=el('span','race-horse');s.style.setProperty('--coat',h.coat);s.style.setProperty('--mane',h.mane);s.style.setProperty('--tack',h.tack);s.setAttribute('aria-hidden','true');
    for(const c of ['tail','hind far','front far','body','neck','mane','head','ear','muzzle','eye','saddle','hind near','front near'])s.append(el('i','rh-'+c));
    return s;
  }
  // 경주 연출은 서버의 확정 순위를 바꾸지 않는다. 진행 중 이벤트는 말마다 무작위.
  const EVENT_TYPES=[
    {icon:'🚧',text:'장애물에 걸렸다!',short:'장애물에 걸림',kind:'stuck',speed:0,span:1750},
    {icon:'🥕',text:'당근을 보고 도망갔다!',short:'당근 보고 도망',kind:'retreat',speed:-.8,span:1600},
    {icon:'💤',text:'잠깐 쉰다…',short:'잠깐 휴식',kind:'rest',speed:0,span:1950},
    {icon:'🌿',text:'풀을 뜯어먹는다!',short:'풀 뜯는 중',kind:'graze',speed:0,span:1800},
    {icon:'🏠',text:'집에 가고 싶어 빨리 달린다!',short:'집으로 질주',kind:'sprint',speed:3.4,span:1700},
    {icon:'⚡',text:'갑자기 전력 질주한다!',short:'전력 질주',kind:'sprint',speed:3.0,span:1450},
    {icon:'👀',text:'관중을 구경하느라 뒤처졌다!',short:'관중 구경',kind:'slow',speed:.12,span:1550},
    {icon:'↩️',text:'길을 잘못 들어 되돌아간다!',short:'길을 잘못 듦',kind:'retreat',speed:-.7,span:1600},
    {icon:'💨',text:'친구를 보고 신나게 달린다!',short:'신나는 질주',kind:'sprint',speed:2.75,span:1600},
    {icon:'🍎',text:'사과를 발견하고 멈춰 섰다!',short:'사과 발견',kind:'rest',speed:0,span:1650},
    {icon:'😤',text:'앞말을 따라잡으려고 폭주한다!',short:'폭주 중',kind:'sprint',speed:3.15,span:1500},
    {icon:'🦋',text:'나비를 쫓다가 옆길로 샜다!',short:'나비 따라감',kind:'slow',speed:.05,span:1750}
  ];
  const shuffle=items=>{const a=[...items];for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;};
  const RACE_MS=11600;
  function racePlan(order){
    const types=shuffle([...EVENT_TYPES.slice(0,5),...shuffle(EVENT_TYPES.slice(5)).slice(0,4)]);
    const assigned=shuffle(order);
    const events=types.map((e,i)=>({...e,horse:assigned[i],start:850+i*810+Math.floor(Math.random()*220)}));
    const finishTimes=HORSES.map((_,i)=>RACE_MS*(.84+.16*order.indexOf(i+1)/8));
    const paths=finishTimes.map((finish,i)=>{
      const event=events.find(e=>e.horse===i+1),segments=Array.from({length:6},()=>.55+Math.random()*1.1);
      const count=Math.ceil(finish/20),dt=finish/count,points=[0];
      let distance=0;
      for(let k=0;k<count;k++){
        const t=(k+.5)*dt,pos=t/finish*(segments.length-1),a=Math.min(segments.length-2,Math.floor(pos)),f=pos-a;
        const base=segments[a]*(1-f)+segments[a+1]*f;
        const speed=t>=event.start&&t<event.start+event.span?base*event.speed:base;
        distance=Math.max(0,distance+dt*speed);points.push(distance);
      }
      // Normalize only the visual path; the finish line is crossed exactly at the assigned finish time.
      const end=points[count]||1;
      return {finish,event,position(elapsed){if(elapsed>=finish)return 1;const u=Math.max(0,elapsed)/finish*count,k=Math.min(count-1,Math.floor(u)),f=u-k;return Math.max(0,Math.min(.985,(points[k]*(1-f)+points[k+1]*f)/end));}};
    });
    return {events,paths};
  }
  function open(){
    const body=C.gameFrame('경마');
    let alive=true,busy=false,chosen=new Map(),pending=null,frame=0,knownChips=null;
    C.setCleanup(()=>{alive=false;cancelAnimationFrame(frame);if(knownChips!=null)C.setChips(knownChips);});
    const pre=el('div','race-pre'),heading=el('h2','title','출전마 프로필'),grid=el('div','race-profiles');
    pre.append(heading,el('p','note race-rule','최대 두 마리 선택 · 9마리 모두 우승 확률 1/9'),grid);
    const selection=el('div','race-selection','배팅할 말을 선택해 주세요. (0/2)');
    const cards=HORSES.map((h,i)=>{
      const n=i+1,card=el('button','race-profile',null,()=>select(n));
      card.setAttribute('aria-pressed','false');card.append(el('span','race-number',String(n)),sprite(n),el('b',null,h.name),el('span','race-coat',h.look.split(' · ')[0]));grid.append(card);return card;
    });
    const betPanel=el('div','panel race-bet');betPanel.append(selection);
    const betRows=el('div','race-bet-rows'),totalLabel=el('div','race-bet-total'),betGo=el('button','btn','경주 시작',()=>start());
    betPanel.append(betRows,totalLabel,betGo,el('p','note','1위 ×3 · 2위 ×2 · 3위 원금 반환 · 4~9위 지급 없음'));
    pre.append(betPanel);body.append(pre);
    const racePanel=el('div','panel race-panel');racePanel.hidden=true;
    const status=el('div','race-status','출발 대기');status.setAttribute('role','status');
    const pickText=el('p','race-picked'),news=el('div','race-news'),track=el('div','race-track');
    news.setAttribute('role','log');news.setAttribute('aria-live','polite');news.setAttribute('aria-label','경주 돌발 상황');news.hidden=true;
    track.setAttribute('aria-label','9마리 경주 트랙');
    const lanes=HORSES.map((h,i)=>{
      const n=i+1,lane=el('div','race-lane'),caption=el('span','race-lane-number',String(n)),course=el('div','race-course'),runner=el('span','race-runner'),finish=el('span','race-finish');
      const badge=el('span','race-event-badge');badge.hidden=true;badge.setAttribute('aria-hidden','true');
      runner.append(sprite(n));course.append(finish,runner,badge);lane.append(caption,course);lane.setAttribute('aria-label',`${n}번 ${h.name}`);track.append(lane);return{lane,runner,badge,active:null};
    });
    const resultBox=el('div','race-result');resultBox.hidden=true;
    const retry=el('button','btn ghost small','다시 확인',()=>pending?run():load());retry.hidden=true;
    const again=el('button','btn','다시 배팅',()=>showPre());again.hidden=true;
    racePanel.append(status,pickText,news,track,resultBox,retry,again);body.append(racePanel);

    function updateTotal(){
      const total=[...chosen.values()].reduce((n,v)=>n+(Number.isFinite(v)?v:0),0);
      const valid=chosen.size>0&&[...chosen.values()].every(v=>Number.isInteger(v)&&v>=1&&v<=C.MAX_BET)&&total<=C.MAX_BET&&total<=C.state.chips;
      totalLabel.textContent=`총 배팅 ${won(total)} / ${won(C.MAX_BET)}${total>C.MAX_BET?' · 한도 초과':total>C.state.chips?' · 칩 부족':''}`;
      betGo.disabled=busy||!valid;
    }
    function paintBets(){
      cards.forEach((c,i)=>{c.classList.toggle('selected',chosen.has(i+1));c.setAttribute('aria-pressed',String(chosen.has(i+1)));});
      selection.textContent=chosen.size?`선택한 말 ${chosen.size}/2 · 개별 배팅`:'배팅할 말을 선택해 주세요. (0/2)';
      betRows.innerHTML='';
      for(const [n,amount] of chosen){
        const line=el('div','race-bet-line'),label=el('div','race-bet-name'),ctrl=el('div','race-bet-amount'),input=el('input');
        label.append(el('b',null,`${n}번 ${name(n)}`),el('span','note',HORSES[n-1].look));
        input.type='number';input.inputMode='numeric';input.min=1;input.max=C.MAX_BET;input.step=1;input.value=String(amount);input.setAttribute('aria-label',name(n)+' 배팅 금액');
        const set=v=>{const a=Math.max(1,Math.min(C.MAX_BET,Math.floor(v)||1));chosen.set(n,a);input.value=String(a);updateTotal();};
        input.addEventListener('input',()=>{chosen.set(n,Number(input.value));updateTotal();});
        ctrl.append(el('button',null,'−',()=>set(Number(input.value)-10)),input,el('button',null,'+',()=>set(Number(input.value)+10)));
        line.append(label,ctrl);betRows.append(line);
      }
      updateTotal();
    }
    function select(n){
      if(busy)return;if(chosen.has(n))chosen.delete(n);
      else {if(chosen.size>=2)return C.toast('최대 두 마리까지 선택할 수 있어요.');chosen.set(n,10);}
      paintBets();C.sfx('click');
    }
    function move(i,p){lanes[i].runner.style.left=`calc(${Math.max(0,Math.min(1,p))*100}% - ${Math.max(0,Math.min(1,p))*36}px)`;}
    function clearLaneEvent(x){
      x.active=null;x.badge.hidden=true;x.badge.textContent='';x.runner.classList.remove('stuck','rest','graze','slow','retreat','sprint');x.lane.classList.remove('event-slow','event-fast');
    }
    function showLaneEvent(x,event){
      clearLaneEvent(x);
      if(!event)return;
      x.active=event;x.badge.textContent=event.icon+' '+event.short;x.badge.hidden=false;
      x.badge.className='race-event-badge '+(event.speed>1?'fast':'slow');
      x.runner.classList.add(event.kind);x.lane.classList.add(event.speed>1?'event-fast':'event-slow');
    }
    function resetTrack(){
      racePanel.classList.remove('racing');news.hidden=true;news.innerHTML='';
      for(let i=0;i<9;i++){move(i,0);clearLaneEvent(lanes[i]);lanes[i].lane.classList.remove('chosen','winner','finished');lanes[i].runner.classList.remove('gallop');}
      resultBox.hidden=true;resultBox.innerHTML='';again.hidden=true;retry.hidden=true;
    }
    function showPre(){busy=false;pending=null;pre.hidden=false;racePanel.hidden=true;knownChips=null;paintBets();}
    function showTrack(bets){
      pre.hidden=true;racePanel.hidden=false;resetTrack();
      for(const x of bets)lanes[x.horse-1].lane.classList.add('chosen');
      pickText.textContent=bets.map(x=>`${x.horse}번 ${name(x.horse)} · ${won(x.bet)}`).join('\n');
    }
    function renderResult(r,animate){
      if(!alive)return;pending=null;busy=false;knownChips=null;racePanel.classList.remove('racing');
      news.hidden=true;
      for(let i=0;i<9;i++){move(i,1);clearLaneEvent(lanes[i]);lanes[i].runner.classList.remove('gallop');lanes[i].lane.classList.add('finished');lanes[i].lane.classList.toggle('winner',i+1===r.winner);}
      status.textContent=`🏁 1위 · ${r.winner}번 ${name(r.winner)}`;resultBox.innerHTML='';
      const podium=el('div','race-podium');
      for(const [i,n] of r.order.slice(0,3).entries()){const item=el('div','race-place');item.append(el('b',null,`${i+1}위`),el('span',null,`${n}번 ${name(n)}`));podium.append(item);}
      const breakdown=el('div','race-breakdown');
      for(const x of r.bets){
        const row=el('div','race-return-line'),desc=el('div');
        desc.append(el('b',null,`${x.horse}번 ${name(x.horse)} · ${x.rank}위`),el('div','note',`배팅 ${won(x.bet)} · ${x.mult===1?'원금 반환':x.mult?'×'+x.mult:'미적중'}`));
        row.append(desc,el('b',x.net>0?'win':x.net<0?'lose':'',won(x.payout)));breakdown.append(row);
      }
      const sign=r.net>0?'+':r.net<0?'−':'';
      const msg=el('div','bigmsg '+(r.net>0?'win':r.net<0?'lose':''),`총 ${won(r.payout)} 지급 · 순손익 ${sign}${won(Math.abs(r.net))}`);
      resultBox.append(podium,breakdown,msg);
      if(r.legacy)resultBox.append(el('p','note','이전 배당 규칙으로 정산된 경주예요.'));
      else if(r.boosted)resultBox.append(el('p','note','2배 이벤트 적용 지급액이에요.'));
      resultBox.hidden=false;again.hidden=false;retry.hidden=true;
      if(animate)C.sfx(r.net>0?'win':r.net<0?'lose':'stop');
    }
    function animate(r,chips){
      if(!alive)return;
      const {events,paths}=racePlan(r.order),announced=new Set(),messages=[];
      let started,first=false,remaining=9;racePanel.classList.add('racing');
      lanes.forEach(x=>x.runner.classList.add('gallop'));status.textContent='경주 중…';news.hidden=false;
      news.append(el('div','race-news-line','🏁 출발! 9마리가 달리기 시작했어요.'));C.sfx('spin');
      function announce(event){
        announced.add(event.horse);messages.push(`${event.icon} ${event.horse}번 ${name(event.horse)} · ${event.text}`);
        if(messages.length>2)messages.shift();news.innerHTML='';
        messages.forEach((m,i)=>news.append(el('div','race-news-line'+(i===messages.length-1?' latest':''),m)));
      }
      function step(now){
        if(!alive)return;if(started==null)started=now;const elapsed=now-started;
        // Announce at the actual start of each slowdown/sprint, not at a detached timer.
        for(const event of events){if(elapsed>=event.start&&!announced.has(event.horse))announce(event);}
        for(let i=0;i<9;i++){
          const path=paths[i],x=lanes[i],event=path.event,p=path.position(elapsed);move(i,p);
          const active=elapsed>=event.start&&elapsed<event.start+event.span&&elapsed<path.finish?event:null;
          if(x.active!==active)showLaneEvent(x,active);
          if(active){
            x.badge.classList.toggle('at-left',p>.55);
            x.runner.classList.toggle('gallop',Math.abs(active.speed)>.2);
          }else x.runner.classList.toggle('gallop',elapsed<path.finish);
          if(elapsed>=path.finish&&!x.lane.classList.contains('finished')){
            remaining--;clearLaneEvent(x);x.lane.classList.add('finished');x.runner.classList.remove('gallop');
            if(!first&&i+1===r.winner){first=true;x.lane.classList.add('winner');status.textContent=`🏁 ${name(r.winner)} 선두 결승선 통과!`;C.sfx('stop');}
          }
        }
        if(remaining>0)frame=requestAnimationFrame(step);else{C.setChips(chips);renderResult(r,true);}
      }
      frame=requestAnimationFrame(step);
    }
    async function start(){
      if(busy)return;updateTotal();if(betGo.disabled)return;
      pending={bets:[...chosen].map(([horse,bet])=>({horse,bet})),request:newId()};await run();
    }
    async function run(){
      if(busy||!pending)return;busy=true;
      showTrack(pending.bets);status.textContent='출발 준비 중…';const q=pending;
      try{
        const response=await C.api({do:'horse_race',...q,defer:true});if(!alive)return;
        knownChips=response.chips;const r=response.round;
        showTrack(r.bets);animate(r,response.chips);
      }catch(e){
        if(!alive)return;busy=false;status.textContent=e.message;
        if(e.status===400){pending=null;again.hidden=false;}else retry.hidden=false;
      }
    }
    async function load(){
      if(busy)return;busy=true;betGo.disabled=true;
      try{const r=await C.api({do:'horse_state'});if(!alive)return;busy=false;
        if(r.round){chosen=new Map(r.round.bets.map(x=>[x.horse,x.bet]));paintBets();showTrack(r.round.bets);renderResult(r.round,false);}
        else showPre();
      }catch(e){if(alive){busy=false;showTrack([]);status.textContent=e.message;retry.hidden=false;again.hidden=false;}}
    }
    load();
  }
  C.games.horse={id:'horse',name:'경마',icon:'🐎',desc:'두 마리까지 · 1~3위 배당',tag:'싱글',open};
})();
