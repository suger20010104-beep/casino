// 홀짝: 배팅하고 컵을 흔든 뒤 홀/짝 선택. 주사위는 서버에서만 결정.
(() => {
  const faces={1:[4],2:[0,8],3:[0,4,8],4:[0,2,6,8],5:[0,2,4,6,8],6:[0,2,3,5,6,8]};
  const label=p=>p==='odd'?'홀':'짝';
  function die(){
    const node=el('div','odd-die');const dots=Array.from({length:9},()=>el('i','odd-pip'));node.append(...dots);
    return {node,face(n){dots.forEach((p,i)=>p.classList.toggle('on',faces[n].includes(i)));node.setAttribute('aria-label',`주사위 ${n}`);}};
  }
  function open(){
    const body=C.gameFrame('홀짝');
    let alive=true,busy=false,current=null,request=null,rollTimer=0;
    C.setCleanup(()=>{alive=false;clearInterval(rollTimer);});
    const panel=el('div','odd-table');
    const stage=el('div','odd-stage rest'),mat=el('div','odd-mat'),dice=el('div','odd-dice');
    const a=die(),b=die();a.face(3);b.face(4);dice.append(a.node,b.node);
    const cup=el('div','odd-cup');cup.setAttribute('aria-hidden','true');
    cup.append(el('div','odd-cup-band'),el('div','odd-cup-mark','♠'));
    stage.append(mat,dice,cup);
    const sum=el('div','odd-sum','주사위 2개'),msg=el('div','bigmsg','배팅하고 컵을 흔들어 보세요.');
    msg.setAttribute('role','status');panel.append(stage,sum,msg);body.append(panel);
    const controls=el('div','panel odd-controls');body.append(controls);
    const place=el('div');controls.append(place);
    const bet=C.betInput(place,{goText:'컵 흔들기',onGo:start,start:10});
    const pick=el('div','odd-pick'),stake=el('div','odd-stake');
    const buttons=el('div','odd-buttons');
    const odd=el('button','btn ghost odd-choice','홀 · ODD',()=>choose('odd')),even=el('button','btn ghost odd-choice','짝 · EVEN',()=>choose('even'));
    buttons.append(odd,even);pick.append(stake,buttons);pick.hidden=true;controls.append(pick);
    controls.append(el('p','note','두 주사위의 합이 홀수인지 짝수인지 맞혀요. 적중하면 원금 포함 배팅의 2배 지급.'));
    const retry=el('button','btn ghost small','상태 다시 확인',()=>load());retry.hidden=true;controls.append(retry);
    function phase(p){stage.className='odd-stage '+p;const concealed=['covered','shaking'].includes(p);dice.setAttribute('aria-hidden',String(concealed));}
    function lock(v){busy=v;bet.go.disabled=v;odd.disabled=v;even.disabled=v;}
    function resetMessage(t){msg.className='bigmsg';msg.textContent=t;}
    function ready(g){
      current=g;place.hidden=true;pick.hidden=false;retry.hidden=true;phase('covered');sum.textContent='? + ?';
      resetMessage('홀일까요, 짝일까요?');stake.textContent=`배팅 ${won(g.bet)}${g.boosted?' · 2배 이벤트 적용':''}`;lock(false);
    }
    function idle(){
      current=null;place.hidden=false;pick.hidden=true;retry.hidden=true;phase('rest');sum.textContent='주사위 2개';resetMessage('배팅하고 컵을 흔들어 보세요.');lock(false);
    }
    function result(g,sound){
      current=g;request=null;place.hidden=false;pick.hidden=true;retry.hidden=true;a.face(g.dice[0]);b.face(g.dice[1]);phase('revealed');
      sum.textContent=`${g.dice[0]} + ${g.dice[1]} = ${g.total} · ${label(g.parity)}`;
      msg.className='bigmsg '+(g.win?'win':'lose');
      msg.textContent=g.win?`정답! ${won(g.payout)} 지급 · 순이익 +${won(g.net)}`:`아쉬워요! ${label(g.choice)} 선택 · −${won(Math.abs(g.net))}`;
      if(sound)C.sfx(g.win?'win':'lose');lock(false);
    }
    async function load(){
      if(busy)return;lock(true);retry.hidden=true;
      try{const r=await C.api({do:'odd_state'});if(!alive)return;if(!r.round)idle();else if(r.round.final)result(r.round,false);else ready(r.round);}
      catch(e){if(alive){resetMessage(e.message);retry.hidden=false;lock(false);}}
    }
    async function start(n){
      if(busy)return;lock(true);retry.hidden=true;request??=newId();resetMessage('주사위를 컵에 넣는 중…');
      try{
        const r=await C.api({do:'odd_start',bet:n,request});if(!alive)return;
        if(r.round.final){result(r.round,false);return;}
        current=r.round;place.hidden=true;pick.hidden=true;sum.textContent='주사위 굴리는 중';phase('rolling');C.sfx('card');
        const tumble=()=>{a.face(1+Math.floor(Math.random()*6));b.face(1+Math.floor(Math.random()*6));};tumble();rollTimer=setInterval(tumble,85);
        await sleep(450);clearInterval(rollTimer);if(!alive)return;
        phase('shaking');sum.textContent='? + ?';resetMessage('컵을 흔드는 중…');C.sfx('dice_shake');
        await sleep(950);if(alive)ready(current);
      }catch(e){if(alive){clearInterval(rollTimer);resetMessage(e.message);retry.hidden=false;lock(false);}}
    }
    async function choose(choice){
      if(busy||!current||current.final)return;lock(true);retry.hidden=true;resetMessage(`${label(choice)} 선택! 컵을 여는 중…`);
      try{
        const r=await C.api({do:'odd_choose',id:current.id,choice,defer:true});if(!alive)return;
        a.face(r.round.dice[0]);b.face(r.round.dice[1]);phase('revealed');C.sfx('stop');
        await sleep(400);if(!alive)return;C.setChips(r.chips);result(r.round,true);
      }catch(e){if(alive){resetMessage(e.message);retry.hidden=false;lock(false);}}
    }
    load();
  }
  C.games.oddeven={id:'oddeven',name:'홀짝',icon:'🎲',desc:'주사위 2개 · 적중 2배',tag:'싱글',open};
})();
