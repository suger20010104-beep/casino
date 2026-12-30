// 괴담 카지노의 가상 칩 대출. 담보는 게임 내 상태/설정이며 실제 신체나 금전 거래가 아닙니다.
(() => {
  const time=ms=>new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',month:'long',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(ms));
  const remain=ms=>{const n=Math.max(0,Math.ceil(ms/1000)),h=Math.floor(n/3600),m=Math.floor(n%3600/60),sec=n%60;return h+'시간 '+String(m).padStart(2,'0')+'분 '+String(sec).padStart(2,'0')+'초';};
  const decimal=n=>Number(n).toLocaleString('ko-KR',{maximumFractionDigits:3})+'칩';
  const grades=['','일반','우수','신뢰','최우수'];
  C.onLoanState=s=>{
    const prev=C.state.loanStatus;C.state.loanStatus=s;
    const dot=$('#loanDot');if(dot)dot.hidden=!s.active;
    if(s.overdue && !prev?.overdue) C.toast('대출 연체 · 신체의 일부를 잃었습니다.\n대출 메뉴에서 상환해 주세요.',5000);
  };
  C.resetLoan=()=>{delete C.state.loanStatus;const dot=$('#loanDot');if(dot)dot.hidden=true;};
  C.tabs=C.tabs||{};
  C.tabs.loan=view=>{
    let alive=true,data=null,busy=false,timer=0,baseTime=0,nextRefresh=0,borrowInput=null,payInput=null,clocks=[];
    const now=()=>data.now+(performance.now()-baseTime);
    const refresh=async()=>{if(!alive||busy)return;busy=true;try{const r=await C.api({do:'loan_status'});if(alive)accept(r.loanStatus);}catch(e){if(alive){view.innerHTML='';view.append(el('h2','title','대출'),el('div','empty',e.message),el('button','btn','다시 불러오기',refresh));}}finally{busy=false;}};
    function accept(s){data=s;baseTime=performance.now();nextRefresh=baseTime+15000;render();}
    function line(label,value){const r=el('div','loan-line');r.append(el('span',null,label),el('b',null,value));return r;}
    function clockLine(label,at){const r=line(label,'');const b=r.children[1];clocks.push({at,b});return r;}
    function number(value,min,max,label){const n=el('input','loan-input');n.type='number';n.inputMode='numeric';n.min=min;n.max=max;n.value=value;n.setAttribute('aria-label',label);return n;}
    const request=async (body,success)=>{
      if(busy)return;busy=true;
      try{const r=await C.api(body);if(!alive)return;accept(r.loanStatus);C.toast(r.message||success,4000);}
      catch(e){C.toast(e.message);if(alive)nextRefresh=0;}
      finally{busy=false;}
    };
    function render(){
      const oldBorrow=borrowInput?.value,oldPay=payInput?.value;borrowInput=payInput=null;clocks=[];
      view.innerHTML='';view.append(el('h2','title','대출'));
      const hero=el('div','hero loan-grade');hero.append(el('b',null,`대출 등급 ${data.grade} · ${grades[data.grade]}`),el('p',null,`최대 대출 한도 ${won(data.limit)}`),el('p',null,data.grade===4?'최고 등급이에요.':`다음 등급까지 정상 상환 ${3-data.normalCount%3}회`));view.append(hero);
      const basic=el('div','panel');basic.append(line('보유 칩',won(data.balance)),line('담보','신체의 일부'),line('상환 기한','대출 후 30시간'),line('이자','15시간마다 남은 원금의 1.2%'));view.append(basic);
      if(data.active){
        const l=data.active,box=el('div','panel loan-debt'+(data.overdue?' overdue':''));
        box.append(el('h3',null,data.overdue?'연체 · 신체의 일부를 잃었습니다.':'대출 상환 중'),line('최초 대출금',won(l.amount)),line('남은 원금',decimal(l.principal)),line('누적 미상환 이자',decimal(l.interest)),line('이미 상환한 금액',won(l.paid)),line('전액 상환 금액',won(l.dueAmount)),line('상환 마감',time(l.due)));
        if(!data.overdue)box.append(clockLine('상환까지 남은 시간',l.due));
        box.append(clockLine('다음 이자 부과까지',l.nextInterest));
        view.append(box);
        if(data.overdue){const warn=el('div','panel loan-alert');warn.append(el('b',null,'연체 페널티'),el('p','note','게임 승리 지급액 및 보상 30% 차감\n아이템 구매 불가 · 유저 대결 불가\n기존 아이템 사용과 원금 반환은 가능해요.'));view.append(warn);}
        const payment=el('div','panel loan-form');payment.append(el('h3',null,'대출 상환'));
        const max=Math.max(0,Math.min(data.balance,l.dueAmount));payInput=number(Math.min(max,Math.max(1,Number(oldPay)||max)),1,max,'부분 상환할 칩 수');
        const part=el('button','btn ghost','부분 상환',()=>{const n=Number(payInput.value);if(!Number.isInteger(n)||n<1||n>max){C.toast('상환 가능한 금액을 입력해 주세요.');return;}if(confirm(`${won(n)}을 상환할까요?`))request({do:'loan_pay',id:newId(),loanId:l.id,amount:n},'부분 상환 완료');});
        const full=el('button','btn',`전액 상환 · ${won(l.dueAmount)}`,()=>{if(confirm('대출금을 전액 상환할까요?'))request({do:'loan_pay',id:newId(),loanId:l.id,full:true},'신체의 일부를 돌려받았습니다.');});
        part.disabled=max<1;full.disabled=data.balance<l.dueAmount;payInput.disabled=max<1;payment.append(payInput,part,full,el('p','note','상환금은 이자부터 차감하고, 나머지는 원금을 갚는 데 사용돼요.'));view.append(payment);
      }else{
        const form=el('div','panel loan-form');form.append(el('h3',null,'대출 신청'));
        if(data.previous)form.append(el('p','note','신체의 일부를 돌려받았습니다.'));
        if(!data.eligible)form.append(el('p','note','칩 잔액이 100칩 미만이면 대출을 신청할 수 있어요.'));
        else {
          form.append(el('p','note',`최소 ${won(data.min)} · 최대 ${won(data.limit)}\n30시간 이내에 갚지 않으면 연체 페널티가 적용돼요.`));
          borrowInput=number(Math.max(data.min,Math.min(data.limit,Number(oldBorrow)||data.limit)),data.min,data.limit,'대출 신청 칩');
          const go=el('button','btn red','대출 신청하기',()=>{const n=Number(borrowInput.value);if(!Number.isInteger(n)||n<data.min||n>data.limit){C.toast('대출 한도 내 금액을 입력해 주세요.');return;}if(confirm(`담보: 신체의 일부\n${won(n)}을 대출하고 30시간 내 상환하시겠어요?`))request({do:'loan_apply',id:newId(),amount:n},'대출 승인');});
          form.append(borrowInput,go);
        }
        view.append(form);
      }
      view.append(el('p','note loan-foot','정상 상환 3회마다 한도가 500칩씩 증가해요. 최대 2,000칩까지 가능해요.\n연체 후에도 15시간마다 이자가 추가돼요.\n게임 내 가상 칩과 담보 상태입니다.'));
      updateClock();
    }
    function updateClock(){if(!data)return;for(const c of clocks)c.b.textContent=remain(c.at-now());}
    C.setCleanup(()=>{alive=false;clearInterval(timer);});
    view.innerHTML='';view.append(el('h2','title','대출'),el('div','empty','대출 정보를 확인 중…'));
    refresh();timer=setInterval(()=>{if(!alive||!data)return;updateClock();const l=data.active;if(!busy&&(performance.now()>=nextRefresh || (l&&now()>=l.nextInterest) || (l&&!data.overdue&&now()>=l.due)))refresh();},1000);
  };
})();
