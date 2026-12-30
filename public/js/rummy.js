// 루미큐브 (세광특별시에서 가져옴): 2~4인, 1분 안에 내고 첫 등록은 30점 이상, 패를 먼저 비우면 상금 전부
(() => {
let tileBack = () => C.home();
const tileBox=document.getElementById('rummy'),tq=v=>document.getElementById(v),PVP_POLL=2500;
let tl=null;
for(const type of['click','keydown','keyup','pointerdown'])tileBox.addEventListener(type,e=>e.stopPropagation());
function tileStop(){if(tl){clearTimeout(tl.poll);clearInterval(tl.clock);tl=null}tileBox.hidden=true}
function tileOpen(m){
 if(m.status==='done')return tileResult(m);
 tl={id:m.id,sort:'color'};tileBox.hidden=false;
 tl.clock=setInterval(tileClock,500);
 tileLoad(m);
}
// 서버 상태를 화면의 새 출발점으로
function tileLoad(room,msg){
 if(!tl)return;
 if(room.status==='done'||room.out.includes(room.me))return tileResult(room);
 const keep=tl.m&&tl.m.seq===room.seq;
 tl.m=room;tl.end=Date.now()+room.wait_ms;tl.busy=false;
 if(!keep){tl.board=room.board.map(s=>[...s]);tl.hand=[...room.hand];tl.pick=new Set();tl.msg=msg||room.log||'패를 끌어다 놓거나, 꾹 눌러 묶음을 골라요. 바닥 패를 빈 곳에 놓으면 새 묶음이 돼요.'}
 else if(msg)tl.msg=msg;
 tileDraw();
 clearTimeout(tl.poll);
 tl.poll=setTimeout(tilePoll,room.turn===room.me?PVP_POLL*4:PVP_POLL);
}
async function tilePoll(){
 const mine=tl;if(!mine)return;
 try{const{room}=await C.api({do:'gm_get',id:mine.id});if(tl===mine&&!mine.busy)tileLoad(room)}
 catch(e){if(tl===mine){mine.msg=e.message;tileDraw();mine.poll=setTimeout(tilePoll,PVP_POLL)}}
}
function tileClock(){
 if(!tl||!tl.m)return;
 const left=Math.max(0,Math.ceil((tl.end-Date.now())/1000));
 tq('ttime').textContent=`${Math.floor(left/60)}:${String(left%60).padStart(2,'0')}`;
 // 시간이 다 되면 기다리지 않고 바로 서버에 확인
 if(!left&&!tl.busy&&tl.expired!==tl.m.seq){tl.expired=tl.m.seq;clearTimeout(tl.poll);tl.poll=setTimeout(tilePoll,700)}
}
const TCOL=['#c8102e','#1d5fd1','#c77700','#1a1a1a'];
const tileSort=how=>(a,b)=>{
 const k=t=>t>=104?[9,99]:how==='color'?[Math.floor((t%52)/13),t%13]:[t%13,Math.floor((t%52)/13)];
 const[x,y]=k(a),[u,v]=k(b);return x-u||y-v;
};
function tileNode(t){
 const joker=t>=104,node=el('button','tile'+(tl.pick.has(t)?' on':'')+(tl.m.hand.includes(t)&&!tl.hand.includes(t)?' mine':''),joker?'★':String(t%13+1),e=>{
  e.stopPropagation();
  if(tl.skip&&e.detail){tl.skip=false;return}
  if(tl.m.turn!==tl.m.me){tl.msg='아직 내 차례가 아니에요.';return tileDraw()}
  tl.pick.has(t)?tl.pick.delete(t):tl.pick.add(t);tileDraw();
 });
 node.style.color=joker?'#7a2fb0':TCOL[Math.floor((t%52)/13)];
 node.setAttribute('aria-label',joker?'조커':`${['빨강','파랑','주황','검정'][Math.floor((t%52)/13)]} ${t%13+1}`);
 node.setAttribute('aria-pressed',tl.pick.has(t));node.dataset.t=t;
 node.addEventListener('pointerdown',e=>tilePress(e,t));
 return node;
}
// 묶음 규칙 (서버와 같음): 올바르면 합계, 아니면 0
function tileValue(set){
 if(set.length<3)return 0;
 const real=set.filter(t=>t<104),nums=real.map(t=>t%13+1),colors=real.map(t=>Math.floor((t%52)/13)),len=set.length;
 let best=0;
 if(len<=4&&nums.every(n=>n===nums[0])&&new Set(colors).size===colors.length)best=(nums[0]??13)*len;
 if(len<=13&&colors.every(c=>c===colors[0])&&new Set(nums).size===nums.length){
  const lo=Math.min(...nums),hi=Math.max(...nums);
  if(hi-lo+1<=len){const start=Math.max(1,Math.min(lo,14-len));best=Math.max(best,(start*2+len-1)*len/2)}
 }
 return best;
}
// 합쳐서 규칙에 안 맞지만 올바른 묶음 여러 개로 나눌 수 있으면 나눔 (예: 34567에 5 → 345 · 567)
function tileSplit(set){
 if(tileValue(set)||set.length<6||set.length>16)return[set];
 const memo=new Map();
 const solve=rest=>{
  if(!rest.length)return[];
  const key=rest.join();if(memo.has(key))return memo.get(key);
  const[first,...others]=rest;let best=null;
  for(let mask=1;mask<1<<others.length;mask++){
   const part=[first],left=[];
   others.forEach((t,i)=>(mask>>i&1?part:left).push(t));
   if(!tileValue(part))continue;
   const tail=solve(left);
   if(tail&&(!best||tail.length+1<best.length))best=[part,...tail];
  }
  memo.set(key,best);return best;
 };
 return solve([...set].sort(tileSort('color')))||[set];
}
// 이어진 묶음의 가운데를 빼면, 뺀 숫자를 기준으로 앞뒤를 나눔
function tileGaps(before,rest,gone){
 if(!tileValue(before)||tileValue(rest))return[rest];
 const real=rest.filter(t=>t<104),color=t=>Math.floor((t%52)/13);
 if(!real.length||real.some(t=>color(t)!==color(real[0]))||new Set(real.map(t=>t%13)).size<real.length)return[rest];
 const cuts=gone.filter(t=>t<104&&color(t)===color(real[0])).map(t=>t%13).sort((a,b)=>a-b),parts=new Map();
 for(const t of[...real].sort((a,b)=>a%13-b%13)){const k=cuts.filter(c=>c<t%13).length;parts.set(k,[...parts.get(k)||[],t])}
 const out=[...parts.values()];
 for(const j of rest.filter(t=>t>=104))(out.find(p=>p.length<3)||out[out.length-1]).push(j);
 return out;
}
// 고른 패를 옮김: 숫자 = 그 묶음, 'new' = 새 묶음, 'hand' = 이번에 낸 패를 손으로
function tileMove(to,list){
 let picked=list||[...tl.pick];
 if(!picked.length){tl.msg='먼저 옮길 패를 눌러주세요.';return tileDraw()}
 if(to==='hand'){
  const all=picked.length;
  picked=picked.filter(t=>tl.m.hand.includes(t));
  if(picked.length<all)tl.msg='바닥에 있던 패는 손으로 가져올 수 없어요.';
  if(picked.every(t=>tl.hand.includes(t))){tl.pick.clear();return tileDraw()}
 }
 const target=typeof to==='number'?tl.board[to]:null;
 if(target&&picked.every(t=>target.includes(t))){tl.pick.clear();return tileDraw()}
 let split=false;
 tl.board=tl.board.flatMap(s=>{
  const gone=s.filter(t=>picked.includes(t));
  if(!gone.length)return[s];
  const rest=s.filter(t=>!picked.includes(t));
  if(!rest.length)return[];
  const parts=tileGaps(s,rest,gone);if(parts.length>1)split=true;
  return parts;
 });
 tl.hand=tl.hand.filter(t=>!picked.includes(t));
 if(to==='hand')tl.hand.push(...picked);
 else{
  const at=target?tl.board.indexOf(target):-1,joined=at<0?[...picked]:[...target,...picked],parts=tileSplit(joined);
  if(parts.length>1)split=true;
  at<0?tl.board.push(...parts):tl.board.splice(at,1,...parts);
 }
 for(const s of tl.board)s.sort(tileSort('color'));
 if(split)tl.msg='묶음이 자동으로 나뉘었어요.';
 tl.pick.clear();tileDraw();
}
// 꾹 누른 패가 들어가는, 내 패 안의 완성된 묶음 (없으면 조커를 더해 봄)
function tileFind(t){
 if(t>=104)return null;
 const color=x=>Math.floor((x%52)/13),own=tl.hand.filter(x=>x<104),jokers=tl.hand.filter(x=>x>=104);
 const at=(c,n)=>c===color(t)&&n===t%13?t:own.find(x=>color(x)===c&&x%13===n);
 const run=[t];
 for(let n=t%13-1;n>=0&&at(color(t),n)!==undefined;n--)run.unshift(at(color(t),n));
 for(let n=t%13+1;n<13&&at(color(t),n)!==undefined;n++)run.push(at(color(t),n));
 const group=[0,1,2,3].map(c=>at(c,t%13)).filter(x=>x!==undefined);
 const done=[run,group].filter(s=>tileValue(s)).sort((a,b)=>b.length-a.length)[0];
 if(done)return done;
 if(!jokers.length)return null;
 const near=[-2,-1,1,2].map(d=>t%13+d).filter(n=>n>=0&&n<13).map(n=>at(color(t),n)).filter(x=>x!==undefined).map(x=>[t,x,jokers[0]]);
 return[[...run,jokers[0]],[...group,jokers[0]],...near].find(s=>tileValue(s))||null;
}
// 패를 누른 채 움직이면 끌기, 가만히 있으면 꾹 누르기
const HOLD_MS=450;
function tilePress(e,t){
 if(!tl||e.button>0||tl.press)return;
 const game_=tl,id=e.pointerId,x=e.clientX,y=e.clientY,myTurn=()=>game_.m.turn===game_.m.me&&!game_.busy;
 let ghost=null,held=false;
 tl.skip=false;tl.press=true;
 const hold=setTimeout(()=>{
  if(tl!==game_||!myTurn()||!tl.hand.includes(t))return;
  held=true;tl.skip=true;
  const set=tileFind(t);
  if(set){
   tl.pick=new Set(set);tl.msg=`완성된 묶음 ${set.length}장을 골랐어요. 끌거나 「새 묶음」`;
   for(const n of tileBox.querySelectorAll('.tile')){const on=tl.pick.has(+n.dataset.t);n.classList.toggle('on',on);n.setAttribute('aria-pressed',on)}
  }else tl.msg='이 패로 완성된 묶음이 없어요.';
  tq('tmsg').textContent=tl.msg;
 },HOLD_MS);
 const move=ev=>{
  if(ev.pointerId!==id||tl!==game_)return;
  if(!ghost){
   if(Math.hypot(ev.clientX-x,ev.clientY-y)<9)return;
   clearTimeout(hold);
   if(!myTurn())return;
   const items=tl.pick.has(t)?[...tl.pick]:[t];
   ghost=el('div');ghost.id='tghost';ghost.items=items;
   for(const k of items){const n=tileNode(k);n.classList.add('on');ghost.append(n)}
   tileBox.append(ghost);
  }
  const box_=tileBox.getBoundingClientRect();
  ghost.style.left=ev.clientX-box_.left+'px';ghost.style.top=ev.clientY-box_.top+'px';
 };
 const up=ev=>{
  if(ev.pointerId!==id)return;
  clearTimeout(hold);removeEventListener('pointermove',move);removeEventListener('pointerup',up);removeEventListener('pointercancel',up);
  const items=ghost&&ghost.items;if(ghost)ghost.remove();
  if(tl!==game_)return;
  tl.press=false;
  if(!items){if(held)tileDraw();return}
  tl.skip=true;
  if(ev.type!=='pointerup'||!myTurn())return tileDraw();
  const under=document.elementFromPoint(ev.clientX,ev.clientY);
  if(!under||!tileBox.contains(under))return tileDraw();
  const row=under.closest('.tset'),rows=[...tq('tboard').querySelectorAll('.tset')];
  const br=tq('tboard').getBoundingClientRect(),hr=tq('thand').getBoundingClientRect();
  let to=null;
  if(under.closest('#thand,#tback'))to='hand';
  else if(row){
   // 같은 묶음 안에서 놓으면 그대로지만, 묶음의 빈 자리에 놓으면 그 패만 빼서 새 묶음으로
   const i=rows.indexOf(row),own=tl.board[i]&&items.every(k=>tl.board[i].includes(k));
   to=own&&!under.closest('.tile')&&items.length<tl.board[i].length?'new':i;
  }
  else if(under.closest('#tboard,#tnew')||(ev.clientY>=br.top&&ev.clientY<hr.top))to='new'; // 바닥과 내 패 사이의 빈 공간도 새 묶음
  to===null?tileDraw():tileMove(to,items.filter(k=>tl.hand.includes(k)||tl.board.some(s=>s.includes(k))));
 };
 addEventListener('pointermove',move);addEventListener('pointerup',up);addEventListener('pointercancel',up);
}
tileBox.addEventListener('contextmenu',e=>e.preventDefault());
function tileDraw(){
 const m=tl.m,mine=m.turn===m.me;
 tq('tplayers').textContent=m.players.map(p=>`${p===m.turn?'▶':''}${C.displayName(p)}${m.out.includes(p)?'(나감)':` ${m.counts[p]}장`}`).join('  ');
 tq('tinfo').textContent=`${mine?'내 차례':`${m.turn} 차례`} · 상금 ${m.pot}코인 · 더미 ${m.left_pool}장${m.opened.includes(m.me)?'':' · 첫 등록 30↑'}`;
 tq('tmsg').textContent=tl.msg;
 const board=tq('tboard');board.innerHTML='';
 tl.board.forEach((set,i)=>{
  const row=el('div','tset');row.append(...set.map(tileNode));
  if(mine&&tl.pick.size)row.append(el('button','tput','＋ 여기',e=>{e.stopPropagation();tileMove(i)}));
  board.append(row);
 });
 if(!tl.board.length)board.append(el('div','tnone','바닥에 아직 패가 없어요.'));
 const hand=tq('thand');hand.innerHTML='';
 hand.append(...[...tl.hand].sort(tileSort(tl.sort)).map(tileNode));
 const changed=tl.hand.length<m.hand.length;
 tq('tnew').disabled=tq('tback').disabled=!mine||!tl.pick.size;
 tq('tundo').disabled=!mine;
 tq('tplay').disabled=!mine||!changed||tl.busy;
 tq('tdraw').disabled=!mine||tl.busy;
 tq('tdraw').textContent=m.left_pool?'패 가져오기':'차례 넘기기';
 tileClock();
}
async function tileSend(req){
 const mine=tl;if(!mine||mine.busy)return;
 mine.busy=true;clearTimeout(mine.poll);tileDraw();
 try{const{room}=await C.api({...req,id:mine.id});if(tl===mine){mine.m.seq=-1;tileLoad(room)}}
 catch(e){if(tl===mine){mine.busy=false;mine.msg=e.message;tileDraw();mine.poll=setTimeout(tilePoll,PVP_POLL)}}
}
tq('tnew').onclick=()=>tileMove('new');
tq('tback').onclick=()=>tileMove('hand');
tq('tsort').onclick=()=>{tl.sort=tl.sort==='color'?'num':'color';tileDraw()};
tq('tundo').onclick=()=>{tl.board=tl.m.board.map(s=>[...s]);tl.hand=[...tl.m.hand];tl.pick.clear();tl.msg='이번 차례를 처음으로 되돌렸어요.';tileDraw()};
tq('tplay').onclick=()=>tileSend({do:'gm_play',board:tl.board});
tq('tdraw').onclick=()=>tileSend({do:'gm_draw'}); // 낸 패는 되돌리고 한 장 가져옴
tq('texit').onclick=()=>tileLeave();
tq('tquit').onclick=()=>{
 if(tq('tquit').dataset.sure)return tileSend({do:'gm_quit'});
 tq('tquit').dataset.sure='1';tq('tquit').textContent='정말 포기';
 setTimeout(()=>{delete tq('tquit').dataset.sure;tq('tquit').textContent='포기'},2500);
};
function tileLeave() { const b = tileBack; tileStop(); b(); }
// 끝난 판: 정산하고 결과를 보여 줌
async function tileResult(m) {
  tileStop();
  const win = m.winners.includes(m.me);
  const s = await C.settleRoom(m);
  const left = m.out.includes(m.me) && !m.winners.includes(m.me);
  const text = m.status !== 'done' ? '판이 끝났어요.' : win ? `이겼어요!\n+${won(m.payout??m.pot)}` : left ? `포기했어요.\n${m.winners.map(C.displayName).join(', ')}님이 이겼어요.` : `${m.winners.map(C.displayName).join(', ')}님이 이겼어요…`;
  C.sfx(win ? 'win' : 'lose'); if (win) C.confetti(50);
  const body = C.gameFrame('루미큐브', () => tileBack());
  body.append(el('div', 'bigmsg ' + (win ? 'win' : 'lose'), text), el('p', 'note', m.log || ''), el('button', 'btn', '방 목록으로', () => tileBack()));
}
function open() {
  const body = C.gameFrame('루미큐브');
  let stop = null;
  const lobby = () => { body.innerHTML = ''; const inner = el('div'); body.append(inner); stop = C.roomLobby(inner, 'tile', room => { stop = null; tileBack = () => { C.setCleanup(null); open(); }; tileOpen(room); }); };
  C.setCleanup(() => { if (stop) stop(); tileStop(); });
  lobby();
}
C.games.rummy = { id: 'rummy', name: '루미큐브', icon: '🧩', desc: '2~4인 · 패를 먼저 비우면', tag: '유저', open };
})();
