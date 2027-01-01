// 아이템 상점 · 계정별 보관함 · 테마/글꼴 설정
(() => {
  const FONTS = ['Noto Sans KR','Noto Serif KR','Nanum Gothic','Nanum Myeongjo','Nanum Pen Script','Nanum Brush Script','Black Han Sans','Jua','Do Hyeon','Cute Font','Gaegu','Gamja Flower','Gugi','Hi Melody','Single Day','Song Myung','Stylish','Sunflower','Dokdo','East Sea Dokdo'];
  const FONT_NAMES = ['노토 산스','노토 세리프','나눔고딕','나눔명조','나눔손글씨 펜','나눔손글씨 붓','검은고딕','주아체','도현체','귀여운체','개구체','감자꽃체','구기체','하이멜로디','싱글데이','송명체','스타일리시','해바라기','독도체','동해독도'];
  const GAME = {rr:['러시안 룰렛','russian'],sd:['섯다','seotda'],tile:['루미큐브','rummy'],bj:['블랙잭','blackjack'],yz:['야추','yahtzee']};
  const INFO = {
    theme:['🎨','테마 변경권','글자색 · 배경색 · 포인트 배경색을 직접 설정'],
    font:['✒️','글꼴 변경권','20가지 한글 글꼴 중 하나 선택'],
    hide:['🔒','내 랭킹 숨기기','48시간 동안 모든 회원에게 내 순위·이름 비공개 (마스터 제외)'],
    duel:['⚔️','1대1 야차권','상대 및 게임 선택 · 거절 불가 · 각 200칩 · 승리 총 800칩'],
    unlimited:['◷','24시간 카지노 이용권','영업시간 외에도 이용 가능 · 블랙잭/섯다 딜러전 각 하루 30회 (+10회) · 러시안 룰렛은 하루 6회 유지'],
    boost:['✦','2배 이벤트권','24시간 동안 승리 지급 2배 · 손실 절반 (야차 제외)'],
    rankcolor:['🌈','이름 색상 변경권','랭킹에 표시되는 내 이름의 RGB 색상 변경'],
    contract:['📜','노예 계약서','상대 회원에게 계약서를 전송 · 수락하면 7일간 랭킹 이름에 칭호 표시'],
    invitation:['✉','게임 신청서','원하는 회원에게 비공개 1대1 대결 신청 · 게임과 배팅금 선택'],
    cardextra:['🎟','섯다+블랙잭 횟수 추가권','사용한 날 섯다·블랙잭 딜러전 각각 +10회 · 자정 초기화 · 여러 장 중복 사용 가능']
  };
  const INVITE_GAMES={bj:['블랙잭','blackjack'],sd:['섯다','seotda'],rr:['러시안 룰렛','russian'],yz:['야추','yahtzee'],curse:['저주탄 룰렛','curse'],horse:['경마','horse']};
  const DEFAULT={text:'#f1e9e3',background:'#100c0e',accent:'#b94752'};
  const keys=Object.keys(INFO);
  const root=document.documentElement;
  function fontLink(index) {
    let link=$('#personalFont');
    if(index==null){link?.remove();return;}
    if(!link){link=el('link');link.id='personalFont';link.rel='stylesheet';document.head.append(link);}
    const href='https://fonts.googleapis.com/css2?family='+encodeURIComponent(FONTS[index]).replace(/%20/g,'+')+'&display=swap';
    if(link.href!==href) link.href=href;
  }
  function apply(prefs={}) {
    const theme=prefs.theme, font=prefs.font, valid=theme&&['text','background','accent'].every(k=>/^#[0-9a-f]{6}$/i.test(theme[k]));
    root.classList.toggle('personal-theme',!!valid);
    for(const [key,name] of [['text','--user-text'],['background','--user-bg'],['accent','--user-accent']]) {
      if(valid)root.style.setProperty(name,theme[key]);else root.style.removeProperty(name);
    }
    if(valid)root.style.setProperty('--user-accent-rgb',[1,3,5].map(i=>parseInt(theme.accent.slice(i,i+2),16)).join(','));
    else root.style.removeProperty('--user-accent-rgb');
    const setFont=Number.isInteger(font)&&font>=0&&font<FONTS.length;
    root.classList.toggle('personal-font',setFont);
    if(setFont){root.style.setProperty('--user-font',`"${FONTS[font]}",system-ui,sans-serif`);fontLink(font);}
    else {root.style.removeProperty('--user-font');fontLink(null);}
  }
  function frameFont(){
    try{
      const frame=$('#yzf'), doc=frame?.contentDocument, index=C.state.preferences?.font;
      if(!doc?.head||!frame.src.includes('/yahtzee.html'))return;
      doc.getElementById('personalFrameFont')?.remove();doc.getElementById('personalFrameStyle')?.remove();
      if(!Number.isInteger(index)||index<0||index>=FONTS.length)return;
      const link=doc.createElement('link');link.id='personalFrameFont';link.rel='stylesheet';link.href='https://fonts.googleapis.com/css2?family='+encodeURIComponent(FONTS[index]).replace(/%20/g,'+')+'&display=swap';
      const style=doc.createElement('style');style.id='personalFrameStyle';style.textContent=`body,button,main .total,main .score,main .opp,main .oppb,main .oppg{font-family:"${FONTS[index]}",monospace!important}`;
      doc.head.append(link,style);
    }catch{}
  }
  $('#yzf')?.addEventListener('load',frameFont);
  let seenDuels=new Set(),seenRequests=new Set(),requestPopup=null;
  C.applyPreferences=apply;
  C.resetShop=()=>{apply({});C.state.effects={};C.state.duels=[];C.state.preferences={};seenDuels=new Set();seenRequests=new Set();C.state.requests=[];closeRequestPopup();};
  C.onItemState=r=>{
    if(r.preferences){const changed=C.state.preferences?.font!==r.preferences.font;C.state.preferences=r.preferences;apply(r.preferences);if(changed)frameFont();}
    if(r.effects)C.state.effects=r.effects;
    if(r.requests){C.state.requests=r.requests;paintRequests($('#requestLobby'),r.requests);paintRequests($('#requestShop'),r.requests);maybeRequestPopup(r.requests);}
    if(r.duels){
      C.state.duels=r.duels;
      const dot=$('#shopDot');if(dot)dot.hidden=!r.duels.length&&!C.state.requests?.some(x=>x.direction==='in'&&x.status==='pending');
      for(const d of r.duels) if(!seenDuels.has(d.id)){
        seenDuels.add(d.id);
        if(d.challenger!==C.state.name){C.sfx('room_join');C.toast(`⚔️ ${C.displayName(d.challenger)}님의 야차 신청! 상점에서 확인하세요.`,4000);}
      }
      const box=$('#duelLobby');if(box) paintDuels(box,r.duels);
    }
  };
  C.openDuel=d=>{const game=GAME[d.game];if(!game)return;C.home();C.games[game[1]].open(true,d.id);window.scrollTo(0,0);};
  function closeRequestPopup(){if(requestPopup){requestPopup.remove();requestPopup=null;}}
  function requestText(r){return r.kind==='contract'?'노예 계약서 · 7일간 랭킹 칭호':(INVITE_GAMES[r.game]?.[0]||r.game)+' · 1대1 · 각 '+won(r.bet);}
  function openRequestRoom(r){const g=INVITE_GAMES[r.game];if(!g)return;C.home();C.games[g[1]].open(true,r.id);window.scrollTo(0,0);}
  async function respondRequest(r,accept,open=false,button=null){
    if(button)button.disabled=true;
    try{
      const result=await C.api({do:'item_request_respond',id:r.id,accept});
      closeRequestPopup();C.toast(accept?'신청서를 수락했어요.':'신청서를 거절했어요.');
      if(accept&&open&&r.kind==='invitation')openRequestRoom(r);
      else maybeRequestPopup(result.requests||[]);
    }catch(e){C.toast(e.message);if(button)button.disabled=false;}
  }
  async function cancelRequest(r){if(!confirm(r.kind==='contract'&&r.status==='accepted'?'계약을 해지할까요?':'보낸 신청을 취소할까요?'))return;try{await C.api({do:'item_request_cancel',id:r.id});C.toast('취소했어요.');}catch(e){C.toast(e.message);}}
  function requestButtons(r,box){
    if(r.status==='pending'&&r.direction==='in'){
      const yes=el('button','btn small',r.kind==='invitation'?'수락하고 방 보기':'수락',()=>respondRequest(r,true,true,yes));
      const no=el('button','btn ghost small','거절',()=>respondRequest(r,false,false,no));box.append(yes,no);
    }else if(r.status==='accepted'&&r.kind==='invitation')box.append(el('button','btn small','비공개 방 확인',()=>openRequestRoom(r)));
    else box.append(el('button','btn ghost small',r.status==='accepted'?'계약 해지':'신청 취소',()=>cancelRequest(r)));
  }
  function paintRequests(box,rows=[]){
    if(!box)return;box.innerHTML='';box.hidden=!rows.length;
    if(!rows.length)return;box.append(el('h3','title','계약서 · 게임 신청서'));
    for(const r of rows){
      const card=el('div','panel shop-duel');const who=r.direction==='in'?r.sender:r.recipient;
      card.append(el('b',null,(r.direction==='in'?'받은':'보낸')+' 신청 · '+who+'님'),el('p','note',requestText(r)));
      if(r.kind==='contract'&&r.status==='accepted')card.append(el('p','note',r.sender+' 주인님 노예 '+r.recipient+' · '+timeLeft(r.expires)+' 남음'));
      else if(r.status==='pending')card.append(el('p','note',r.direction==='in'?'응답 대기 중':'상대방 응답 대기 중'));
      const actions=el('div','rowbtn');requestButtons(r,actions);card.append(actions);box.append(card);
    }
  }
  function maybeRequestPopup(rows){
    if(requestPopup||!C.state.token)return;
    const r=rows.find(x=>((x.status==='pending'&&x.direction==='in')||(x.kind==='invitation'&&x.status==='accepted'&&x.direction==='out'))&&!seenRequests.has(x.id+':'+x.status));
    if(!r)return;seenRequests.add(r.id+':'+r.status);
    const d=el('dialog','room-start-dialog request-popup');requestPopup=d;
    d.append(el('h3',null,r.status==='accepted'?'게임 신청이 수락됐어요!':r.kind==='contract'?'노예 계약서가 도착했어요!':'게임 신청서가 도착했어요!'),el('p','note',(r.status==='accepted'?r.recipient:r.sender)+'님 · '+requestText(r)));
    if(r.kind==='contract')d.append(el('p','note','수락하면 7일간 랭킹에서 “'+r.sender+' 주인님 노예 '+r.recipient+'”으로 표시돼요. 언제든 계약을 해지할 수 있어요.'));
    if(r.kind==='invitation'&&r.status==='pending')d.append(el('p','note','수락하면 두 사람의 배팅금이 각각 차감돼요. 공개방에는 표시되지 않아요.'));
    const row=el('div','rowbtn');
    if(r.status==='accepted')row.append(el('button','btn','방 보기',()=>{closeRequestPopup();openRequestRoom(r);}));
    else requestButtons(r,row);
    row.append(el('button','btn ghost small','나중에',()=>{closeRequestPopup();maybeRequestPopup(C.state.requests||[]);}));
    d.append(row);d.addEventListener('cancel',e=>{e.preventDefault();closeRequestPopup();});document.body.append(d);try{d.showModal();}catch{d.setAttribute('open','');}C.sfx('room_join');
  }
  C.requestLobby=()=>{const box=el('div');box.id='requestLobby';paintRequests(box,C.state.requests||[]);return box;};
  function paintDuels(box,list){
    box.innerHTML='';box.hidden=!list.length;
    for(const d of list){
      const card=el('div','panel shop-duel');
      card.append(el('b',null,`⚔️ 야차 · ${GAME[d.game]?.[0]||d.game}`),el('p','note',`${C.displayName(d.challenger)} vs ${C.displayName(d.opponent)}\n각 200칩 · 승리 지급 800칩`),el('button','btn small','대결 확인',()=>C.openDuel(d)));
      box.append(card);
    }
  }
  C.duelLobby=()=>{const box=el('div');box.id='duelLobby';paintDuels(box,C.state.duels||[]);return box;};
  function timeLeft(ms,now=Date.now()){const m=Math.max(0,Math.ceil((ms-now)/60000));return `${Math.floor(m/60)}시간 ${m%60}분`;}
  function rgbRows(holder,label,value,onChange){
    const wrap=el('div','shop-color'), lab=el('label',null,label), picker=el('input');picker.type='color';picker.value=value;
    const channels=[0,1,2].map(i=>{const n=el('input');n.type='number';n.min=0;n.max=255;n.inputMode='numeric';n.value=parseInt(value.slice(1+i*2,3+i*2),16);n.setAttribute('aria-label',['R','G','B'][i]);return n;});
    const row=el('div','shop-rgb');channels.forEach((n,i)=>{const l=el('label',null,['R','G','B'][i]);l.append(n);row.append(l);});
    picker.addEventListener('input',()=>{channels.forEach((n,i)=>{n.value=parseInt(picker.value.slice(1+i*2,3+i*2),16);});onChange(picker.value)});
    channels.forEach(n=>n.addEventListener('input',()=>{const hex='#'+channels.map(x=>Math.max(0,Math.min(255,Math.round(Number(x.value)||0))).toString(16).padStart(2,'0')).join('');picker.value=hex;onChange(hex);}));
    lab.append(picker);wrap.append(lab,row);holder.append(wrap);
  }
  C.tabs=C.tabs||{};
  C.tabs.shop=view=>{
    let alive=true, tab='store', data=null, busy=false;
    C.setCleanup(()=>{alive=false;apply(C.state.preferences||{});});
    const title=()=>{view.innerHTML='';view.append(el('h2','title','아이템 상점'));};
    const request=async body=>{if(busy)return null;busy=true;try{return await C.api(body)}catch(e){C.toast(e.message);return null}finally{busy=false}};
    const load=async()=>{const r=await request({do:'item_list'});if(!alive)return;if(r){data=r;render();}else{title();view.append(el('button','btn','다시 불러오기',load));}};
    function bar(){const row=el('div','rowbtn shop-tabs');for(const [k,label] of [['store','상점'],['bag',`보관함 (${data.items.length})`]]){row.append(el('button','btn '+(tab===k?'':'ghost'),label,()=>{tab=k;render()}));}view.append(row);}
    function itemCard(kind,desc,price,action){const [icon,name,info]=INFO[kind];const card=el('div','panel shop-card');const text=el('div','shop-card-info');text.append(el('span','shop-icon',icon),el('div','shop-item-name',name),el('p','note',info));card.append(text);
      const btn=el('button','btn small',desc,action);if(price!=null)btn.disabled=data.chips<price||!!data.loanStatus?.overdue;else if(['duel','invitation'].includes(kind))btn.disabled=!!data.loanStatus?.overdue;card.append(btn);return card;}
    function render(){if(!alive)return;title();bar();if(data.loanStatus?.overdue){const warn=el('div','panel loan-alert');warn.append(el('b',null,'대출 연체 · 구매 제한'),el('p','note','대출금을 전액 상환하면 상점 구매와 유저 대결을 다시 할 수 있어요.'),el('button','btn small','대출 상환',()=>C.showTab('loan')));view.append(warn);}const duelBox=el('div');paintDuels(duelBox,data.duels);view.append(duelBox);const requestBox=el('div');requestBox.id='requestShop';paintRequests(requestBox,C.state.requests||data.requests||[]);view.append(requestBox);
      const active=Object.entries(data.effects||{}).filter(([k])=>INFO[k]);if(active.length){const panel=el('div','panel shop-active');panel.append(el('b',null,'사용 중인 아이템'));for(const [k,end] of active)panel.append(el('p','note',`${INFO[k][1]} · ${timeLeft(end,data.now)} 남음`));view.append(panel);}
      if(data.cardExtra>0){const extra=el('div','panel shop-active');extra.append(el('b',null,'오늘 사용한 횟수 추가권'),el('p','note',`섯다 · 블랙잭 각각 +${data.cardExtra}회 · 자정까지`));view.append(extra);}
      if(tab==='store'){for(const kind of keys){if(!data.catalog?.[kind])continue;const price=data.catalog[kind].price;view.append(itemCard(kind,`${won(price)} 구매`,price,async()=>{if(!confirm(`${INFO[kind][1]}을(를) ${won(price)}에 구매할까요?`))return;const r=await request({do:'item_buy',kind,id:newId()});if(r&&alive){data=r;C.toast('보관함에 추가했어요.');render();}}));}}
      else{if(!data.items.length)view.append(el('div','empty','보관함이 비어 있어요.'));for(const kind of keys){const items=data.items.filter(i=>i.kind===kind);if(items.length)view.append(itemCard(kind,`${items.length}개 · 사용`,null,()=>use(items[0])));}}
      view.append(el('p','note','같은 기간제 아이템을 다시 사용하면 남은 시간에 사용 시간이 더해져요. 테마·글꼴·랭킹 이름 색상은 다음 변경까지 유지돼요.'));
    }
    async function execute(item,extra={}){const r=await request({do:item.kind==='duel'?'item_duel':['contract','invitation'].includes(item.kind)?'item_request_send':'item_use',itemId:item.id,...extra});if(r&&alive){data=r;tab='bag';C.toast(item.kind==='duel'?'야차 신청 완료! 상대가 준비하면 시작해요.':['contract','invitation'].includes(item.kind)?'신청서를 보냈어요!':'아이템을 사용했어요.');render();}}
    async function use(item){
      if(!['theme','font','duel','rankcolor','contract','invitation'].includes(item.kind)){if(confirm(item.kind==='cardextra'?'오늘 섯다·블랙잭 딜러전 각각 10회 추가할까요? 자정에 초기화돼요.':`${INFO[item.kind][1]}을(를) 사용할까요?`))execute(item);return;}
      title();const panel=el('div','panel shop-editor');panel.append(el('h3',null,INFO[item.kind][1]));view.append(panel);
      if(item.kind==='theme'){
        const t={...DEFAULT,...data.preferences.theme};const preview=el('div','shop-preview','괴담 카지노 · 미리보기');
        const update=()=>{preview.style.color=t.text;preview.style.background=t.background;preview.style.borderColor=t.accent;preview.style.boxShadow='0 0 14px '+t.accent+'80';};
        for(const [key,label] of [['text','글자색'],['background','배경색'],['accent','포인트 배경색']])rgbRows(panel,label,t[key],val=>{t[key]=val;update();});
        update();panel.append(preview,el('button','btn','이 색상으로 적용',()=>execute(item,{theme:t})));
      }else if(item.kind==='rankcolor'){
        let color=data.preferences.rankColor||'#ffeaf6';
        const preview=el('div','shop-preview rank-color-preview'),name=el('span',null,C.displayName(C.state.name));
        preview.append(el('span','rank-color-label','랭킹 이름 미리보기'),name);
        const update=()=>{name.style.color=color;};
        rgbRows(panel,'랭킹 이름 색상',color,val=>{color=val;update();});
        update();panel.append(preview,el('p','note','다른 회원도 이 색상으로 내 이름을 볼 수 있어요. 랭킹에서만 적용되며, 어두운 색상은 배경에 따라 잘 안 보일 수 있어요.'),el('button','btn','이 이름 색상으로 적용',()=>execute(item,{color})));
      }else if(['contract','invitation'].includes(item.kind)){
        const target=el('input','shop-select');target.type='text';target.maxLength=12;target.placeholder='상대방 이름';target.setAttribute('aria-label','상대방 이름');
        panel.append(el('label',null,'상대방 이름'),target);
        const game=el('select','shop-select'),bet=el('input','shop-select');
        if(item.kind==='invitation'){
          for(const [k,[name]] of Object.entries(INVITE_GAMES)){const o=el('option',null,name);o.value=k;game.append(o);}
          bet.type='number';bet.min='1';bet.max=String(C.MAX_BET);bet.step='1';bet.value='10';bet.inputMode='numeric';bet.setAttribute('aria-label','배팅금');
          panel.append(el('label',null,'게임 선택'),game,el('label',null,'각자 배팅금 (1~200칩)'),bet,el('p','note','상대가 수락하면 비공개 방이 생성되고 양쪽 배팅금이 차감돼요.'));
        }else panel.append(el('p','note','상대방이 수락하면 7일 동안 랭킹에 칭호가 표시돼요. 계약은 언제든 해지할 수 있어요.'));
        panel.append(el('button','btn','신청서 보내기',()=>{const to=target.value.trim();if(!to)return C.toast('상대방 이름을 적어 주세요.');const n=Number(bet.value);if(item.kind==='invitation'&&(!Number.isInteger(n)||n<1||n>C.MAX_BET))return C.toast('배팅금은 1~200칩이에요.');if(confirm(to+'님에게 신청서를 보낼까요?'))execute(item,{to,...(item.kind==='invitation'?{game:game.value,bet:n}:{})});}));
      }else if(item.kind==='font'){
        const select=el('select','shop-select');FONTS.forEach((f,i)=>{const op=el('option',null,FONT_NAMES[i]);op.value=String(i);select.append(op);});select.value=String(data.preferences.font??0);
        const sample=el('div','shop-preview','괴담 카지노\n행운의 밤이에요! 1234567890');
        const preview=()=>{const i=Number(select.value);fontLink(i);sample.style.fontFamily=`"${FONTS[i]}",sans-serif`;};select.addEventListener('change',preview);preview();
        panel.append(select,sample,el('button','btn','이 글꼴로 적용',()=>execute(item,{font:Number(select.value)})));
      }else{
        panel.append(el('p','note','상대방은 거절할 수 없어요. 두 사람에게 200칩씩 차감되며, 상대방은 마이너스 잔액이 될 수 있어요. 승리 시 총 800칩 지급, 무승부 시 반환. 이벤트권은 적용되지 않아요.'));
        const r=await request({do:'item_members'});if(!alive||!panel.isConnected)return;if(!r||!r.members.length){panel.append(el('div','empty','신청할 회원이 없어요.'));}else{
          const members=el('select','shop-select'),games=el('select','shop-select'); members.setAttribute('aria-label','상대 회원');games.setAttribute('aria-label','게임 선택');
          for(const name of r.members){const o=el('option',null,C.displayName(name));o.value=name;members.append(o);}
          for(const [k,[name]] of Object.entries(GAME)){if(k==='tile')continue;const o=el('option',null,name);o.value=k;games.append(o);}
          panel.append(el('label',null,'상대 회원 선택'),members,el('label',null,'게임 선택'),games,el('button','btn red','야차 신청하기',()=>{if(confirm(`${C.displayName(members.value)}님에게 야차를 신청할까요? 내 배팅 200칩이 즉시 차감됩니다.`))execute(item,{to:members.value,game:games.value});}));
        }
      }
      const back=el('button','btn ghost','보관함으로',()=>{apply(data.preferences);render();});panel.append(back);
    }
    title();view.append(el('div','empty','상점을 불러오는 중…'));load();
  };
})();
