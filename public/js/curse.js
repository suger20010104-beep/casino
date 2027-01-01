// 괴담 카지노 오리지널: 저주탄 룰렛. 실제 무기가 아닌 마법 봉인석 대결.
(() => {
  const ITEMS={
    heal:{icon:'♥',name:'회복석',desc:'체력 1 회복 (최대 3)'},
    peek:{icon:'◉',name:'감시석',desc:'다음 봉인석을 나만 확인'},
    ward:{icon:'⛨',name:'방벽석',desc:'다음 저주 피해 1회 막기'},
    rotate:{icon:'⟳',name:'재봉인석',desc:'맨 앞 봉인석을 맨 뒤로 이동'}
  };
  const rules=[
    '생명력 3칸 · 돌아가며 상대 또는 자신에게 봉인석을 발동합니다.',
    '봉인석 6개: 저주탄 3개는 체력 −1, 공포탄 3개는 피해 없음.',
    '나에게 발동해 차례 넘기기: 공포탄이면 피해 없음, 저주탄이면 내 체력 −1. 둘 다 다음 사람 차례로 넘어가요.',
    '한 턴에 아이템 1개까지 사용한 후 공격하거나 방어하세요.',
    '기본 방어는 한 경기에 1회. 방벽은 다음 저주 피해를 1회 막고 사라져요.',
    '처음 아이템 2개 지급. 2~4번째 봉인석 충전 때 1개씩 보충(최대 3개).',
    '한 턴 60초, 초과 시 체력 1 감소. 최후 생존자가 참가자의 전체 판돈을 받습니다.'
  ];
  function rulePanel(expanded=false){
    const box=el('details','panel curse-rules'),summary=el('summary',null,'게임 방법');box.append(summary);box.open=expanded;
    for(const line of rules)box.append(el('p','note',line));
    return box;
  }
  function itemFace(kind){
    const item=ITEMS[kind],face=el('span','curse-card-art '+kind);
    face.append(el('i','curse-card-sigil',item.icon));return face;
  }
  function catalog(expanded=false,onToggle){
    const panel=el('details','panel curse-catalog');panel.open=expanded;
    panel.append(el('summary',null,'아이템 목록 · 4종'));
    const list=el('div','curse-rule-items');
    for(const [kind,item] of Object.entries(ITEMS)){
      const row=el('div','curse-rule-item');row.append(itemFace(kind),el('b',null,item.name),el('span','note',item.desc));list.append(row);
    }
    panel.append(list);if(onToggle)panel.addEventListener?.('toggle',()=>onToggle(panel.open));return panel;
  }
  function open(duel=false,targetId=null){
    const body=C.gameFrame('저주탄 룰렛');body.className+=' curse-gothic';
    const hero=el('div','hero curse-lobby-hero');hero.append(el('b',null,'저주탄 룰렛'),el('p',null,'유저 2~3인 · 전략 대결 · 생명력 3칸'));
    body.append(hero,catalog(true),rulePanel());
    const inner=el('div');body.append(inner);
    let stop=null;
    C.setCleanup(()=>stop?.());
    stop=C.roomLobby(inner,'curse',room=>{stop?.();play(room);},null,targetId);
  }
  function play(room){
    let catalogOpen=false, previousHp=null, previousAngle=null, previousTurnNo=null;
    const back=()=>{C.cleanup?.();C.setCleanup(null);open();};
    C.pvpRoom(room,{title:'저주탄 룰렛 · 유저 대결',back,
      render(box,r,act){
        box.className='curse-gothic';
        const c=r.curse;if(!c){box.append(el('div','empty','대결 준비 중…'));return;}
        const inPlay=r.status==='play',mine=r.turn===r.me&&!r.out.includes(r.me)&&inPlay;
        const opponents=r.players.filter(p=>p!==r.me);
        const hitPlayers=new Map();
        if(previousHp){
          for(const p of r.players){
            const loss=(previousHp[p]??c.hp[p])-c.hp[p];
            if(loss>0 && !(c.last?.type==='quit'&&c.last.who===p))hitPlayers.set(p,loss);
          }
          // A new hit is shown even if a heal between polls masked the net HP change.
          if(c.last?.type==='hit'&&c.turnNo!==previousTurnNo&&r.players.includes(c.last.target)){
            if(!hitPlayers.has(c.last.target))hitPlayers.set(c.last.target,1);
          }
        }
        previousHp={...c.hp};previousTurnNo=c.turnNo;
        function seat(p){
          const out=r.out.includes(p),turn=inPlay&&r.turn===p,person=el('div','curse-person'+(out?' out':'')+(turn?' turn':'')+(p===r.me?' me':''));
          const hp=el('div','curse-hp');hp.setAttribute('aria-label',`생명력 ${c.hp[p]}/3`);
          for(let i=0;i<3;i++)hp.append(el('span',i<c.hp[p]?'full':'','♥'));
          hp.append(el('small',null,`${c.hp[p]}/3`));
          const states=el('div','curse-person-state');states.append(el('span',null,out?'탈락':turn?'공격 차례':r.winners.includes(p)?'승리':'대기'),el('span',null,'아이템 '+c.itemCounts[p]+'개'+(c.shield[p]?' · ⛨ 방벽':'')));
          person.append(el('b',null,C.displayName(p)+(p===r.me?' (나)':'')),hp,states);
          if(hitPlayers.has(p)){
            const impact=el('span','curse-hit-effect');impact.setAttribute('aria-hidden','true');
            for(let i=0;i<6;i++)impact.append(el('i','curse-hit-drop'));
            impact.append(el('strong','curse-hit-number','−'+hitPlayers.get(p)+' HP'));
            person.append(impact);
          }
          return person;
        }
        const arena=el('div','curse-arena curse-table');
        const heading=el('div','curse-heading',inPlay?(mine?'내 차례예요':`${C.displayName(r.turn)} 님 차례`):'대결 종료');
        const meta=el('div','curse-table-meta');meta.append(el('span',null,`판돈 ${won(r.pot)}`),el('span',null,`내 배팅 ${won(r.bet)}`));
        if(inPlay){const tm=el('span','curse-time');tm.append('⏱ ',el('b','tm',''));meta.append(tm);}
        arena.append(meta);
        const roster=el('div','curse-roster curse-opponents');for(const p of opponents)roster.append(seat(p));arena.append(roster);
        const last=c.last,shown=last&&['hit','blocked','blank'].includes(last.type);
        const core=el('div','curse-core'+(shown?' '+last.type:''));
        const stage=el('div','curse-table-stage');
        const gun=el('div','curse-gun'),aim=el('div','curse-gun-pivot');
        // Sprite faces right at 0 degrees. Above: opponent(s); below: me.
        const desired=!inPlay?(previousAngle??-9):r.turn===r.me?90:opponents.length===1?-90:opponents[0]===r.turn?-132:-48;
        const from=previousAngle??desired;
        const to=(!inPlay?desired:from+(((desired-from+180)%360+360)%360-180));
        aim.setAttribute('style',`--curse-from:${from}deg;--curse-to:${to}deg`);
        if(Math.abs(to-from)>0.1)aim.className+=' turning';
        previousAngle=to;
        gun.setAttribute('role','img');gun.setAttribute('aria-label',inPlay?`권총이 ${C.displayName(r.turn)} 님 쪽을 향하고 있어요`:'대결 종료');
        if(hitPlayers.size)gun.className+=' recoil';
        aim.append(gun);stage.append(aim);
        stage.append(el('span','curse-turn-arrow',inPlay?(mine?'▼ 내 차례': '▲ '+C.displayName(r.turn)+' 차례'):''));
        if(hitPlayers.has(r.me)){
          const flash=el('div','curse-screen-hit');flash.setAttribute('aria-hidden','true');arena.append(flash);
        }
        const outcome=el('div','curse-outcome',shown?(last.type==='hit'?'저주탄 · 체력 −1':last.type==='blocked'?'방벽 발동 · 피해 없음':'공포탄 · 피해 없음'):'저주탄 룰렛');
        core.append(stage,outcome);
        const count=el('div','curse-count');count.append(el('span','curse-red',`✦ 저주탄 ${c.curseLeft}개`),el('span','curse-blank',`◇ 공포탄 ${c.blankLeft}개`),el('span',null,`${c.round}차 충전`));core.append(count);arena.append(core,heading);
        arena.append(seat(r.me));
        if(inPlay){
          if(c.peek!==null&&c.peek!==undefined&&mine){
            const peek=el('div','curse-private');peek.append(el('b',null,'나만 보는 감시석 결과'),el('strong',c.peek===1?'curse-red':'curse-blank',c.peek===1?'✦ 다음은 저주탄':'◇ 다음은 공포탄'));arena.append(peek);
          }
          if(!r.out.includes(r.me)){
            const inv=el('div','curse-inventory');inv.append(el('b',null,`내 아이템 ${c.items.length}/3`),el('span','note',mine?(c.used?'이번 턴 아이템 사용 완료':'카드를 눌러 사용 · 턴당 1개'):'내 차례에 사용 가능'));
            const list=el('div','curse-items');
            c.items.forEach((kind,i)=>{
              const item=ITEMS[kind];if(!item)return;
              const b=el('button','curse-item',null,()=>{C.sfx('card');act('gm_curse_item',{index:i,turnNo:c.turnNo});});
              b.setAttribute('aria-label',item.name+' 사용: '+item.desc);
              b.append(itemFace(kind),el('b',null,item.name),el('span','curse-card-desc',item.desc));
              b.disabled=!mine||c.used||(kind==='heal'&&c.hp[r.me]>=3)||(kind==='ward'&&c.shield[r.me])||(kind==='rotate'&&c.curseLeft+c.blankLeft<2);list.append(b);
            });
            for(let i=c.items.length;i<3;i++)list.append(el('div','curse-card-empty','빈 슬롯'));
            inv.append(list);arena.append(inv);
          }
        }
        box.append(arena);
        if(inPlay){
          if(mine){
            const panel=el('div','panel curse-actions');panel.append(el('b',null,'행동 선택'));
            for(const p of r.players.filter(p=>p!==r.me&&!r.out.includes(p))){
              panel.append(el('button','btn curse-attack',`${C.displayName(p)}에게 저주 발동`,()=>{C.sfx('card');act('gm_curse_act',{kind:'attack',target:p,turnNo:c.turnNo});}));
            }
            const self=el('button','btn curse-self-pass','나에게 저주 발동 · 턴 넘기기',()=>{C.sfx('card');act('gm_curse_act',{kind:'self',turnNo:c.turnNo});});
            panel.append(self,el('p','note curse-self-hint','공포탄: 피해 없음 · 저주탄: 내 체력 −1'));
            const guard=el('button','btn ghost small',c.guardUsed[r.me]?'방어권 사용 완료':'⛨ 방어하고 차례 넘기기 (1회)',()=>act('gm_curse_act',{kind:'guard',turnNo:c.turnNo}));
            guard.disabled=c.guardUsed[r.me]||c.shield[r.me];panel.append(guard);box.append(panel);
          }
        }else box.append(C.pvpResult(r));
        box.append(catalog(catalogOpen,open=>{catalogOpen=open;}));
        const history=el('details','panel curse-history');history.append(el('summary',null,'최근 대결 기록'));
        for(const line of c.history.slice().reverse())history.append(el('p','note',line));box.append(history);
        if(inPlay&&r.log)box.append(el('p','note curse-last',r.log));
        const nav=el('div','rowbtn curse-nav');
        if(inPlay&&!r.out.includes(r.me))nav.append(el('button','btn ghost small','포기하기',()=>{if(confirm('대결을 포기할까요? 배팅한 칩은 잃게 돼요.'))act('gm_quit');}));
        if(!inPlay||r.out.includes(r.me))nav.append(el('button','btn','방 목록으로',back));
        box.append(nav,rulePanel());
      }
    });
  }
  C.games.curse={id:'curse',name:'저주탄 룰렛',icon:'🔮',desc:'2~3인 · 아이템 전략 대결',tag:'유저',open};
})();
