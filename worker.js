// 라스베이거스 카지노 서버 (Cloudflare Workers + D1)
// 저장소는 D1 (바인딩 이름 DB), 마스터 비밀번호는 환경 변수 MASTER_PASSWORD (없으면 0000)
let ENV = {};
const enc = new TextEncoder(), dec = new TextDecoder();
const toHex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
const fromHex = h => Uint8Array.from((String(h).match(/../g) ?? []).map(x => parseInt(x, 16)));
const randomBytes = n => ({ toString: () => toHex(crypto.getRandomValues(new Uint8Array(n))) });
function randomInt(a, b) { // [a, b) 또는 [0, a)
  if (b === undefined) { b = a; a = 0; }
  const span = b - a, lim = Math.floor(2 ** 32 / span) * span;
  const u = new Uint32Array(1);
  do crypto.getRandomValues(u); while (u[0] >= lim);
  return a + (u[0] % span);
}
const sameText = (x, y) => { // 길이와 상관없이 같은 시간으로 비교
  const a = enc.encode(String(x)), b = enc.encode(String(y));
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
};
const pbkdf2 = async (pw, salt, bytes = 32) => {
  const k = await crypto.subtle.importKey('raw', enc.encode(String(pw)), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(String(salt)), iterations: 10000 }, k, bytes * 8));
};

// ───────── 저장소 (D1) ─────────
// kv: 계정·방·로그처럼 모양이 자유로운 기록 / wallet: 칩(원자적으로 더하고 빼야 해서 따로) / gstate: 진행 중인 판 / plays: 하루 횟수
// 주간 랭킹: 일요일 18:00 KST = 일요일 09:00 UTC.
// DB 시계 기준으로 최초 변경 직전에 스냅샷을 만들므로 Pages에 별도 예약 실행이 없어도
// 마감 이후 첫 칩 변경(지급/회수/게임 정산/신규 가입/탈퇴) 전의 순위가 보존된다.
const RANK_WEEK = 604800, RANK_EPOCH = 291600; // 1970-01-04 09:00 UTC (초)
const rankCutoffSQL = `(CAST((unixepoch('now') - ${RANK_EPOCH}) / ${RANK_WEEK} AS INTEGER) * ${RANK_WEEK} + ${RANK_EPOCH})`;
const captureRankingSQL = `INSERT OR IGNORE INTO ranking_weeks (cutoff)
  WITH RECURSIVE due(cutoff) AS (
    SELECT COALESCE((SELECT MAX(cutoff) + ${RANK_WEEK} FROM ranking_weeks),
      (SELECT CAST((activated_at - ${RANK_EPOCH} + ${RANK_WEEK} - 1) / ${RANK_WEEK} AS INTEGER) * ${RANK_WEEK} + ${RANK_EPOCH} FROM ranking_settings WHERE id = 1))
    UNION ALL SELECT cutoff + ${RANK_WEEK} FROM due WHERE cutoff + ${RANK_WEEK} <= ${rankCutoffSQL}
  ) SELECT cutoff FROM due WHERE cutoff <= ${rankCutoffSQL}`;
const ITEMS = {
  theme: { name:'테마 변경권', price:300 }, font: {name:'글꼴 변경권',price:300}, hide: {name:'내 랭킹 숨기기',price:100,hours:48},
  duel: {name:'1대1 야차권',price:500}, unlimited:{name:'24시간 카지노 이용권',price:500,hours:24}, boost:{name:'2배 이벤트권',price:300,hours:24}, rankcolor:{name:'이름 색상 변경권',price:200}, contract:{name:'노예 계약서',price:300}, invitation:{name:'게임 신청서',price:1}, cardextra:{name:'섯다+블랙잭 횟수 추가권',price:300}
};
const ITEM_KEYS = Object.keys(ITEMS).filter(k=>!['contract','invitation'].includes(k));
const GAME_LABELS={slot:'슬롯머신',bj:'블랙잭',sd:'섯다',rl:'룰렛',rr:'러시안 룰렛',yz:'야추',tile:'루미큐브',odd:'홀짝',horse:'경마',curse:'저주탄 룰렛'};
const awardChoiceSQL = `CASE (random() & 9223372036854775807) % ${ITEM_KEYS.length} ${ITEM_KEYS.map((k,i)=>`WHEN ${i} THEN '${k}'`).join(' ')} END`;
// 게임 내 가상 칩 대출, 실제 금융/신체 담보 거래와 무관.
const LOAN_STEP=15*3600e3, LOAN_TERM=30*3600e3, LOAN_MIN=100, LOAN_UNIT=1000;
const LOAN_BLOCK='대출금 연체 중에는 상점 구매와 유저 대결을 할 수 없어요. 대출금을 모두 갚아 주세요.';
let schemaReady = false;
async function ensureSchema() {
  if (schemaReady) return;
  const db = ENV.DB;
  if (!db) throw new Error('D1 바인딩 DB 가 없어요.');
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS wallet (uid TEXT PRIMARY KEY, name TEXT NOT NULL, chips INTEGER NOT NULL DEFAULT 0, streak INTEGER NOT NULL DEFAULT 0, last_day TEXT, joined INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS wallet_chips ON wallet (chips DESC)'),
    db.prepare('CREATE TABLE IF NOT EXISTS gstate (uid TEXT NOT NULL, game TEXT NOT NULL, ver INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (uid, game))'),
    db.prepare('CREATE TABLE IF NOT EXISTS plays (uid TEXT NOT NULL, day TEXT NOT NULL, game TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (uid, day, game))'),
    db.prepare('CREATE TABLE IF NOT EXISTS bj_start_requests (uid TEXT NOT NULL, request TEXT NOT NULL, round_id TEXT NOT NULL, bet INTEGER NOT NULL, data TEXT NOT NULL, result TEXT, at INTEGER NOT NULL, PRIMARY KEY(uid,request))'),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS bj_request_begin AFTER INSERT ON bj_start_requests BEGIN
      INSERT INTO gstate(uid,game,ver,data) VALUES(NEW.uid,'bj',1,NEW.data);
      UPDATE wallet SET chips=chips-NEW.bet WHERE uid=NEW.uid;
    END`),
    // 신규 딜러 판 생성 시에만 카운트와 섯다 차감을 같은 SQL 트랜잭션에서 처리.
    db.prepare(`CREATE TRIGGER IF NOT EXISTS dealer_round_quota AFTER INSERT ON gstate
      WHEN NEW.game IN ('bj','sd') AND json_extract(NEW.data,'$.quotaDay') IS NOT NULL BEGIN
      INSERT INTO plays(uid,day,game,n)
      SELECT NEW.uid,json_extract(NEW.data,'$.quotaDay'),NEW.game,1 WHERE json_extract(NEW.data,'$.quotaCount')=1
      ON CONFLICT(uid,day,game) DO UPDATE SET n=n+1;
      UPDATE wallet SET chips=chips-CAST(json_extract(NEW.data,'$.bet') AS INTEGER) WHERE uid=NEW.uid AND NEW.game='sd';
    END`),
    db.prepare('CREATE TABLE IF NOT EXISTS ranking_settings (id INTEGER PRIMARY KEY CHECK(id = 1), activated_at INTEGER NOT NULL)'),
    db.prepare("INSERT OR IGNORE INTO ranking_settings (id, activated_at) VALUES (1, unixepoch('now'))"),
    db.prepare('CREATE TABLE IF NOT EXISTS ranking_weeks (cutoff INTEGER PRIMARY KEY)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ranking_entries (cutoff INTEGER NOT NULL, place INTEGER NOT NULL, uid TEXT NOT NULL, name TEXT NOT NULL, chips INTEGER NOT NULL, joined INTEGER NOT NULL, PRIMARY KEY (cutoff, place))'),
    db.prepare('CREATE TABLE IF NOT EXISTS ranking_emojis (cutoff INTEGER NOT NULL, uid TEXT NOT NULL, joined INTEGER NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY(cutoff,uid,joined))'),
    db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS ranking_member ON ranking_entries (cutoff, uid, joined)'),
    db.prepare("CREATE TABLE IF NOT EXISTS ranking_awards (cutoff INTEGER PRIMARY KEY, uid TEXT NOT NULL, name TEXT NOT NULL, joined INTEGER NOT NULL, chips INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending_item', item TEXT)"),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS ranking_capture_week AFTER INSERT ON ranking_weeks BEGIN
      INSERT INTO ranking_entries (cutoff, place, uid, name, chips, joined)
      SELECT NEW.cutoff, ROW_NUMBER() OVER (ORDER BY chips DESC, joined ASC, uid ASC), uid, name, chips, joined FROM wallet;
      INSERT INTO ranking_awards (cutoff, uid, name, joined, chips)
      SELECT NEW.cutoff, uid, name, joined, chips FROM ranking_entries WHERE cutoff = NEW.cutoff AND place = 1;
    END`),
    db.prepare('CREATE TABLE IF NOT EXISTS item_inventory (id TEXT PRIMARY KEY, uid TEXT NOT NULL, kind TEXT NOT NULL, source TEXT NOT NULL, cost INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, used INTEGER, payload TEXT)'),
    db.prepare("CREATE TABLE IF NOT EXISTS master_item_grants (id TEXT PRIMARY KEY,uid TEXT NOT NULL,recipient TEXT NOT NULL,joined INTEGER NOT NULL,kind TEXT NOT NULL,label TEXT NOT NULL,amount INTEGER NOT NULL,random INTEGER NOT NULL,at INTEGER NOT NULL)"),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS master_item_grant_apply AFTER INSERT ON master_item_grants BEGIN
      INSERT INTO item_inventory(id,uid,kind,source,cost,created)
      SELECT 'master:'||NEW.id||':'||n,NEW.uid,NEW.kind,'master',0,NEW.at
      FROM (WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<NEW.amount) SELECT n FROM seq);
      INSERT INTO kv(k,v) VALUES('activity/'||printf('%013d',NEW.at)||'-gift-'||NEW.id,
        json_object('id',printf('%013d',NEW.at)||'-gift-'||NEW.id,'at',NEW.at,'user','마스터','action',CASE WHEN NEW.random=1 THEN '랜덤 아이템 증정' ELSE '아이템 지급' END,'target',NEW.recipient,
        'detail',json_object('아이템',NEW.label,'수량',NEW.amount)));
    END`),
    db.prepare('CREATE INDEX IF NOT EXISTS item_owner ON item_inventory (uid, used)'),
    db.prepare('CREATE TABLE IF NOT EXISTS item_effects (uid TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY(uid,kind))'),
    db.prepare('CREATE TABLE IF NOT EXISTS rank_name_colors (uid TEXT PRIMARY KEY, color TEXT NOT NULL)'),
    db.prepare('CREATE TABLE IF NOT EXISTS item_preferences (uid TEXT PRIMARY KEY, theme TEXT, font INTEGER)'),
    db.prepare('CREATE TABLE IF NOT EXISTS item_duels (id TEXT PRIMARY KEY, item_id TEXT UNIQUE NOT NULL, a TEXT NOT NULL, b TEXT NOT NULL, game TEXT NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE INDEX IF NOT EXISTS item_duels_a ON item_duels(a,done)'),
    db.prepare('CREATE INDEX IF NOT EXISTS item_duels_b ON item_duels(b,done)'),
    db.prepare("CREATE TABLE IF NOT EXISTS item_requests (id TEXT PRIMARY KEY,item_id TEXT UNIQUE NOT NULL,kind TEXT NOT NULL,a TEXT NOT NULL,b TEXT NOT NULL,game TEXT,bet INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,expires INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'pending',responded INTEGER,room_state TEXT)"),
    db.prepare('CREATE INDEX IF NOT EXISTS item_requests_a ON item_requests(a,status,expires)'),
    db.prepare('CREATE INDEX IF NOT EXISTS item_requests_b ON item_requests(b,status,expires)'),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS item_request_send AFTER INSERT ON item_requests BEGIN
      UPDATE item_inventory SET used=NEW.created WHERE id=NEW.item_id AND used IS NULL;
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS item_invitation_room AFTER UPDATE OF status ON item_requests WHEN OLD.status='pending' AND NEW.status='accepted' AND NEW.kind='invitation' BEGIN
      UPDATE wallet SET chips=chips-NEW.bet WHERE uid IN (NEW.a,NEW.b);
      INSERT INTO kv(k,v) VALUES('gm/'||NEW.id||'/s/000000',NEW.room_state);
      INSERT INTO kv(k,v) VALUES('gmof/'||NEW.a||'/'||NEW.id,'1');
      INSERT INTO kv(k,v) VALUES('gmof/'||NEW.b||'/'||NEW.id,'1');
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS item_purchase AFTER INSERT ON item_inventory WHEN NEW.source='purchase' BEGIN
      UPDATE wallet SET chips=chips-NEW.cost WHERE uid=NEW.uid;
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS item_use_effect AFTER UPDATE OF used ON item_inventory WHEN OLD.used IS NULL AND NEW.used IS NOT NULL BEGIN
      INSERT INTO item_effects(uid,kind,expires) SELECT NEW.uid,NEW.kind,NEW.used + CASE WHEN NEW.kind='hide' THEN 172800000 ELSE 86400000 END WHERE NEW.kind IN ('hide','unlimited','boost')
      ON CONFLICT(uid,kind) DO UPDATE SET expires=MAX(item_effects.expires,NEW.used)+CASE WHEN NEW.kind='hide' THEN 172800000 ELSE 86400000 END;
      INSERT INTO item_preferences(uid,theme) SELECT NEW.uid,NEW.payload WHERE NEW.kind='theme' ON CONFLICT(uid) DO UPDATE SET theme=excluded.theme;
      INSERT INTO item_preferences(uid,font) SELECT NEW.uid,CAST(NEW.payload AS INTEGER) WHERE NEW.kind='font' ON CONFLICT(uid) DO UPDATE SET font=excluded.font;
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS rank_name_color_use AFTER UPDATE OF used ON item_inventory WHEN OLD.used IS NULL AND NEW.used IS NOT NULL AND NEW.kind='rankcolor' BEGIN
      INSERT INTO rank_name_colors(uid,color) VALUES(NEW.uid,NEW.payload) ON CONFLICT(uid) DO UPDATE SET color=excluded.color;
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS item_award_grant AFTER UPDATE OF status ON ranking_awards WHEN OLD.status='pending_item' AND NEW.status='granted' BEGIN
      INSERT OR IGNORE INTO item_inventory(id,uid,kind,source,cost,created) VALUES('weekly:'||NEW.cutoff,NEW.uid,NEW.item,'weekly',0,NEW.cutoff*1000);
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS item_duel_create AFTER INSERT ON item_duels BEGIN
      UPDATE item_inventory SET used=NEW.at WHERE id=NEW.item_id AND used IS NULL;
      UPDATE wallet SET chips=chips-200 WHERE uid IN (NEW.a,NEW.b);
      INSERT INTO kv(k,v) VALUES('gm/'||NEW.id||'/s/000000',NEW.state);
      INSERT INTO kv(k,v) VALUES('gmof/'||NEW.a||'/'||NEW.id,'1');
      INSERT INTO kv(k,v) VALUES('gmof/'||NEW.b||'/'||NEW.id,'1');
    END`),
    db.prepare("CREATE TABLE IF NOT EXISTS game_history (id TEXT PRIMARY KEY, uid TEXT NOT NULL, game TEXT NOT NULL, mode TEXT NOT NULL, bet INTEGER NOT NULL, payout INTEGER, result TEXT NOT NULL, at INTEGER NOT NULL, counted INTEGER NOT NULL DEFAULT 1)"),
    db.prepare('CREATE INDEX IF NOT EXISTS game_history_owner ON game_history(uid,at DESC,id DESC)'),
    db.prepare('CREATE INDEX IF NOT EXISTS game_history_week ON game_history(counted,at,uid,game)'),
    db.prepare("CREATE INDEX IF NOT EXISTS game_history_pvp_recent ON game_history(at DESC,id DESC) WHERE mode IN ('pvp','duel')"),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS history_solo_pay AFTER INSERT ON game_history WHEN NEW.mode IN ('dealer','solo') AND NEW.payout IS NOT NULL BEGIN
      UPDATE wallet SET chips=chips+NEW.payout WHERE uid=NEW.uid;
    END`),
    db.prepare('CREATE TABLE IF NOT EXISTS slot_rounds (id TEXT PRIMARY KEY,uid TEXT NOT NULL,request TEXT NOT NULL,bet INTEGER NOT NULL,reels TEXT NOT NULL,mult INTEGER NOT NULL,boost INTEGER NOT NULL,payout INTEGER NOT NULL,at INTEGER NOT NULL,UNIQUE(uid,request))'),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS slot_round_settle AFTER INSERT ON slot_rounds BEGIN
      UPDATE wallet SET chips=chips-NEW.bet WHERE uid=NEW.uid;
      INSERT INTO game_history(id,uid,game,mode,bet,payout,result,at,counted)
      VALUES('slot:'||NEW.id,NEW.uid,'slot','solo',NEW.bet,NEW.payout,CASE WHEN NEW.payout>NEW.bet THEN 'win' WHEN NEW.payout=NEW.bet THEN 'tie' ELSE 'lose' END,NEW.at,1);
    END`),
    db.prepare("CREATE TABLE IF NOT EXISTS odd_rounds (id TEXT PRIMARY KEY, uid TEXT NOT NULL, request TEXT NOT NULL, bet INTEGER NOT NULL, d1 INTEGER NOT NULL, d2 INTEGER NOT NULL, boost INTEGER NOT NULL, created INTEGER NOT NULL, choice TEXT, payout INTEGER, finished INTEGER, UNIQUE(uid,request))"),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS odd_active ON odd_rounds(uid) WHERE choice IS NULL"),
    db.prepare("CREATE INDEX IF NOT EXISTS odd_owner ON odd_rounds(uid,created DESC)"),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS odd_start_debit AFTER INSERT ON odd_rounds BEGIN
      UPDATE wallet SET chips=chips-NEW.bet WHERE uid=NEW.uid;
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS odd_finish_history AFTER UPDATE OF choice ON odd_rounds WHEN OLD.choice IS NULL AND NEW.choice IS NOT NULL BEGIN
      INSERT INTO game_history(id,uid,game,mode,bet,payout,result,at,counted)
      VALUES('odd:'||NEW.id,NEW.uid,'odd','dealer',NEW.bet,NEW.payout,CASE WHEN NEW.choice=CASE WHEN (NEW.d1+NEW.d2)%2=0 THEN 'even' ELSE 'odd' END THEN 'win' ELSE 'lose' END,NEW.finished,1);
    END`),
    db.prepare("CREATE TABLE IF NOT EXISTS horse_rounds (id TEXT PRIMARY KEY, uid TEXT NOT NULL, request TEXT NOT NULL, bet INTEGER NOT NULL, horse INTEGER NOT NULL, finish_order TEXT NOT NULL, boost INTEGER NOT NULL, payout INTEGER NOT NULL, at INTEGER NOT NULL, UNIQUE(uid,request))"),
    db.prepare("CREATE INDEX IF NOT EXISTS horse_owner ON horse_rounds(uid,at DESC)"),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS horse_round_settle AFTER INSERT ON horse_rounds BEGIN
      UPDATE wallet SET chips=chips-NEW.bet WHERE uid=NEW.uid;
      INSERT INTO game_history(id,uid,game,mode,bet,payout,result,at,counted)
      VALUES('horse:'||NEW.id,NEW.uid,'horse','dealer',NEW.bet,NEW.payout,CASE WHEN NEW.horse=json_extract(NEW.finish_order,'$[0]') THEN 'win' ELSE 'lose' END,NEW.at,1);
    END`),
    db.prepare("CREATE TABLE IF NOT EXISTS horse_multi_rounds (id TEXT PRIMARY KEY, uid TEXT NOT NULL, request TEXT NOT NULL, bet INTEGER NOT NULL, bets TEXT NOT NULL, finish_order TEXT NOT NULL, boost INTEGER NOT NULL, payout INTEGER NOT NULL, at INTEGER NOT NULL, UNIQUE(uid,request))"),
    db.prepare("CREATE INDEX IF NOT EXISTS horse_multi_owner ON horse_multi_rounds(uid,at DESC)"),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS horse_multi_settle AFTER INSERT ON horse_multi_rounds BEGIN
      UPDATE wallet SET chips=chips-NEW.bet WHERE uid=NEW.uid;
      INSERT INTO game_history(id,uid,game,mode,bet,payout,result,at,counted)
      VALUES('horse2:'||NEW.id,NEW.uid,'horse','dealer',NEW.bet,NEW.payout,CASE WHEN NEW.payout>NEW.bet THEN 'win' WHEN NEW.payout=NEW.bet THEN 'tie' ELSE 'lose' END,NEW.at,1);
    END`),
    db.prepare(`CREATE TABLE IF NOT EXISTS game_item_settlements (k TEXT PRIMARY KEY, uid TEXT NOT NULL, payout INTEGER NOT NULL)`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS game_item_settle AFTER INSERT ON game_item_settlements BEGIN UPDATE wallet SET chips=chips+NEW.payout WHERE uid=NEW.uid; END`),
    db.prepare('CREATE TABLE IF NOT EXISTS loan_profile (uid TEXT PRIMARY KEY, normal_count INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE TABLE IF NOT EXISTS loans (id TEXT PRIMARY KEY, uid TEXT NOT NULL, amount INTEGER NOT NULL, principal_left INTEGER NOT NULL, interest_left INTEGER NOT NULL DEFAULT 0, ticks INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL, due INTEGER NOT NULL, closed_at INTEGER, paid INTEGER NOT NULL DEFAULT 0)'),
    db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS loans_one_open ON loans(uid) WHERE closed_at IS NULL'),
    db.prepare('CREATE INDEX IF NOT EXISTS loans_owner ON loans(uid,opened DESC)'),
    db.prepare('CREATE TABLE IF NOT EXISTS loan_payments (id TEXT PRIMARY KEY, loan_id TEXT NOT NULL, uid TEXT NOT NULL, amount INTEGER NOT NULL, at INTEGER NOT NULL)'),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS loan_issue AFTER INSERT ON loans BEGIN
      UPDATE wallet SET chips=chips+NEW.amount WHERE uid=NEW.uid;
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS loan_close_grade AFTER UPDATE OF closed_at ON loans WHEN OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND NEW.closed_at<NEW.due BEGIN
      INSERT INTO loan_profile(uid,normal_count) VALUES(NEW.uid,1) ON CONFLICT(uid) DO UPDATE SET normal_count=normal_count+1;
    END`),
    db.prepare(`CREATE TRIGGER IF NOT EXISTS loan_repay AFTER INSERT ON loan_payments BEGIN
      UPDATE wallet SET chips=chips-NEW.amount WHERE uid=NEW.uid;
      UPDATE loans SET principal_left=MAX(0,principal_left-MAX(0,NEW.amount*1000-interest_left)),
        interest_left=MAX(0,interest_left-NEW.amount*1000),paid=paid+NEW.amount,
        closed_at=CASE WHEN NEW.amount*1000>=principal_left+interest_left THEN NEW.at ELSE NULL END
      WHERE id=NEW.loan_id AND uid=NEW.uid AND closed_at IS NULL;
    END`),
    ...['INSERT', 'UPDATE OF chips, name, uid, joined', 'DELETE'].map((event, i) =>
      db.prepare(`CREATE TRIGGER IF NOT EXISTS ranking_before_wallet_${i} BEFORE ${event} ON wallet BEGIN ${captureRankingSQL}; END`)),
  ]);
  schemaReady = true;
}

// D1 위에 얹은 작은 저장소 (키 → JSON)
function getStore() {
  const db = ENV.DB;
  return {
    async get(k) { const r = await db.prepare('SELECT v FROM kv WHERE k = ?').bind(k).first(); return r ? JSON.parse(r.v) : null; },
    async setJSON(k, v, o = {}) {
      const s = JSON.stringify(v);
      if (o.onlyIfNew) { const r = await db.prepare('INSERT OR IGNORE INTO kv (k, v) VALUES (?, ?)').bind(k, s).run(); return { modified: (r.meta?.changes ?? 0) > 0 }; }
      await db.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, s).run();
      return { modified: true };
    },
    async delete(k) { await db.prepare('DELETE FROM kv WHERE k = ?').bind(k).run(); },
    async list({ prefix = '' } = {}) {
      const r = await db.prepare('SELECT k FROM kv WHERE k >= ? AND k < ? ORDER BY k').bind(prefix, prefix + '\u{10ffff}').all();
      return { blobs: (r.results ?? []).map(x => ({ key: x.k })) };
    },
  };
}

const reply = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (error, status = 400) => reply({ error }, status);
const changed = r => (r?.meta?.changes ?? 0) > 0;

// 서버 시각 기준 한국 자정. 활동 기록만 물리적으로 삭제하고 정산/게임 왕 원본은 보존한다.
const logDayWindow=(now=Date.now())=>{const offset=9*3600e3,day=86400e3,start=Math.floor((now+offset)/day)*day-offset;return {now,dayStart:start,nextResetAt:start+day};};
const logKeyAt=ms=>'activity/'+String(ms).padStart(13,'0');
let lastActivityPrune=null;
async function pruneActivityLogs(){
  const {dayStart}=logDayWindow();if(lastActivityPrune===dayStart)return;
  try{await ENV.DB.prepare('DELETE FROM kv WHERE k>=? AND k<?').bind('activity/',logKeyAt(dayStart)).run();lastActivityPrune=dayStart;}catch(e){console.error('daily activity cleanup failed',e);}
}
// 관리자 활동 로그 (비밀번호·세션 토큰은 저장하지 않음)
async function logAct(entry) {
  try {
    const at = Date.now();
    const id = `${String(at).padStart(13, '0')}-${toHex(crypto.getRandomValues(new Uint8Array(5)))}`;
    await ENV.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?)').bind(`activity/${id}`, JSON.stringify({ id, at, ...entry })).run();
    if (Math.random() < 0.01) // 정리는 가끔만: 매번 하면 읽는 행이 너무 많아져 D1 무료 한도를 넘음
      await ENV.DB.prepare("DELETE FROM kv WHERE k IN (SELECT k FROM kv WHERE k >= ? AND k < ? ORDER BY k DESC LIMIT -1 OFFSET 2000)").bind('activity/', 'activity0').run();
  } catch (e) { console.error('activity log failed', e); }
}

const clean = v => String(v ?? '').normalize('NFC').trim().slice(0, 12);
const key = name => toHex(enc.encode(name));
const hash = async (pw, salt) => toHex(await pbkdf2(pw, salt));
// 마스터가 탈퇴시키거나 이름을 바꾼 기록: gone/<이름> = [{ at, born(가입 시각 = 계정 구분), to(새 이름) }]
//  born 이나 since 이후의 기록을 따라가서, 지금 어떤 이름이 됐는지 알려줌
async function departed(read, name, born, since) {
  let cur = name, b = born, t = since, moved = false;
  for (let i = 0; i < 20; i++) {
    const e = ((await read(`gone/${key(cur)}`)) ?? []).find(e => e.at >= t && (!b || e.born === b));
    if (!e) break;
    if (!e.to) return { removed: true };
    moved = true; cur = e.to; b = e.born; t = e.at + 1;
  }
  return moved ? { name: cur, born: b } : null;
}
// 마스터가 비밀번호를 확인할 수 있도록, 비밀번호의 암호화한 사본을 따로 둠 (키: 환경 변수 PASSWORD_KEY, 없으면 MASTER_PASSWORD, 그것도 없으면 기본값)
const pwKey = async () => crypto.subtle.importKey('raw', await pbkdf2(ENV.PASSWORD_KEY || ENV.MASTER_PASSWORD || '0000', 'casino-pw'), 'AES-GCM', false, ['encrypt', 'decrypt']);
async function lock(pw) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await pwKey(), enc.encode(String(pw))));
  return [toHex(iv), toHex(body)].join('.');
}
async function unlock(box) {
  try {
    const [iv, body] = String(box).split('.').map(fromHex);
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await pwKey(), body));
  } catch { return null; }
}
async function newToken(store, name, born) {
  const token = randomBytes(24).toString('hex');
  await store.setJSON(`token/${token}`, { name, born, at: Date.now() });
  return token;
}

// ───────── 칩 ─────────
const START_CHIPS = 1000;                       // 처음 가입(승인)했을 때 받는 칩
const DAILY = [10, 20, 30, 40, 50, 60, 70, 80, 90, 150]; // 출석 보상: 1~10일차 (10일차 뒤에는 다시 1일차)
const MAX_BET = 200;                            // 모든 카지노 게임은 한 판에 200칩까지
const okBet = b => Number.isInteger(b) && b >= 1 && b <= MAX_BET;
const kstDay = (off = 0) => new Date(Date.now() + 9 * 3600e3 + off * 86400e3).toISOString().slice(0, 10).replace(/-/g, '');

async function ensureWallet(uid, name) {
  await ENV.DB.prepare('INSERT OR IGNORE INTO wallet (uid, name, chips, streak, last_day, joined, seen) VALUES (?, ?, ?, 0, NULL, ?, ?)')
    .bind(uid, name, START_CHIPS, Date.now(), Date.now()).run();
}
const getWallet = uid => ENV.DB.prepare('SELECT * FROM wallet WHERE uid = ?').bind(uid).first();
async function debit(uid, n) { // 칩이 충분할 때만 뺌
  return changed(await ENV.DB.prepare('UPDATE wallet SET chips = chips - ?1 WHERE uid = ?2 AND chips >= ?1').bind(n, uid).run());
}
async function credit(uid, n) { if (n > 0) await ENV.DB.prepare('UPDATE wallet SET chips = chips + ? WHERE uid = ?').bind(n, uid).run(); }
const chipsOf = async uid => (await getWallet(uid))?.chips ?? 0;

// 공개 여부는 브라우저가 아닌 서버의 한국 시각으로만 판단한다.
function rankingSchedule(now = Date.now()) {
  const local = new Date(now + 9 * 3600e3), day = local.getUTCDay();
  const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - 9 * 3600e3;
  const hidden = day === 5 || day === 6 || (day === 0 && local.getUTCHours() < 18);
  const latestCutoff = (Math.floor((Math.floor(now / 1000) - RANK_EPOCH) / RANK_WEEK) * RANK_WEEK + RANK_EPOCH);
  const opensAt = (latestCutoff + RANK_WEEK) * 1000;
  const nextChangeAt = hidden ? opensAt : midnight + ((5 - day + 7) % 7) * 86400e3;
  return { now, hidden, opensAt, nextChangeAt, latestCutoff };
}
const syncRanking = async () => {
  await ENV.DB.prepare(captureRankingSQL).run();
  await ENV.DB.prepare(`UPDATE ranking_awards SET item=${awardChoiceSQL},status='granted' WHERE status='pending_item' AND EXISTS(SELECT 1 FROM wallet WHERE wallet.uid=ranking_awards.uid AND wallet.joined=ranking_awards.joined)`).run();
};
const effectsOf = async uid => Object.fromEntries(((await ENV.DB.prepare('SELECT kind,expires FROM item_effects WHERE uid=? AND expires>?').bind(uid,Date.now()).all()).results??[]).map(r=>[r.kind,r.expires]));
const hasEffect = async (uid,kind) => !!(await ENV.DB.prepare('SELECT 1 AS ok FROM item_effects WHERE uid=? AND kind=? AND expires>?').bind(uid,kind,Date.now()).first());
// 카지노 운영 시간은 서버 시계의 한국 시간 기준. 이미 시작된 판의 진행/정산은 허용.
const HOURS_CLOSED = '카지노 영업시간은 화·수·목 24시간, 나머지 요일은 오전 8시까지 및 오후 5시부터예요. 영업시간 외에는 24시간 카지노 이용권이 필요해요.';
const HOURS_PVP = '영업시간 외 유저 대결은 참가자 모두 24시간 카지노 이용권이 필요해요.';
const casinoOpenAt = now => {
  const kst=new Date(now+9*3600e3),hour=kst.getUTCHours(),weekday=kst.getUTCDay();
  return (weekday>=2&&weekday<=4)||hour>=17||hour<8;
};
const casinoSchedule = (now=Date.now(),unlimitedUntil=0) => {
  const kst=new Date(now+9*3600e3),weekday=kst.getUTCDay();
  const fullDay=weekday>=2&&weekday<=4,open=casinoOpenAt(now);
  const day=Math.floor((now+9*3600e3)/86400e3)*86400e3-9*3600e3;
  let nextChangeAt=null;
  // 08:00, 17:00 중 실제로 영업 상태가 전환되는 다음 시각을 찾는다.
  scan: for(let d=0;d<=7;d++){
    for(const h of [8,17]){
      const t=day+d*86400e3+h*3600e3;
      if(t>now&&casinoOpenAt(t)!==open){nextChangeAt=t;break scan;}
    }
  }
  return {now,open,fullDay,allowed:open||unlimitedUntil>now,unlimitedUntil,nextChangeAt};
};
const canStartGame = async uid => casinoSchedule().open || await hasEffect(uid,'unlimited');
const canStartTogether = async names => casinoSchedule().open || (await Promise.all(names.map(n=>hasEffect(key(n),'unlimited')))).every(Boolean);
const NEW_GAME_ACTIONS = new Set(['slot_spin','bj_start','sd_start','rl_spin','rd_start','yzs_start','odd_start','horse_race','gm_create']);

const preferencesOf = async uid => {const r=await ENV.DB.prepare('SELECT theme,font FROM item_preferences WHERE uid=?').bind(uid).first();const c=await ENV.DB.prepare('SELECT color FROM rank_name_colors WHERE uid=?').bind(uid).first();return {theme:r?.theme?JSON.parse(r.theme):null,font:r?.font??null,rankColor:c?.color??null};};
function eventPayout(bet,payout,boost) {return !boost || payout===bet ? payout : payout>bet ? payout*2 : payout+Math.floor((bet-payout)/2);}
const paidOnce = async (k,uid,payout,meta=null) => {
  const db=ENV.DB;
  const pay=db.prepare('INSERT OR IGNORE INTO game_item_settlements(k,uid,payout) VALUES(?,?,?)').bind(k,uid,payout);
  if(!meta)return changed(await pay.run());
  const [r]=await db.batch([pay,
    db.prepare(`INSERT INTO game_history(id,uid,game,mode,bet,payout,result,at,counted)
      SELECT ?,?,?,?,?,s.payout,?,?,? FROM game_item_settlements s WHERE s.k=? AND s.uid=?
      ON CONFLICT(id) DO UPDATE SET payout=excluded.payout`).bind(k,uid,meta.game,meta.mode,meta.bet,meta.result,meta.at,meta.counted,k,uid)]);
  return changed(r);
};
const soloID=()=> 'solo:'+randomBytes(12).toString('hex');
const gameResult=(bet,payout)=>payout>bet?'win':payout===bet?'tie':'lose';
// A solo result and its chip credit are written in one transaction (history trigger).
async function soloHistory(uid,game,bet,payout,result=gameResult(bet,payout),cur=null,stateGame=game,counted=1){
  const db=ENV.DB,id=soloID(),mode=game==='slot'||game==='rl'||game==='yz'?'solo':'dealer',at=Date.now();
  if(!cur){
    return changed(await db.prepare('INSERT INTO game_history(id,uid,game,mode,bet,payout,result,at,counted) VALUES(?,?,?,?,?,?,?,?,?)').bind(id,uid,game,mode,bet,payout,result,at,counted).run());
  }
  const [logged,ended]=await db.batch([
    db.prepare('INSERT INTO game_history(id,uid,game,mode,bet,payout,result,at,counted) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM gstate WHERE uid=? AND game=? AND ver=? AND data=?) AND EXISTS(SELECT 1 FROM wallet WHERE uid=?)').bind(id,uid,game,mode,bet,payout,result,at,counted,uid,stateGame,cur.ver,cur.raw,uid),
    db.prepare('DELETE FROM gstate WHERE uid=? AND game=? AND ver=? AND data=? AND EXISTS(SELECT 1 FROM game_history WHERE id=?)').bind(uid,stateGame,cur.ver,cur.raw,id)
  ]);
  return changed(logged)&&changed(ended);
}
const roomMeta=(s,name,leftEarly=false)=>({game:s.game,mode:s.forced?'duel':'pvp',bet:s.bet,result:leftEarly||s.status==='cancel'?'cancel':s.winners.includes(name)?(s.winners.length>1&&s.game!=='horse'?'tie':'win'):'lose',at:s.finishedAt??Date.now(),counted:!leftEarly&&s.status==='done'&&s.played===true?1:0});
async function logRoomResults(id,s){
  if(!s.finishedAt||!['done','cancel'].includes(s.status))return;
  const db=ENV.DB;
  const rows=s.players.map(name=>{const uid=key(name),meta=roomMeta(s,name);return db.prepare('INSERT OR IGNORE INTO game_history(id,uid,game,mode,bet,result,at,counted) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=?)').bind(`gm/${id}/paid/${uid}`,uid,meta.game,meta.mode,meta.bet,meta.result,meta.at,meta.counted,uid)});
  if(rows.length)await db.batch(rows);
}

const pendingDuels = async uid => (await ENV.DB.prepare("SELECT id,game,json_extract(state,'$.players[0]') AS challenger,json_extract(state,'$.players[1]') AS opponent,at FROM item_duels WHERE done=0 AND (a=? OR b=?) ORDER BY at").bind(uid,uid).all()).results??[];
// 이자는 정수 밀리칩으로 계산/저장. 미상환 원금의 1.2%를 15시간마다 추가하고 이자에 이자를 붙이지 않음.
const loanOverdue = async (uid,now=Date.now()) => !!(await ENV.DB.prepare('SELECT 1 AS overdue FROM loans WHERE uid=? AND closed_at IS NULL AND due<=?').bind(uid,now).first());
const anyLoanOverdue = async (names) => (await Promise.all(names.map(name=>loanOverdue(key(name))))).some(Boolean);
async function loanSync(uid,now=Date.now()){
  await ENV.DB.prepare(`UPDATE loans SET interest_left=interest_left+CAST((principal_left*12+999)/1000 AS INTEGER)*(CAST((?1-opened)/${LOAN_STEP} AS INTEGER)-ticks),
     ticks=CAST((?1-opened)/${LOAN_STEP} AS INTEGER) WHERE uid=?2 AND closed_at IS NULL AND CAST((?1-opened)/${LOAN_STEP} AS INTEGER)>ticks`).bind(now,uid).run();
}
const loanLimit=count=>Math.min(2000,500+Math.floor(count/3)*500);
async function loanState(uid,now=Date.now()){
  await loanSync(uid,now);
  const [w,p,l,last]=await Promise.all([
    getWallet(uid),
    ENV.DB.prepare('SELECT normal_count FROM loan_profile WHERE uid=?').bind(uid).first(),
    ENV.DB.prepare('SELECT * FROM loans WHERE uid=? AND closed_at IS NULL').bind(uid).first(),
    ENV.DB.prepare('SELECT closed_at,due,amount FROM loans WHERE uid=? AND closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 1').bind(uid).first()
  ]);
  const count=p?.normal_count??0,limit=loanLimit(count);
  return {now,balance:w?.chips??0,normalCount:count,grade:Math.min(4,1+Math.floor(count/3)),limit,min:LOAN_MIN,eligible:!!w&&w.chips<100&&!l,overdue:!!l&&now>=l.due,
    active:l?{id:l.id,amount:l.amount,principal:l.principal_left/LOAN_UNIT,interest:l.interest_left/LOAN_UNIT,dueAmount:Math.ceil((l.principal_left+l.interest_left)/LOAN_UNIT),opened:l.opened,due:l.due,nextInterest:l.opened+(l.ticks+1)*LOAN_STEP,ticks:l.ticks,paid:l.paid}:null,
    previous:last?{at:last.closed_at,onTime:last.closed_at<last.due,amount:last.amount}:null};
}
async function loanReply(uid,extra={}){const loanStatus=await loanState(uid);return reply({loanStatus,chips:loanStatus.balance,...extra});}
async function loanAction(q,mine){
  const db=ENV.DB,now=Date.now(),requestId=String(q.id??'');
  if(q.do==='loan_status')return loanReply(mine);
  if(!/^[a-z0-9]{8,40}$/.test(requestId))return fail('요청이 올바르지 않아요.');
  const rid=mine+':'+requestId;
  if(q.do==='loan_apply'){
    const amount=Number(q.amount);
    if(!Number.isInteger(amount)||amount<LOAN_MIN||amount>2000)return fail('대출금은 100칩 이상이어야 해요.');
    await db.prepare(`INSERT OR IGNORE INTO loans(id,uid,amount,principal_left,opened,due)
      SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips<100)
      AND NOT EXISTS(SELECT 1 FROM loans WHERE uid=? AND closed_at IS NULL)
      AND ?<=MIN(2000,500+500*CAST(COALESCE((SELECT normal_count FROM loan_profile WHERE uid=?),0)/3 AS INTEGER))`)
      .bind(rid,mine,amount,amount*LOAN_UNIT,now,now+LOAN_TERM,mine,mine,amount,mine).run();
    const issued=await db.prepare('SELECT amount FROM loans WHERE id=? AND uid=?').bind(rid,mine).first();
    if(!issued||issued.amount!==amount)return fail('잔액 100칩 미만, 미상환 대출 없음, 등급별 한도를 확인해 주세요.');
    return loanReply(mine,{message:'대출 승인 · 담보: 신체의 일부'});
  }
  if(q.do==='loan_pay'){
    await loanSync(mine,now);
    const loan=await db.prepare('SELECT * FROM loans WHERE uid=? AND closed_at IS NULL').bind(mine).first();
    const existing=await db.prepare('SELECT loan_id,amount FROM loan_payments WHERE id=? AND uid=?').bind(rid,mine).first();
    if(existing){const paid=await db.prepare('SELECT closed_at,due FROM loans WHERE id=?').bind(existing.loan_id).first();return loanReply(mine,{message:paid?.closed_at?'신체의 일부를 돌려받았습니다.':'부분 상환을 완료했어요.',paid:existing.amount});}
    if(!loan)return fail('상환할 대출금이 없어요.');
    if(q.loanId!==loan.id)return fail('대출 정보를 다시 확인해 주세요.');
    const due=Math.ceil((loan.principal_left+loan.interest_left)/LOAN_UNIT),amount=q.full===true?due:Number(q.amount);
    if(!Number.isInteger(amount)||amount<1||amount>due)return fail('상환 금액을 확인해 주세요.');
    const saved=await db.prepare(`INSERT OR IGNORE INTO loan_payments(id,loan_id,uid,amount,at)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=?)
      AND EXISTS(SELECT 1 FROM loans WHERE id=? AND uid=? AND closed_at IS NULL AND ?<=CAST((principal_left+interest_left+999)/1000 AS INTEGER) AND (?=0 OR ?=CAST((principal_left+interest_left+999)/1000 AS INTEGER)))`)
      .bind(rid,loan.id,mine,amount,now,mine,amount,loan.id,mine,amount,q.full===true?1:0,amount).run();
    if(!changed(saved)){const again=await db.prepare('SELECT loan_id,amount FROM loan_payments WHERE id=? AND uid=?').bind(rid,mine).first();if(!again)return fail('칩 부족 또는 상환 금액 변경. 다시 확인해 주세요.');}
    const end=await db.prepare('SELECT closed_at,due FROM loans WHERE id=?').bind(loan.id).first();
    return loanReply(mine,{paid:amount,completed:!!end?.closed_at,message:end?.closed_at?'신체의 일부를 돌려받았습니다.':'부분 상환을 완료했어요.',onTime:!!end?.closed_at&&end.closed_at<end.due});
  }
  return fail('알 수 없는 대출 요청이에요.');
}
// 원금 반환/패배 시 일부 돌려받는 금액은 보호, 승리 총 지급액과 보상에만 30% 차감.
const loanReward = async (uid,amount) => amount>0&&await loanOverdue(uid)?Math.floor(amount*7/10):amount;
const loanWinPayout = async (uid,bet,payout) => payout>bet?loanReward(uid,payout):payout;
const REQUEST_GAMES=new Set(['bj','sd','rr','yz','curse','horse']);
const REQUEST_DAY=86400000;
async function requestsOf(uid,now=Date.now()){
  const rows=await ENV.DB.prepare(`SELECT r.id,r.kind,r.status,r.game,r.bet,r.created,r.expires,r.responded,a.name AS sender,b.name AS recipient,
    CASE WHEN r.a=? THEN 'out' ELSE 'in' END AS direction
    FROM item_requests r JOIN wallet a ON a.uid=r.a JOIN wallet b ON b.uid=r.b
    WHERE (r.a=? OR r.b=?) AND ((r.status='pending' AND r.expires>?) OR (r.kind='contract' AND r.status='accepted' AND r.expires>?) OR (r.kind='invitation' AND r.status='accepted' AND EXISTS(SELECT 1 FROM kv WHERE k='gmof/'||?||'/'||r.id)))
    ORDER BY r.created DESC LIMIT 50`).bind(uid,uid,uid,now,now,uid).all();
  return rows.results??[];
}
async function contractOwner(name,now=Date.now()){
  const r=await ENV.DB.prepare("SELECT a.name FROM item_requests r JOIN wallet a ON a.uid=r.a WHERE r.b=? AND r.kind='contract' AND r.status='accepted' AND r.expires>? ORDER BY r.responded DESC LIMIT 1").bind(key(name),now).first();
  return r?.name??null;
}
async function contractRows(rows,now){return Promise.all(rows.map(async r=>({...r,contractOwner:await contractOwner(r.name,now)})));}
async function requestAction(q,me,mine,read){
  const db=ENV.DB,now=Date.now(),id=String(q.id??'');
  const r=await db.prepare('SELECT * FROM item_requests WHERE id=? AND (a=? OR b=?)').bind(id,mine,mine).first();
  if(!r)return fail('신청서를 찾을 수 없어요.',404);
  const isRecipient=r.b===mine;
  if(q.do==='item_request_cancel'){
    if(r.status==='pending'&&r.expires>now || r.kind==='contract'&&r.status==='accepted'&&r.expires>now){
      await db.prepare("UPDATE item_requests SET status='cancelled' WHERE id=? AND status=?").bind(id,r.status).run();
    }
    return reply(await itemView(mine));
  }
  if(q.do!=='item_request_respond'||!isRecipient)return fail('받은 사람만 응답할 수 있어요.',403);
  if(r.status==='accepted'&&q.accept===true)return reply(await itemView(mine));
  if(r.status!=='pending'||r.expires<=now)return fail('이미 응답했거나 만료된 신청서예요.');
  if(q.accept!==true){
    await db.prepare("UPDATE item_requests SET status='declined',responded=? WHERE id=? AND status='pending' AND expires>?").bind(now,id,now).run();
    return reply(await itemView(mine));
  }
  if(r.kind==='contract'){
    const accepted=await db.prepare(`UPDATE item_requests SET status='accepted',responded=?,expires=? WHERE id=? AND status='pending' AND expires>?
      AND NOT EXISTS(SELECT 1 FROM item_requests WHERE b=? AND kind='contract' AND status='accepted' AND expires>?)`).bind(now,now+7*REQUEST_DAY,id,now,mine,now).run();
    if(!changed(accepted))return fail('이미 적용 중인 계약서가 있거나 신청서가 만료됐어요.');
    return reply(await itemView(mine));
  }
  const a=await db.prepare('SELECT name FROM wallet WHERE uid=?').bind(r.a).first(),b=await db.prepare('SELECT name FROM wallet WHERE uid=?').bind(r.b).first();
  if(!a||!b||!REQUEST_GAMES.has(r.game)||!okBet(r.bet))return fail('대결 신청 정보를 확인해 주세요.');
  if(await anyLoanOverdue([a.name,b.name]))return fail(LOAN_BLOCK);
  if(!await canStartTogether([a.name,b.name]))return fail(HOURS_PVP,403);
  const state={game:r.game,host:a.name,bet:r.bet,boost:{[a.name]:await hasEffect(r.a,'boost'),[b.name]:await hasEffect(r.b,'boost')},players:[a.name,b.name],out:[],status:'wait',at:now,winners:[],pot:0,hands:{},board:[],pool:[],opened:[],passes:0,misses:{},scores:{},began:{},log:'비공개 게임 신청',private:true};
  const accepted=await db.prepare(`UPDATE item_requests SET status='accepted',responded=?,room_state=? WHERE id=? AND status='pending' AND expires>?
    AND (SELECT COUNT(*) FROM wallet WHERE uid IN (?,?) AND chips>=?)=2
    AND NOT EXISTS(SELECT 1 FROM loans WHERE uid IN (?,?) AND closed_at IS NULL AND due<=?)
    AND (SELECT COUNT(*) FROM kv WHERE k LIKE ?)<5 AND (SELECT COUNT(*) FROM kv WHERE k LIKE ?)<5`)
    .bind(now,JSON.stringify(state),id,now,r.a,r.b,r.bet,r.a,r.b,now,'gmof/'+r.a+'/%','gmof/'+r.b+'/%').run();
  if(!changed(accepted)){
    const current=await db.prepare('SELECT status FROM item_requests WHERE id=?').bind(id).first();
    if(current?.status!=='accepted')return fail('두 사람의 칩 잔액, 대출 상태, 참여 중인 방 또는 신청 만료 여부를 확인해 주세요.');
  }
  return reply({...await itemView(mine),requestRoom:{id,game:r.game}});
}
async function itemView(uid) {
  await syncRanking();
  const rows=await ENV.DB.prepare('SELECT id,kind,source,created FROM item_inventory WHERE uid=? AND used IS NULL ORDER BY created,id').bind(uid).all();
  const effects=await effectsOf(uid);
  return {items:rows.results??[],catalog:ITEMS,cardExtra:await cardExtraToday(uid),loanStatus:await loanState(uid),effects,casinoHours:casinoSchedule(Date.now(),effects.unlimited),preferences:await preferencesOf(uid),duels:await pendingDuels(uid),requests:await requestsOf(uid),chips:await chipsOf(uid),now:Date.now()};
}
async function itemAction(q,me,mine,store,read) {
  const db=ENV.DB, now=Date.now();
  if(q.do==='item_list') return reply(await itemView(mine));
  if(['item_request_respond','item_request_cancel'].includes(q.do))return requestAction(q,me,mine,read);
  if(q.do==='item_members'){
    const r=await db.prepare('SELECT name FROM wallet w WHERE uid<>? AND NOT EXISTS(SELECT 1 FROM loans l WHERE l.uid=w.uid AND l.closed_at IS NULL AND l.due<=?) ORDER BY name').bind(mine,now).all();
    return reply({members:(r.results??[]).map(x=>x.name)});
  }
  if(q.do==='item_buy'){
    if(await loanOverdue(mine,now))return fail(LOAN_BLOCK);
    const kind=q.kind, id=String(q.id??'');
    if(!Object.hasOwn(ITEMS,kind)||!/^[a-z0-9]{8,40}$/.test(id))return fail('아이템 요청이 올바르지 않아요.');
    const itemId='buy:'+mine+':'+id, price=ITEMS[kind].price;
    await db.prepare("INSERT OR IGNORE INTO item_inventory(id,uid,kind,source,cost,created) SELECT ?,?,?,'purchase',?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=?) AND NOT EXISTS(SELECT 1 FROM loans WHERE uid=? AND closed_at IS NULL AND due<=?)").bind(itemId,mine,kind,price,now,mine,price,mine,now).run();
    const got=await db.prepare('SELECT kind FROM item_inventory WHERE id=? AND uid=?').bind(itemId,mine).first();
    if(!got || got.kind!==kind)return fail('칩이 모자라거나 이미 처리된 요청이에요.');
    return reply(await itemView(mine));
  }
  const itemId=String(q.itemId??''), item=await db.prepare('SELECT kind,used FROM item_inventory WHERE id=? AND uid=?').bind(itemId,mine).first();
  if(!item||item.used!==null)return fail('사용 가능한 아이템이 없어요.');
  const kind=item.kind;
  if(q.do==='item_request_send'){
    if(!['contract','invitation'].includes(kind))return fail('올바른 신청서가 아니에요.');
    const target=clean(q.to),other=key(target),game=kind==='invitation'?String(q.game):null,bet=kind==='invitation'?Number(q.bet):0;
    if(!target||other===mine||!await read('user/'+other)||!await db.prepare('SELECT 1 AS ok FROM wallet WHERE uid=?').bind(other).first())return fail('상대 회원 이름을 확인해 주세요.');
    if(kind==='invitation'){
      if(!REQUEST_GAMES.has(game)||!okBet(bet))return fail('게임과 1~200칩 배팅금을 확인해 주세요.');
      if(await loanOverdue(mine,now)||await loanOverdue(other,now))return fail(LOAN_BLOCK);
    }
    const id=mine+'-'+randomBytes(12).toString('hex');
    const sent=await db.prepare(`INSERT OR IGNORE INTO item_requests(id,item_id,kind,a,b,game,bet,created,expires)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM item_inventory WHERE id=? AND uid=? AND kind=? AND used IS NULL)
      AND NOT EXISTS(SELECT 1 FROM item_requests WHERE a=? AND b=? AND kind=? AND status='pending' AND expires>?)
      AND (SELECT COUNT(*) FROM item_requests WHERE a=? AND status='pending' AND expires>?)<10
      AND (?<>'contract' OR NOT EXISTS(SELECT 1 FROM item_requests WHERE b=? AND kind='contract' AND status='accepted' AND expires>?))`)
      .bind(id,itemId,kind,mine,other,game,bet,now,now+REQUEST_DAY,itemId,mine,kind,mine,other,kind,now,mine,now,kind,other,now).run();
    if(!changed(sent))return fail('이미 보낸 신청서가 있거나, 상대의 계약이 적용 중이거나, 신청 한도를 넘었어요.');
    return reply(await itemView(mine));
  }
  if(q.do==='item_duel'){
    if(kind!=='duel'||['tile','curse','horse'].includes(q.game)||!Object.hasOwn(SIZE,q.game))return fail('야차 요청이 올바르지 않아요.');
    const target=clean(q.to), other=key(target);
    if(await loanOverdue(mine,now)||await loanOverdue(other,now))return fail(LOAN_BLOCK);
    if(!target||target===me||!await read('user/'+other))return fail('상대 회원을 확인해 주세요.');
    if(!await canStartTogether([me,target]))return fail(HOURS_PVP,403);
    const rid=mine+'-'+randomBytes(12).toString('hex');
    const state={game:q.game,host:me,bet:200,players:[me,target],out:[],status:'wait',at:now,winners:[],pot:800,hands:{},board:[],pool:[],opened:[],passes:0,misses:{},scores:{},began:{},log:'1대1 야차 대결',forced:true,ready:{[me]:true}};
    const made=await db.prepare(`INSERT OR IGNORE INTO item_duels(id,item_id,a,b,game,at,state)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM item_inventory WHERE id=? AND uid=? AND kind='duel' AND used IS NULL)
      AND EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=200) AND EXISTS(SELECT 1 FROM wallet WHERE uid=?)
      AND NOT EXISTS(SELECT 1 FROM item_duels WHERE done=0 AND (a IN (?,?) OR b IN (?,?))) AND NOT EXISTS(SELECT 1 FROM loans WHERE uid IN (?,?) AND closed_at IS NULL AND due<=?)`).bind(rid,itemId,mine,other,q.game,now,JSON.stringify(state),itemId,mine,mine,other,mine,other,mine,other,mine,other,now).run();
    if(!changed(made))return fail('내 칩이 200개 미만이거나 두 사람 중 진행 중인 야차가 있어요.');
    return reply({...await itemView(mine),duelId:rid});
  }
  if(q.do!=='item_use'||['duel','contract','invitation'].includes(kind))return fail('올바른 사용 방법을 선택해 주세요.');
  let payload=null;
  if(kind==='theme'){
    const t=q.theme;
    if(!t||!['text','background','accent'].every(k=>typeof t[k]==='string'&&/^#[0-9a-f]{6}$/i.test(t[k])))return fail('RGB 색상을 확인해 주세요.');
    payload=JSON.stringify({text:t.text,background:t.background,accent:t.accent});
  }
  if(kind==='rankcolor'){
    if(typeof q.color!=='string'||!/^#[0-9a-f]{6}$/i.test(q.color))return fail('RGB 색상을 확인해 주세요.');
    payload=q.color.toLowerCase();
  }
  if(kind==='font'){
    if(!Number.isInteger(q.font)||q.font<0||q.font>=20)return fail('글꼴을 선택해 주세요.');
    payload=String(q.font);
  }
  if(!changed(await db.prepare('UPDATE item_inventory SET used=?,payload=? WHERE id=? AND uid=? AND used IS NULL').bind(now,payload,itemId,mine).run()))return fail('이미 사용했어요.');
  return reply(await itemView(mine));
}

// 주간 이모지 권한은 확정된 순위 1~3위에만 부여. 닉네임과 별도로 저장.
function validRankEmoji(value) {
  if(typeof value!=='string'||value.length>64)return false;
  if(value==='')return true;
  if(!/^(?:[0-9#*]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D\u{E0020}-\u{E007F}]+)$/u.test(value))return false;
  if(!/\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u.test(value))return false;
  return [...new Intl.Segmenter('ko',{granularity:'grapheme'}).segment(value)].length===1;
}
async function rankEmojiState(uid,schedule=rankingSchedule()){
  const cutoff=schedule.latestCutoff,db=ENV.DB;
  const rows=(await db.prepare(`SELECT w.name,e.emoji FROM ranking_emojis e JOIN wallet w ON w.uid=e.uid AND w.joined=e.joined
    JOIN ranking_entries r ON r.cutoff=e.cutoff AND r.uid=e.uid AND r.joined=e.joined AND r.place<=3 WHERE e.cutoff=? AND e.emoji<>''`).bind(cutoff).all()).results??[];
  const own=await db.prepare(`SELECT COALESCE(e.emoji,'') AS emoji FROM ranking_entries r JOIN wallet w ON w.uid=r.uid AND w.joined=r.joined
    LEFT JOIN ranking_emojis e ON e.cutoff=r.cutoff AND e.uid=r.uid AND e.joined=r.joined WHERE r.cutoff=? AND r.uid=? AND r.place BETWEEN 1 AND 3`).bind(cutoff,uid).first();
  return {cutoff:cutoff*1000,expires:(cutoff+RANK_WEEK)*1000,now:schedule.now,eligible:!!own,emoji:own?.emoji??'',names:Object.fromEntries(rows.map(r=>[r.name,r.emoji]))};
}
async function chooseRankEmoji(q,uid){
  const schedule=rankingSchedule(),emoji=typeof q.emoji==='string'?q.emoji.trim():null;
  if(!validRankEmoji(emoji))return fail('이모지 한 개만 입력해 주세요.');
  if(q.cutoff!==schedule.latestCutoff*1000)return fail('새 주간 랭킹이 확정되었어요. 다시 확인해 주세요.');
  await syncRanking();
  const result=await ENV.DB.prepare(`INSERT INTO ranking_emojis(cutoff,uid,joined,emoji)
    SELECT r.cutoff,r.uid,r.joined,? FROM ranking_entries r JOIN wallet w ON w.uid=r.uid AND w.joined=r.joined
    WHERE r.cutoff=? AND r.cutoff=${rankCutoffSQL} AND r.uid=? AND r.place BETWEEN 1 AND 3
    ON CONFLICT(cutoff,uid,joined) DO UPDATE SET emoji=excluded.emoji`).bind(emoji,schedule.latestCutoff,uid).run();
  if(!changed(result))return fail('이번 주 이모지는 일요일 오후 6시 확정 랭킹 1~3위만 설정할 수 있어요.');
  return reply({rankEmoji:await rankEmojiState(uid)});
}

function kingSchedule(now=Date.now()){
  const cutoff=rankingSchedule(now).latestCutoff*1000,end=cutoff+6*3600e3;
  const open=now>=cutoff&&now<end;
  return {now,hidden:!open,cutoff,opensAt:open?cutoff:cutoff+RANK_WEEK*1000,nextChangeAt:open?end:cutoff+RANK_WEEK*1000};
}
async function gameKing(mine){
  const timing=kingSchedule();
  if(timing.hidden)return reply(timing);
  const db=ENV.DB,from=timing.cutoff-RANK_WEEK*1000,to=timing.cutoff;
  const ranks=(await db.prepare(`WITH totals AS (SELECT h.uid,COUNT(*) AS plays FROM game_history h WHERE h.counted=1 AND h.at>=? AND h.at<? GROUP BY h.uid),
    ranked AS (SELECT w.uid,w.name,t.plays,ROW_NUMBER() OVER(ORDER BY t.plays DESC,w.joined ASC,w.uid ASC) AS place FROM totals t JOIN wallet w ON w.uid=t.uid)
    SELECT r.*,c.color FROM ranked r LEFT JOIN rank_name_colors c ON c.uid=r.uid WHERE r.place<=5 AND NOT EXISTS(SELECT 1 FROM item_effects e WHERE e.uid=r.uid AND e.kind='hide' AND e.expires>?) ORDER BY r.place LIMIT 5`).bind(from,to,timing.now).all()).results??[];
  const board=await Promise.all(ranks.map(async r=>{
    const games=(await db.prepare('SELECT game,COUNT(*) AS plays FROM game_history WHERE uid=? AND counted=1 AND at>=? AND at<? GROUP BY game ORDER BY plays DESC,game').bind(r.uid,from,to).all()).results??[];
    return {name:r.name,contractOwner:await contractOwner(r.name,timing.now),place:r.place,plays:r.plays,color:r.color,games:games.map(g=>({...g,label:GAME_LABELS[g.game]??g.game}))};
  }));
  return reply({...timing,from,board,ownHidden:await hasEffect(mine,'hide')});
}
async function rankWeek(schedule) {
  await syncRanking();
  return ENV.DB.prepare('SELECT cutoff FROM ranking_weeks WHERE cutoff = ?').bind(schedule.latestCutoff).first();
}
async function rankMember(cutoff, w) {
  if (!w) return null;
  return ENV.DB.prepare('SELECT place, chips, name FROM ranking_entries WHERE cutoff = ? AND uid = ? AND joined = ?').bind(cutoff, w.uid, w.joined).first();
}
async function livePlace(w) {
  if (!w) return null;
  const higher = await ENV.DB.prepare('SELECT COUNT(*) AS c FROM wallet WHERE chips > ?1 OR (chips = ?1 AND (joined < ?2 OR (joined = ?2 AND uid < ?3)))').bind(w.chips, w.joined, w.uid).first();
  return (higher?.c ?? 0) + 1;
}


// 출석: 어제 이어서 오면 다음 날짜, 하루라도 거르면 1일차(10칩), 10일차 뒤에는 다시 1일차
function dailyInfo(w) {
  const today = kstDay(), yday = kstDay(-1);
  const claimed = w.last_day === today;
  const cont = w.last_day === yday && w.streak < DAILY.length;
  const day = claimed ? w.streak : cont ? w.streak + 1 : 1;
  return { claimed, day, reward: DAILY[day - 1], streak: claimed || cont ? w.streak : 0, table: DAILY };
}

// ───────── 진행 중인 판 (블랙잭·딜러 러시안룰렛·야추 1인) ─────────
async function gsGet(uid, game) {
  const r = await ENV.DB.prepare('SELECT ver, data FROM gstate WHERE uid = ? AND game = ?').bind(uid, game).first();
  return r ? { ver: r.ver, data: JSON.parse(r.data), raw: r.data } : null;
}
// ver 가 0 이면 새로 만들기, 아니면 그 버전일 때만 고침. 성공하면 새 버전(실패 0)
async function gsSet(uid, game, data, ver, raw = null) {
  const s = JSON.stringify(data);
  if (!ver) return changed(await ENV.DB.prepare('INSERT INTO gstate (uid, game, ver, data) VALUES (?, ?, 1, ?) ON CONFLICT(uid, game) DO NOTHING').bind(uid, game, s).run()) ? 1 : 0;
  const stmt=raw===null?ENV.DB.prepare('UPDATE gstate SET ver = ver + 1, data = ? WHERE uid = ? AND game = ? AND ver = ?').bind(s,uid,game,ver):ENV.DB.prepare('UPDATE gstate SET ver = ver + 1, data = ? WHERE uid = ? AND game = ? AND ver = ? AND data=?').bind(s,uid,game,ver,raw);
  return changed(await stmt.run()) ? ver + 1 : 0;
}
const gsPut = (uid, game, data) => ENV.DB.prepare('INSERT INTO gstate (uid, game, ver, data) VALUES (?, ?, 1, ?) ON CONFLICT(uid, game) DO UPDATE SET ver = ver + 1, data = excluded.data').bind(uid, game, JSON.stringify(data)).run();
async function gsDel(uid, game, ver) { // 이 버전을 지운 한 번만 true (정산이 두 번 되지 않게)
  return changed(await ENV.DB.prepare('DELETE FROM gstate WHERE uid = ? AND game = ? AND ver = ?').bind(uid, game, ver).run());
}
// 하루 횟수 제한: limit 번까지만 올라감
async function usePlay(uid, game, limit) {
  return changed(await ENV.DB.prepare('INSERT INTO plays (uid, day, game, n) VALUES (?1, ?2, ?3, 1) ON CONFLICT(uid, day, game) DO UPDATE SET n = n + 1 WHERE n < ?4').bind(uid, kstDay(), game, limit).run());
}
async function playsUsed(uid, game) { return (await ENV.DB.prepare('SELECT n FROM plays WHERE uid = ? AND day = ? AND game = ?').bind(uid, kstDay(), game).first())?.n ?? 0; }
const CARD_DEALER_LIMIT=20, CARD_DEALER_BONUS=10, SLOT_DAY_LIMIT=100;
async function cardExtraToday(uid,now=Date.now()){
  const {dayStart,nextResetAt}=logDayWindow(now);
  return 10*((await ENV.DB.prepare("SELECT COUNT(*) AS n FROM item_inventory WHERE uid=? AND kind='cardextra' AND used>=? AND used<?").bind(uid,dayStart,nextResetAt).first())?.n??0);
}
async function slotQuota(uid,now=Date.now()){
  const timing=logDayWindow(now),used=(await ENV.DB.prepare("SELECT COUNT(*) AS n FROM game_history WHERE uid=? AND game='slot' AND at>=? AND at<? AND counted=1").bind(uid,timing.dayStart,timing.nextResetAt).first())?.n??0;
  return {...timing,used,limit:SLOT_DAY_LIMIT,remaining:Math.max(0,SLOT_DAY_LIMIT-used)};
}

const dealerLimitError=(game,limit)=>fail(`딜러와 하는 ${GAME_LABELS[game]}은 하루 ${limit}회까지 가능해요. 내일 다시 와 주세요!`,429);
async function dealerQuota(uid,game){
  const now=Date.now(),day=new Date(now+9*3600e3).toISOString().slice(0,10).replace(/-/g,'');
  const passActive=!!await ENV.DB.prepare("SELECT 1 AS ok FROM item_effects WHERE uid=? AND kind='unlimited' AND expires>?").bind(uid,now).first(),used=(await ENV.DB.prepare('SELECT n FROM plays WHERE uid=? AND day=? AND game=?').bind(uid,day,game).first())?.n??0;
  const extra=await cardExtraToday(uid,now);
  const limit=CARD_DEALER_LIMIT+(passActive?CARD_DEALER_BONUS:0)+extra;
  return {unlimited:false,passActive,extra,used,limit,remaining:Math.max(0,limit-used)};
}
async function dealerStartQuota(uid){
  const now=Date.now(),quotaDay=new Date(now+9*3600e3).toISOString().slice(0,10).replace(/-/g,'');
  const passActive=!!await ENV.DB.prepare("SELECT 1 AS ok FROM item_effects WHERE uid=? AND kind='unlimited' AND expires>?").bind(uid,now).first();
  return {quotaDay,quotaCount:1,quotaLimit:CARD_DEALER_LIMIT+(passActive?CARD_DEALER_BONUS:0)+await cardExtraToday(uid,now)};
}


const MASTER = '마스터', MASTER_MS = 12 * 3600e3, FAIL_MAX = 20, FAIL_MS = 10 * 60e3;

// ───────── 요청 처리 ─────────
async function handle(req) {
  await ensureSchema();
  await pruneActivityLogs();
  const store = getStore(), read = k => store.get(k);
  if (req.method === 'GET') return reply({ ok: true, closed: !!(await read('config/server'))?.closed });
  if (req.method !== 'POST') return fail('허용되지 않는 요청이에요.', 405);
  let q;
  try { q = await req.json(); } catch { return fail('요청을 읽을 수 없어요.'); }
  if (!q || typeof q !== 'object') return fail('요청을 읽을 수 없어요.');

  if (String(q.do).startsWith('master_')) return master(q, store, read);

  // 서버가 닫혀 있으면 가입 신청(enter) 말고는 모두 막음
  if (q.do !== 'enter' && (await read('config/server'))?.closed) return fail('서버가 닫혀 있어요.', 503);

  // 비밀번호를 잊었을 때 마스터에게 확인 요청 (이름이 있든 없든 같은 답을 줌)
  if (q.do === 'pw_request') {
    const name = clean(q.name);
    if (name && name !== MASTER && (await read(`user/${key(name)}`))) await store.setJSON(`pwreq/${key(name)}`, { at: Date.now() });
    return reply({ ok: true });
  }

  // 가입 신청 또는 로그인
  if (q.do === 'enter') {
    const name = clean(q.name), pw = String(q.pw ?? '');
    if (!name || !pw || pw.length > 100) return fail('이름과 비밀번호를 확인해 주세요.');
    if (name === MASTER) return fail('쓸 수 없는 이름이에요.', 409);
    // 전에 이 기기에서 쓰던 계정이 탈퇴·이름 변경됐는지
    const old = /^[0-9a-f]{48}$/.test(q.token ?? '') ? await read(`token/${q.token}`) : null;
    let gone = null;
    if (Number(q.born)) gone = await departed(read, name, Number(q.born), 0);
    else if (old?.name === name) gone = await departed(read, name, old.born, old.at ?? 0);
    if (gone?.removed) return reply({ removed: true });
    if (gone) {
      const now = await read(`user/${key(gone.name)}`);
      if (!now || !sameText(await hash(pw, now.salt), now.hash)) return fail('이름이 바뀐 계정이에요. 비밀번호를 확인해 주세요.', 409);
      return reply({ moved: { name: gone.name, born: gone.born, token: await newToken(store, gone.name, gone.born) } });
    }
    const uk = `user/${key(name)}`;
    let user = await read(uk);
    if (user && (await read('config/server'))?.closed) return fail('서버가 닫혀 있어요.\n열릴 때까지 기다려 주세요.', 409);
    if (!user) {
      // 새 이름은 바로 가입되지 않고, 마스터가 승인해야 가입됨
      const pk = `pending/${key(name)}`, rk = `rejected/${key(name)}`;
      if (await read(rk)) { await store.delete(rk); return fail('가입이 승인되지 않았어요.', 409); }
      const wait = await read(pk);
      if (wait) {
        if (!sameText(await hash(pw, wait.salt), wait.hash)) return fail('이미 다른 사람이 쓰는 이름이에요.', 409);
        return fail('아직 마스터가 승인하지 않았어요.\n조금만 기다려 주세요.', 409);
      }
      if ((await store.list({ prefix: 'pending/' })).blobs.length >= 100) return fail('지금은 가입 요청이 너무 많아요. 나중에 다시 해 주세요.', 409);
      const salt = randomBytes(16).toString('hex');
      await store.setJSON(pk, { name, salt, hash: await hash(pw, salt), pwc: await lock(pw), at: Date.now() }, { onlyIfNew: true });
      return fail('가입 요청을 보냈어요.\n마스터가 승인하면 같은 이름과 비밀번호로 다시 들어오세요.', 409);
    }
    if (!sameText(await hash(pw, user.salt), user.hash)) return fail('이미 다른 사람이 쓰는 이름이에요.', 409);
    const fresh = user.welcome === true; // 승인 뒤 처음 들어온 것이면 환영 메시지
    if (fresh) { user = { ...user, welcome: false }; await store.setJSON(uk, user); }
    // 비밀번호 사본이 없거나 읽을 수 없으면 이번 로그인 때 새로 저장
    if ((await unlock(user.pwc)) !== pw) await store.setJSON(uk, { ...user, pwc: await lock(pw) });
    await ensureWallet(key(user.name), user.name);
    return reply({ token: await newToken(store, user.name, user.at), born: user.at, fresh });
  }

  if (!/^[0-9a-f]{48}$/.test(q.token ?? '')) return fail('다시 로그인해 주세요.', 401);
  const session = await read(`token/${q.token}`);
  const me = session?.name;
  if (!me) return fail('다시 로그인해 주세요.', 401);
  const gone = await departed(read, me, session.born, session.at ?? 0);
  if (gone?.removed) return reply({ removed: true });
  if (gone) return reply({ moved: { name: gone.name, born: gone.born, token: await newToken(store, gone.name, gone.born) } });

  const mine = key(me);
  const act = String(q.do);
  if (NEW_GAME_ACTIONS.has(act) && !await canStartGame(mine)) return fail(HOURS_CLOSED,403);

  if (act === 'game_king') return gameKing(mine);
  if (act === 'rank_emoji_set') return chooseRankEmoji(q,mine);
  if (act.startsWith('loan_')) return loanAction(q,mine);
  if (act.startsWith('item_')) return itemAction(q,me,mine,store,read);

  // 내 정보: 칩·출석·순위
  if (act === 'me') {
    await ensureWallet(mine, me);
    await ENV.DB.prepare('UPDATE wallet SET seen = ? WHERE uid = ?').bind(Date.now(), mine).run();
    const pending=await pendingDuels(mine);
    for(const duel of pending) if(Date.now()-duel.at>=DAY) await rooms({do:'gm_get',id:duel.id},me,store,read);
    const w = await getWallet(mine);
    const schedule = rankingSchedule();
    await syncRanking();
    const effects=await effectsOf(mine);
    let rank;
    if (!schedule.hidden && !effects.hide) {
      const week = await rankWeek(schedule);
      rank = week ? (await rankMember(week.cutoff, w))?.place ?? null : await livePlace(w);
    }
    return reply({ name: me, chips: w.chips, ...(rank === undefined ? {} : { rank }), rankingHidden: schedule.hidden || !!effects.hide, rankEmoji:await rankEmojiState(mine,schedule), loanStatus:await loanState(mine),effects, casinoHours:casinoSchedule(Date.now(),effects.unlimited), preferences:await preferencesOf(mine), duels:await pendingDuels(mine),requests:await requestsOf(mine), daily: dailyInfo(w), maxBet: MAX_BET, dealerLeft: Math.max(0, DEALER_DAY - (await playsUsed(mine, 'rd'))) });
  }
  if (act === 'daily_claim') {
    const w = await getWallet(mine);
    if (!w) return fail('계정을 찾을 수 없어요.', 404);
    const info = dailyInfo(w);
    if (info.claimed) return fail('오늘 출석 보상은 이미 받았어요.');
    const reward=await loanReward(mine,info.reward);
    const ok = changed(await ENV.DB.prepare('UPDATE wallet SET chips = chips + ?1, streak = ?2, last_day = ?3 WHERE uid = ?4 AND (last_day IS NULL OR last_day <> ?3)').bind(reward, info.day, kstDay(), mine).run());
    if (!ok) return fail('오늘 출석 보상은 이미 받았어요.');
    const nw = await getWallet(mine);
    return reply({ ok: true, reward, originalReward:info.reward, day: info.day, chips: nw.chips, daily: dailyInfo(nw) });
  }
  if (act === 'board') {
    const schedule = rankingSchedule();
    await syncRanking();
    const timing = { rankEmoji:await rankEmojiState(mine,schedule), hidden: schedule.hidden, now: schedule.now, opensAt: schedule.opensAt, nextChangeAt: schedule.nextChangeAt };
    // 숨김 기간에는 자기 순위나 인원 수 등 랭킹 데이터도 반환하지 않는다.
    if (schedule.hidden) return reply(timing);
    const week = await rankWeek(schedule);
    const w = await getWallet(mine), ownHidden = await hasEffect(mine,'hide');
    const effectsTime=Date.now();
    if (week) {
      const rows = await ENV.DB.prepare("SELECT r.name, r.chips, r.place, (SELECT e.emoji FROM ranking_emojis e JOIN wallet w ON w.uid=e.uid AND w.joined=e.joined WHERE e.cutoff=r.cutoff AND e.uid=r.uid AND e.joined=r.joined) AS emoji, (SELECT c.color FROM rank_name_colors c JOIN wallet w ON w.uid=c.uid WHERE w.uid=r.uid AND w.joined=r.joined) AS color FROM ranking_entries r WHERE cutoff = ? AND NOT EXISTS(SELECT 1 FROM item_effects e WHERE e.uid=r.uid AND e.kind='hide' AND e.expires>?) ORDER BY place LIMIT 20").bind(week.cutoff,effectsTime).all();
      const member = ownHidden ? null : await rankMember(week.cutoff, w);
      const award = (await ENV.DB.prepare('SELECT a.uid,a.name,a.chips,a.status,a.item,(SELECT c.color FROM rank_name_colors c JOIN wallet w ON w.uid=c.uid WHERE w.uid=a.uid AND w.joined=a.joined) AS color FROM ranking_awards a WHERE a.cutoff = ?').bind(week.cutoff).first()) ?? null;
      const winner = award ? ((await hasEffect(award.uid,'hide')) ? {hidden:true,status:award.status} : {name:award.name,contractOwner:await contractOwner(award.name,effectsTime),color:award.color,chips:award.chips,status:award.status,item:ITEMS[award.item]?.name??null}) : null;
      const total = (await ENV.DB.prepare('SELECT COUNT(*) AS c FROM ranking_entries WHERE cutoff = ?').bind(week.cutoff).first())?.c ?? 0;
      // 일요일 18시 확정 뒤에는 다음 금요일까지 고정된 순위만 공개.
      return reply({ ...timing, frozen: true, cutoff: week.cutoff * 1000, winner, ownHidden, board: await contractRows(rows.results??[],effectsTime), me: { name: member?.name ?? me, chips: member?.chips ?? null, rank: member?.place ?? null }, total });
    }
    // 이 기능이 배포된 뒤 첫 일요일 마감 전에는 기존 실시간 순위 사용.
    const rows = await ENV.DB.prepare("SELECT r.name,r.chips,r.place,(SELECT c.color FROM rank_name_colors c WHERE c.uid=r.uid) AS color FROM (SELECT uid,name,chips,ROW_NUMBER() OVER(ORDER BY chips DESC,joined ASC,uid ASC) AS place FROM wallet) r WHERE NOT EXISTS(SELECT 1 FROM item_effects e WHERE e.uid=r.uid AND e.kind='hide' AND e.expires>?) ORDER BY place LIMIT 20").bind(effectsTime).all();
    return reply({ ...timing, frozen: false, ownHidden, board: await contractRows(rows.results??[],effectsTime), me: { name: me, chips: ownHidden?null:w?.chips ?? 0, rank: ownHidden?null:await livePlace(w) }, total: (await ENV.DB.prepare('SELECT COUNT(*) AS c FROM wallet').first())?.c ?? 0 });
  }

  if (/^(slot|bj|rl|rd|yzs|sd|odd|horse)_/.test(act)) return playGame(act, q, me, mine);
  if (act.startsWith('rr_')) return roulette(q, me, store, read);
  if (act.startsWith('gm_')) return rooms(q, me, store, read);
  return fail('알 수 없는 요청이에요.');
}

// ───────── 마스터 계정 ─────────
async function master(q, store, read) {
  if (q.do === 'master_login') {
    const fails = (await read('masterfail')) ?? { n: 0, since: 0 };
    const recent = Date.now() - fails.since < FAIL_MS;
    if (recent && fails.n >= FAIL_MAX) return fail('시도가 너무 많아요. 10분 뒤에 다시 해 주세요.', 429);
    const digest = async v => toHex(await pbkdf2(String(v), 'casino-master'));
    const right = ENV.MASTER_PASSWORD || '0000';
    if (clean(q.name) !== MASTER || !sameText(await digest(String(q.pw ?? '').slice(0, 100)), await digest(right))) {
      await store.setJSON('masterfail', recent ? { n: fails.n + 1, since: fails.since } : { n: 1, since: Date.now() });
      return fail('이름이나 비밀번호가 달라요.', 403);
    }
    const token = randomBytes(24).toString('hex');
    await store.setJSON(`master/${token}`, { at: Date.now() });
    return reply({ token });
  }

  if (!/^[0-9a-f]{48}$/.test(q.token ?? '')) return fail('다시 로그인해 주세요.', 401);
  const session = await read(`master/${q.token}`);
  if (!session || Date.now() - session.at > MASTER_MS) return fail('다시 로그인해 주세요.', 401);

  if(q.do==='master_game_log'){
    const w=await getWallet(key(clean(q.to)));
    if(!w)return fail('회원이 없어요.',404);
    const game=Object.hasOwn(GAME_LABELS,q.game)?q.game:'';
    const scope=q.scope==='pvp'?" AND mode IN ('pvp','duel')":q.scope==='solo'?" AND mode IN ('solo','dealer')":'';
    const page=Math.max(0,Math.min(100000,Number.isInteger(q.page)?q.page:0)),db=ENV.DB;
    const timing=logDayWindow();
    const summary=(await db.prepare(`SELECT game, COUNT(*) AS records, SUM(counted) AS plays, SUM(CASE WHEN payout IS NULL THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN payout>bet THEN payout-bet ELSE 0 END) AS won, SUM(CASE WHEN payout<bet THEN bet-payout ELSE 0 END) AS lost,
      SUM(COALESCE(payout-bet,0)) AS net, SUM(COALESCE(payout,0)) AS payout FROM game_history WHERE uid=? AND at>=? AND at<?${scope} GROUP BY game ORDER BY plays DESC,game`).bind(w.uid,timing.dayStart,timing.nextResetAt).all()).results??[];
    const rows=(await db.prepare(`SELECT h.game,h.mode,h.bet,h.payout,h.result,h.at,h.counted,
      CASE WHEN h.mode IN ('pvp','duel') AND instr(h.id,'/paid/')>0 THEN
        (SELECT json_group_array(w2.name) FROM game_history o JOIN wallet w2 ON w2.uid=o.uid
          WHERE o.id>=substr(h.id,1,instr(h.id,'/paid/')+5) AND o.id<substr(h.id,1,instr(h.id,'/paid/')+4)||'0' AND o.uid<>h.uid)
      ELSE '[]' END AS opponents
      FROM game_history h WHERE h.uid=? AND h.at>=? AND h.at<?${scope} AND (?='' OR h.game=?) ORDER BY h.at DESC,h.id DESC LIMIT 31 OFFSET ?`).bind(w.uid,timing.dayStart,timing.nextResetAt,game,game,page*30).all()).results??[];
    return reply({...timing,name:w.name,summary:summary.map(x=>({...x,label:GAME_LABELS[x.game]})),logs:rows.slice(0,30).map(x=>({...x,opponents:JSON.parse(x.opponents||'[]'),label:GAME_LABELS[x.game],net:x.payout==null?null:x.payout-x.bet})),page,more:rows.length>30});
  }
  if (q.do === 'master_loans') {
    const records=(await ENV.DB.prepare('SELECT w.uid,w.name FROM wallet w WHERE EXISTS(SELECT 1 FROM loans l WHERE l.uid=w.uid AND l.closed_at IS NULL) ORDER BY w.name').all()).results??[];
    const rows=await Promise.all(records.map(async w=>({name:w.name,...await loanState(w.uid)})));
    return reply({loans:rows});
  }
  // master_list는 과거 버전에서도 인식하는 요청. 이전 화면용 master_live_rank도 유지.
  if(q.do==='master_live_rank'||(q.do==='master_list'&&q.view==='rank')){
    const db=ENV.DB,now=Date.now(),schedule=rankingSchedule(now),from=schedule.latestCutoff*1000;
    const board=(await db.prepare(`SELECT w.name,w.chips,ROW_NUMBER() OVER(ORDER BY w.chips DESC,w.joined ASC,w.uid ASC) AS place,
      EXISTS(SELECT 1 FROM item_effects e WHERE e.uid=w.uid AND e.kind='hide' AND e.expires>?) AS hidden
      FROM wallet w ORDER BY place`).bind(now).all()).results??[];
    const top=(await db.prepare(`SELECT w.uid,w.name,COUNT(*) AS plays FROM game_history h JOIN wallet w ON w.uid=h.uid
      WHERE h.counted=1 AND h.at>=? AND h.at<=? GROUP BY w.uid ORDER BY plays DESC,w.joined ASC,w.uid ASC LIMIT 5`).bind(from,now).all()).results??[];
    const games=await Promise.all(top.map(async (r,i)=>({name:r.name,place:i+1,plays:r.plays,games:((await db.prepare('SELECT game,COUNT(*) AS plays FROM game_history WHERE uid=? AND counted=1 AND at>=? AND at<=? GROUP BY game ORDER BY plays DESC,game').bind(r.uid,from,now).all()).results??[]).map(g=>({...g,label:GAME_LABELS[g.game]??g.game}))})));
    return reply({board,games,from,now,publicHidden:schedule.hidden});
  }
  if (q.do === 'master_rankings') {
    await syncRanking();
    const rows = await ENV.DB.prepare('SELECT w.cutoff, a.name, a.chips, a.status, a.item FROM ranking_weeks w LEFT JOIN ranking_awards a ON a.cutoff = w.cutoff ORDER BY w.cutoff DESC LIMIT 52').all();
    return reply({ weeks: (rows.results ?? []).map(r => ({ ...r, cutoff: r.cutoff * 1000, item: ITEMS[r.item]?.name??r.item })), ...rankingSchedule() });
  }

  if (q.do === 'master_activity') {
    const userFilter = clean(q.user || '').toLocaleLowerCase();
    const scope=q.scope==='pvp'?'pvp':q.scope==='activity'?'activity':'all';
    const db=ENV.DB,timing=logDayWindow();
    const rows = scope==='pvp'?{results:[]}:await db.prepare('SELECT v FROM kv WHERE k >= ? AND k < ? ORDER BY k DESC LIMIT 400').bind(logKeyAt(timing.dayStart),logKeyAt(timing.nextResetAt)).all();
    const activity = (rows.results ?? []).map(r => { try { return JSON.parse(r.v); } catch { return null; } }).filter(Boolean)
      .filter(x => !userFilter || [x.user,x.target].some(n=>String(n||'').toLocaleLowerCase().includes(userFilter)));
    // Use persisted result rows, not a separate duplicate log. Finish-time results appear even before players claim payouts.
    const historySQL=`SELECT h.id,h.uid,w.name,h.game,h.mode,h.bet,h.payout,h.result,h.at,h.counted FROM game_history h JOIN wallet w ON w.uid=h.uid`;
    const history=scope==='activity'?[]:(await db.prepare(historySQL+" WHERE h.mode IN ('pvp','duel') AND h.at>=? AND h.at<? ORDER BY h.at DESC,h.id DESC LIMIT 300").bind(timing.dayStart,timing.nextResetAt).all()).results??[];
    const groups=new Map(),matchId=x=>x.id.includes('/paid/')?x.id.slice(0,x.id.indexOf('/paid/')):x.id;
    // The limit may split one match; recover that match's other rows via the existing primary-key index.
    if(history.length===300){
      const last=matchId(history[history.length-1]);
      const extra=(await db.prepare(historySQL+" WHERE h.id>=? AND h.id<? AND h.mode IN ('pvp','duel') AND h.at>=? AND h.at<?").bind(last+'/paid/',last+'/paid0',timing.dayStart,timing.nextResetAt).all()).results??[];
      const ids=new Set(history.map(x=>x.id));history.push(...extra.filter(x=>!ids.has(x.id)));
    }
    for(const h of history){
      const id=matchId(h);
      if(!groups.has(id))groups.set(id,{id:'game:'+id,type:'game',game:h.game,mode:h.mode,label:GAME_LABELS[h.game]??h.game,at:h.at,participants:[]});
      const g=groups.get(id);g.at=Math.max(g.at,h.at);
      g.participants.push({name:h.name,result:h.result,bet:h.bet,payout:h.payout,net:h.payout==null?null:h.payout-h.bet,counted:h.counted});
    }
    const matches=[...groups.values()].filter(g=>!userFilter||g.participants.some(p=>p.name.toLocaleLowerCase().includes(userFilter)));
    const logs=[...activity,...matches].sort((a,b)=>b.at-a.at||String(b.id).localeCompare(String(a.id))).slice(0,300);
    return reply({ logs, ...timing });
  }

  // 서버 닫기·열기: 닫으면 마스터 외에는 로그인(들어오기)이 막힘
  if (q.do === 'master_server') {
    await store.setJSON('config/server', { closed: q.closed === true, at: Date.now() });
    await logAct({ user: MASTER, action: q.closed === true ? '서버 닫음' : '서버 열음' });
    return reply({ ok: true, closed: q.closed === true });
  }

  if (q.do === 'master_list') {
    const rows = await ENV.DB.prepare('SELECT uid, name, chips, streak, last_day, joined, seen FROM wallet ORDER BY chips DESC LIMIT 500').all();
    const asks = new Set((await store.list({ prefix: 'pwreq/' })).blobs.map(b => b.key.slice('pwreq/'.length)));
    const users = (rows.results ?? []).map(w => ({ name: w.name, chips: w.chips, streak: w.streak, lastDay: w.last_day, joined: w.joined, seen: w.seen, pwask: asks.has(w.uid) }));
    const signups = (await Promise.all((await store.list({ prefix: 'pending/' })).blobs.slice(0, 100).map(async b => {
      const p = await read(b.key);
      return p && { name: p.name, at: p.at };
    }))).filter(Boolean);
    return reply({ now: Date.now(), users, signups, catalog:ITEMS, closed: !!(await read('config/server'))?.closed });
  }

  // 가입 요청 승인·거절
  if (q.do === 'master_approve' || q.do === 'master_reject') {
    const nm = clean(q.name), pk = `pending/${key(nm)}`, p = await read(pk);
    if (!p) return fail('이미 처리된 요청이에요.', 404);
    if (q.do === 'master_approve') {
      await store.setJSON(`user/${key(nm)}`, { name: p.name, salt: p.salt, hash: p.hash, pwc: p.pwc, at: Date.now(), welcome: true }, { onlyIfNew: true });
      await ensureWallet(key(p.name), p.name);
    } else {
      await store.setJSON(`rejected/${key(nm)}`, { at: Date.now() });
    }
    await store.delete(pk);
    await logAct({ user: MASTER, action: q.do === 'master_approve' ? '가입 승인' : '가입 거절', target: nm });
    return reply({ ok: true });
  }

  if (q.do === 'master_pw_show' || q.do === 'master_pw_set' || q.do === 'master_pw_done') {
    const to = clean(q.to), uk = `user/${key(to)}`, user = to && to !== MASTER ? await read(uk) : null;
    if (!user) return fail('그런 이름의 사람이 없어요.', 404);
    if (q.do === 'master_pw_show') return reply({ pw: user.pwc ? await unlock(user.pwc) : null });
    if (q.do === 'master_pw_done') { await store.delete(`pwreq/${key(to)}`); return reply({ ok: true }); }
    const pw = String(q.pw ?? '').normalize('NFC');
    if (!pw || pw.length > 30) return fail('비밀번호는 1~30자로 적어 주세요.');
    const salt = randomBytes(16).toString('hex');
    await store.setJSON(uk, { ...user, salt, hash: await hash(pw, salt), pwc: await lock(pw) });
    await store.delete(`pwreq/${key(to)}`);
    await logAct({ user: MASTER, action: '비밀번호 변경', target: to });
    return reply({ ok: true });
  }

  if (q.do === 'master_delete' || q.do === 'master_rename') {
    const from = clean(q.to), fk = key(from);
    const user = from && from !== MASTER ? await read(`user/${fk}`) : null;
    if (!user) return fail('그런 이름의 사람이 없어요.', 404);
    const keys = async prefix => (await store.list({ prefix })).blobs.map(b => b.key);
    const remember = async to => {
      const list = (await read(`gone/${fk}`)) ?? [];
      await store.setJSON(`gone/${fk}`, [...list, { at: Date.now(), born: user.at, ...(to ? { to } : {}) }]);
    };

    if ((await pendingDuels(fk)).length) return fail('진행 중인 야차가 끝난 뒤 처리해 주세요.');
    if (q.do === 'master_delete') {
      await remember();
      const mineKeys = (await Promise.all(['rrof', 'gmof'].map(k => keys(`${k}/${fk}/`)))).flat();
      await Promise.all([`user/${fk}`, `pwreq/${fk}`, ...mineKeys].map(k => store.delete(k)));
      await ENV.DB.batch([
        ENV.DB.prepare('DELETE FROM wallet WHERE uid = ?').bind(fk),
        ENV.DB.prepare('DELETE FROM gstate WHERE uid = ?').bind(fk),
        ENV.DB.prepare('DELETE FROM plays WHERE uid = ?').bind(fk),
        ENV.DB.prepare('DELETE FROM item_requests WHERE a=? OR b=?').bind(fk,fk),
        ...['item_inventory','item_effects','item_preferences','loan_payments','loans','loan_profile','ranking_emojis','rank_name_colors','game_history','odd_rounds','horse_rounds','horse_multi_rounds','slot_rounds','bj_start_requests'].map(t=>ENV.DB.prepare('DELETE FROM '+t+' WHERE uid=?').bind(fk)),
      ]);
      await logAct({ user: MASTER, action: '회원 탈퇴', target: from });
      return reply({ ok: true });
    }

    const name = clean(q.name), nk = key(name);
    if (!name) return fail('새 이름을 적어 주세요.');
    if (name === MASTER) return fail('쓸 수 없는 이름이에요.');
    if (name === from) return fail('지금과 같은 이름이에요.');
    if (await read(`user/${nk}`)) return fail('이미 쓰고 있는 이름이에요.', 409);
    // 유저 게임 기록은 이름으로 되어 있어서, 끝나고 정산되기 전에는 바꾸지 않음
    if ((await keys(`rrof/${fk}/`)).length || (await keys(`gmof/${fk}/`)).length)
      return fail('끝나지 않았거나 정산 전인 유저 게임이 있어요. 그 사람이 접속해 정산한 뒤에 바꿀 수 있어요.');
    await store.setJSON(`user/${nk}`, { ...user, name }, { onlyIfNew: true });
    if ((await read(`user/${nk}`))?.at !== user.at) return fail('이미 쓰고 있는 이름이에요.', 409);
    await ENV.DB.batch([
      ENV.DB.prepare('UPDATE wallet SET uid = ?, name = ? WHERE uid = ?').bind(nk, name, fk),
      ENV.DB.prepare('UPDATE gstate SET uid = ? WHERE uid = ?').bind(nk, fk),
      ENV.DB.prepare('UPDATE plays SET uid = ? WHERE uid = ?').bind(nk, fk),
      ENV.DB.prepare('UPDATE item_requests SET a=? WHERE a=?').bind(nk,fk),
      ENV.DB.prepare('UPDATE item_requests SET b=? WHERE b=?').bind(nk,fk),
      ...['item_inventory','item_effects','item_preferences','ranking_entries','ranking_awards','loan_payments','loans','loan_profile','ranking_emojis','rank_name_colors','game_history','odd_rounds','horse_rounds','horse_multi_rounds','slot_rounds','bj_start_requests'].map(t=>ENV.DB.prepare('UPDATE '+t+' SET uid=? WHERE uid=?').bind(nk,fk)),
    ]);
    const ask = await read(`pwreq/${fk}`);
    if (ask) { await store.setJSON(`pwreq/${nk}`, ask); await store.delete(`pwreq/${fk}`); }
    await remember(name);
    await store.delete(`user/${fk}`);
    await logAct({ user: MASTER, action: '이름 변경', target: `${from} → ${name}` });
    return reply({ ok: true, name });
  }

  // 칩 지급·회수 (한 명)
  if (q.do === 'master_grant') {
    const to = clean(q.to), n = Number(q.n);
    if (!['coin', 'uncoin'].includes(q.kind)) return fail('줄 수 없는 종류예요.');
    if (!Number.isInteger(n) || n < 1 || n > 1e9) return fail('수량을 확인해 주세요.');
    if (!to || !(await read(`user/${key(to)}`))) return fail('그런 이름의 사람이 없어요.', 404);
    const uid = key(to);
    await ensureWallet(uid, to);
    if (q.kind === 'coin') await credit(uid, n);
    else await ENV.DB.prepare('UPDATE wallet SET chips = CASE WHEN chips<0 THEN chips ELSE MAX(0, chips - ?) END WHERE uid = ?').bind(n, uid).run();
    await logAct({ user: MASTER, action: q.kind === 'coin' ? '칩 지급' : '칩 회수', target: to, detail: { n } });
    return reply({ ok: true, chips: await chipsOf(uid) });
  }
  // 관리자 보관함 지급: 요청 ID로 중복 방지, 지급과 관리자 활동 기록을 하나의 트랜잭션으로 처리.
  if(q.do==='master_item_gift'){
    const db=ENV.DB,to=clean(q.to),uid=key(to),id=String(q.id??''),random=q.kind==='random',n=Number(q.n);
    if(!/^[a-z0-9]{8,40}$/.test(id)||!Number.isInteger(n)||n<1||n>100||(random&&n!==1)||(!random&&!Object.hasOwn(ITEMS,q.kind)))return fail('아이템 또는 수량을 확인해 주세요.');
    const w=await getWallet(uid);
    if(!to||!w||!await read('user/'+uid))return fail('그런 이름의 사람이 없어요.',404);
    const kinds=Object.keys(ITEMS),kind=random?kinds[randomInt(kinds.length)]:q.kind,now=Date.now();
    await db.prepare(`INSERT OR IGNORE INTO master_item_grants(id,uid,recipient,joined,kind,label,amount,random,at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND joined=?)`).bind(id,uid,w.name,w.joined,kind,ITEMS[kind].name,n,random?1:0,now,uid,w.joined).run();
    const grant=await db.prepare('SELECT * FROM master_item_grants WHERE id=?').bind(id).first();
    if(!grant||grant.uid!==uid||grant.joined!==w.joined||grant.amount!==n||grant.random!==(random?1:0)||(!random&&grant.kind!==kind))return fail('이미 처리되었거나 변경된 요청이에요.',409);
    return reply({ok:true,recipient:grant.recipient,kind:grant.kind,label:grant.label,amount:grant.amount,random:!!grant.random});
  }
  // 칩 일괄 지급 (가입한 모든 사람에게)
  if (q.do === 'master_bulk') {
    const n = Number(q.n);
    if (!Number.isInteger(n) || n < 1 || n > 1e8) return fail('수량을 확인해 주세요.');
    const r = await ENV.DB.prepare('UPDATE wallet SET chips = chips + ?').bind(n).run();
    await logAct({ user: MASTER, action: '칩 일괄 지급', detail: { n, people: r.meta?.changes ?? 0 } });
    return reply({ ok: true, people: r.meta?.changes ?? 0 });
  }
  return fail('알 수 없는 요청이에요.');
}

// ───────── 카지노 게임 (결과는 모두 서버에서 정함) ─────────
const HOUSE_WIN_MULT = 2; // 러시안룰렛을 제외한 딜러/1인전 승리 지급 배수 (원금 포함)
const DEALER_DAY = 6; // 딜러와 하는 러시안룰렛은 하루 6번 (한국 시간 기준)

// 슬롯머신: 릴 3개, 가운데 줄 한 줄. 3개 같거나 체리 2개면 2배 (원금 포함 돌려받는 배수)
const REEL = [['cherry', 26], ['lemon', 22], ['bell', 17], ['star', 12], ['diamond', 7], ['seven', 3]];
const REEL_TOTAL = REEL.reduce((a, [, w]) => a + w, 0);
function pickSymbol() {
  let r = randomInt(REEL_TOTAL);
  for (const [s, w] of REEL) { if (r < w) return s; r -= w; }
  return REEL[0][0];
}
function slotMult(reels) {
  if (reels[0] === reels[1] && reels[1] === reels[2]) return HOUSE_WIN_MULT;
  return reels.filter(s => s === 'cherry').length === 2 ? HOUSE_WIN_MULT : 0;
}

// 블랙잭: 6덱, 딜러는 17에서 멈춤, 블랙잭도 승리 시 2배, 더블다운 가능 (스플릿·인슈어런스 없음)
const cardRank = c => c % 13 + 1;
function handVal(cards) {
  let t = 0, a = 0;
  for (const c of cards) { const r = cardRank(c); if (r === 1) { a++; t += 11; } else t += r > 10 ? 10 : r; }
  while (t > 21 && a > 0) { t -= 10; a--; }
  return t;
}
const isNatural = cards => cards.length === 2 && handVal(cards) === 21;
function newDeck() {
  const d = [];
  for (let k = 0; k < 6; k++) for (let i = 0; i < 52; i++) d.push(i);
  for (let i = d.length - 1; i > 0; i--) { const j = randomInt(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  return d.slice(0, 60);
}
function bjView(g, final, extra = {}, version = null) {
  return { game: 'bj', roundId:g.roundId??'legacy', version, bet: g.bet, doubled: !!g.dbl, canDouble: !final && g.p.length === 2 && !g.dbl,
    player: g.p, pv: handVal(g.p), dealer: final ? g.d : [g.d[0], -1], dv: final ? handVal(g.d) : handVal([g.d[0]]), final, ...extra };
}
// 딜러가 뽑고 정산. 같은 판을 두 번 정산하지 않도록 지운 쪽만 칩을 받음
async function bjFinish(mine, cur, g, forced) {
  if (!forced) while (handVal(g.d) < 17) g.d.push(g.deck.pop());
  const pv = handVal(g.p), dv = handVal(g.d);
  let result, payout = 0;
  if (forced) { result = forced.result; payout = forced.payout; }
  else if (pv > 21) result = 'bust';
  else if (dv > 21 || pv > dv) { result = 'win'; payout = g.bet * HOUSE_WIN_MULT; }
  else if (pv === dv) { result = 'push'; payout = g.bet; }
  else result = 'lose';
  payout=await loanWinPayout(mine,g.bet,eventPayout(g.bet,payout,g.boost));
  if(!(await soloHistory(mine,'bj',g.bet,payout,result,cur,'bj')))return null;
  return { result, payout, net: payout - g.bet, boosted:!!g.boost };
}

// 룰렛: 유럽식(0~36). 배수는 원금 포함
const RL_RED = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
const rlColor = n => n === 0 ? 'green' : RL_RED.has(n) ? 'red' : 'black';
const RL_TYPES = {
  red: n => RL_RED.has(n), black: n => n > 0 && !RL_RED.has(n),
  odd: n => n > 0 && n % 2 === 1, even: n => n > 0 && n % 2 === 0,
  low: n => n >= 1 && n <= 18, high: n => n >= 19,
  d1: n => n >= 1 && n <= 12, d2: n => n >= 13 && n <= 24, d3: n => n >= 25,
  c1: n => n > 0 && n % 3 === 1, c2: n => n > 0 && n % 3 === 2, c3: n => n > 0 && n % 3 === 0,
};

// 야추 1인: 점수표 한 칸씩의 값이 말이 되는지 확인 (주사위는 화면에서 굴려서, 서버는 점수표만 확인)
function validYz(s) {
  if (!Array.isArray(s) || s.length !== 13) return false;
  return s.every((v, i) => {
    if (v === null) return false; // 13칸을 다 채워야 정산
    if (!Number.isInteger(v) || v < 0) return false;
    // 화면의 calc(): 야추 칸이 50점이면 이후 야추는 빈 칸 어디든 50점 기록 가능.
    // 상단 6칸도 포함하므로 일반 상단 점수 제한보다 먼저 검사한다.
    if (v === 50) return i === 11 || s[11] === 50;
    if (i < 6) return v % (i + 1) === 0 && v <= 5 * (i + 1);
    if (i === 6 || i === 7) return v === 0 || (v >= 5 && v <= 30);
    if (i === 8) return v === 0 || v === 25;
    if (i === 9) return v === 0 || v === 30;
    if (i === 10) return v === 0 || v === 40;
    if (i === 11) return v === 0;
    return v >= 5 && v <= 30; // 찬스
  });
}

async function playGame(act, q, me, mine) {
  const big = (game, net) => net >= 1000 ? logAct({ user: me, action: `${game} 큰 승리`, detail: { net } }) : null;
  const bet = Number(q.bet);

  // 경마: 9마리 순위는 균등 무작위. 한 판 최대 두 마리, 각각의 순위로 정산.
  if(act==='horse_state'||act==='horse_race'){
    const db=ENV.DB;
    const view=g=>{
      if(!g)return null;
      const order=JSON.parse(g.finish_order),legacy=!g.bets;
      // 이전 단일 배팅의 확정 지급액을 소급 변경하지 않는다.
      const bets=legacy?[{horse:g.horse,bet:g.bet,rank:order.indexOf(g.horse)+1,mult:g.horse===order[0]?2:0,payout:g.payout,net:g.payout-g.bet}]:JSON.parse(g.bets);
      return {id:g.id,bet:g.bet,bets,horse:bets[0].horse,order,winner:order[0],win:g.payout>g.bet,payout:g.payout,net:g.payout-g.bet,boosted:!!g.boost,legacy};
    };
    const response=async g=>reply({round:view(g),chips:await chipsOf(mine)});
    if(act==='horse_state'){
      const [current,old]=await Promise.all([
        db.prepare("SELECT * FROM horse_multi_rounds WHERE uid=? ORDER BY at DESC,id DESC LIMIT 1").bind(mine).first(),
        db.prepare("SELECT * FROM horse_rounds WHERE uid=? ORDER BY at DESC,id DESC LIMIT 1").bind(mine).first()
      ]);
      return response(current&&(!old||current.at>=old.at)?current:old);
    }
    const request=String(q.request??''),input=Array.isArray(q.bets)?q.bets:(!Object.hasOwn(q,'bets')?[{horse:q.horse,bet:q.bet}]:[]);
    if(!/^[a-z0-9]{8,40}$/.test(request)||input.length<1||input.length>2||input.some(x=>!x||!Number.isInteger(x.horse)||x.horse<1||x.horse>9||!Number.isInteger(x.bet)||!okBet(x.bet))||new Set(input.map(x=>x.horse)).size!==input.length)return fail('서로 다른 말 1~2마리와 배팅 금액을 확인해 주세요.');
    const total=input.reduce((n,x)=>n+x.bet,0);
    if(!okBet(total))return fail(`두 말의 배팅 합계는 최대 ${MAX_BET}칩이에요.`);
    const byRequest=()=>db.prepare("SELECT * FROM horse_multi_rounds WHERE uid=? AND request=?").bind(mine,request).first();
    const old=await byRequest()??await db.prepare("SELECT * FROM horse_rounds WHERE uid=? AND request=?").bind(mine,request).first();if(old)return response(old);
    const order=Array.from({length:9},(_,i)=>i+1);
    for(let i=order.length-1;i>0;i--){const j=randomInt(i+1);[order[i],order[j]]=[order[j],order[i]];}
    const boost=await hasEffect(mine,'boost'),bets=[];
    for(const x of input){
      const rank=order.indexOf(x.horse)+1,mult=rank===1?3:rank===2?2:rank===3?1:0;
      const payout=await loanWinPayout(mine,x.bet,eventPayout(x.bet,x.bet*mult,boost));
      bets.push({horse:x.horse,bet:x.bet,rank,mult,payout,net:payout-x.bet});
    }
    const payout=bets.reduce((n,x)=>n+x.payout,0);
    await db.prepare("INSERT OR IGNORE INTO horse_multi_rounds(id,uid,request,bet,bets,finish_order,boost,payout,at) SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=?)").bind(randomBytes(16).toString('hex'),mine,request,total,JSON.stringify(bets),JSON.stringify(order),boost?1:0,payout,Date.now(),mine,total).run();
    const g=await byRequest();if(!g)return fail('칩이 모자라요.');
    return response(g);
  }

  // 홀짝: 배팅과 비공개 주사위를 원자적으로 보관하고, 고른 뒤에만 공개·정산.
  if(act.startsWith('odd_')){
    const db=ENV.DB;
    const active=()=>db.prepare("SELECT * FROM odd_rounds WHERE uid=? AND choice IS NULL").bind(mine).first();
    const byId=id=>db.prepare("SELECT * FROM odd_rounds WHERE uid=? AND id=?").bind(mine,id).first();
    const byRequest=id=>db.prepare("SELECT * FROM odd_rounds WHERE uid=? AND request=?").bind(mine,id).first();
    const view=g=>{
      if(!g)return null;
      const base={id:g.id,bet:g.bet,boosted:!!g.boost,final:g.choice!=null};
      if(g.choice==null)return base;
      const total=g.d1+g.d2,parity=total%2===0?'even':'odd';
      return {...base,dice:[g.d1,g.d2],total,parity,choice:g.choice,win:g.choice===parity,payout:g.payout,net:g.payout-g.bet};
    };
    const response=async g=>reply({round:view(g),chips:await chipsOf(mine)});
    if(act==='odd_state')return response(await active()??await db.prepare("SELECT * FROM odd_rounds WHERE uid=? AND choice IS NOT NULL ORDER BY finished DESC,created DESC,id DESC LIMIT 1").bind(mine).first());
    if(act==='odd_start'){
      const request=String(q.request??'');
      if(!/^[a-z0-9]{8,40}$/.test(request)||!okBet(bet))return fail(`배팅은 1~${MAX_BET}칩이에요.`);
      const existing=await byRequest(request)??await active();if(existing)return response(existing);
      const id=randomBytes(16).toString('hex'),boost=await hasEffect(mine,'boost');
      await db.prepare("INSERT OR IGNORE INTO odd_rounds(id,uid,request,bet,d1,d2,boost,created) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=?)")
        .bind(id,mine,request,bet,randomInt(1,7),randomInt(1,7),boost?1:0,Date.now(),mine,bet).run();
      const g=await byRequest(request)??await active();if(!g)return fail('칩이 모자라요.');
      return response(g);
    }
    if(act==='odd_choose'){
      const id=String(q.id??''),choice=q.choice;
      if(!/^[0-9a-f]{32}$/.test(id)||!['odd','even'].includes(choice))return fail('홀 또는 짝을 선택해 주세요.');
      const g=await byId(id);if(!g)return fail('진행 중인 판이 없어요.');
      if(g.choice!=null)return response(g);
      const hit=(g.d1+g.d2)%2===(choice==='odd'?1:0);
      const payout=await loanWinPayout(mine,g.bet,eventPayout(g.bet,hit?g.bet*HOUSE_WIN_MULT:0,!!g.boost));
      await db.prepare("UPDATE odd_rounds SET choice=?,payout=?,finished=? WHERE uid=? AND id=? AND choice IS NULL").bind(choice,payout,Date.now(),mine,id).run();
      return response(await byId(id));
    }
    return fail('알 수 없는 요청이에요.');
  }

  // ── 슬롯머신 ──
  if(act==='slot_state')return reply({slotQuota:await slotQuota(mine),chips:await chipsOf(mine)});
  if (act === 'slot_spin') {
    if (!okBet(bet)) return fail(`배팅은 1~${MAX_BET}칩이에요.`);
    const db=ENV.DB,request=q.request==null?randomBytes(12).toString('hex'):String(q.request);
    if(!/^[a-z0-9]{8,40}$/.test(request))return fail('스핀 요청을 확인해 주세요.');
    const byRequest=()=>db.prepare('SELECT * FROM slot_rounds WHERE uid=? AND request=?').bind(mine,request).first();
    const respond=async r=>reply({reels:JSON.parse(r.reels),mult:r.mult,payout:r.payout,boosted:!!r.boost,net:r.payout-r.bet,chips:await chipsOf(mine),slotQuota:await slotQuota(mine)});
    const old=await byRequest();if(old)return old.bet===bet?respond(old):fail('이미 처리된 스핀 요청이에요.',409);
    const boosted=await hasEffect(mine,'boost'),reels=[pickSymbol(),pickSymbol(),pickSymbol()],mult=slotMult(reels),payout=await loanWinPayout(mine,bet,eventPayout(bet,bet*mult,boosted));
    // Existing and new same-day history count; SQL gate and debit/payout run atomically.
    const timing=logDayWindow();const inserted=await db.prepare(`INSERT OR IGNORE INTO slot_rounds(id,uid,request,bet,reels,mult,boost,payout,at)
      SELECT ?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=?)
      AND (SELECT COUNT(*) FROM game_history WHERE uid=? AND game='slot' AND at>=? AND at<? AND counted=1)<?`)
      .bind(randomBytes(16).toString('hex'),mine,request,bet,JSON.stringify(reels),mult,boosted?1:0,payout,timing.now,mine,bet,mine,timing.dayStart,timing.nextResetAt,SLOT_DAY_LIMIT).run();
    const saved=await byRequest();if(saved){if(saved.bet!==bet)return fail('이미 처리된 스핀 요청이에요.',409);if(changed(inserted))await big('슬롯머신',saved.payout-saved.bet);return respond(saved);}
    if(!(await slotQuota(mine)).remaining)return fail('슬롯머신은 하루 100회까지 가능해요. 자정에 초기화돼요.',429);
    return fail('칩이 모자라요.');
  }

  // ── 블랙잭 ── 같은 화면에서 발송한 중복 클릭은 상태 버전으로 거절.
  if (act === 'bj_state' || act === 'bj_start' || act === 'bj_hit' || act === 'bj_stand' || act === 'bj_double') {
    const db=ENV.DB;
    const byRequest=req=>db.prepare('SELECT * FROM bj_start_requests WHERE uid=? AND request=?').bind(mine,req).first();
    const respond=async v=>reply({...v,chips:await chipsOf(mine),dealerQuota:await dealerQuota(mine,'bj')});
    const show=async cur=>{
      if(!cur)return null;
      const g=cur.data,pn=isNatural(g.p),dn=isNatural(g.d);
      if(!pn&&!dn)return bjView(g,false,{},cur.ver);
      const forced=pn&&dn?{result:'push',payout:g.bet}:pn?{result:'blackjack',payout:g.bet*HOUSE_WIN_MULT}:{result:'lose',payout:0};
      return settle(cur,g,forced);
    };
    const settle=async(cur,g,forced)=>{
      const r=await bjFinish(mine,cur,g,forced);
      if(!r)return null;
      const v=bjView(g,true,r,cur.ver);
      if(g.request)await db.prepare('UPDATE bj_start_requests SET result=? WHERE uid=? AND request=? AND round_id=?').bind(JSON.stringify(v),mine,g.request,g.roundId).run();
      await big('블랙잭',r.net);return v;
    };
    if(act==='bj_state'){
      const cur=await gsGet(mine,'bj'),v=await show(cur);
      return respond({active:v});
    }
    if(act==='bj_start'){
      const request=q.request===undefined?randomBytes(12).toString('hex'):String(q.request);
      if(!/^[a-z0-9]{8,40}$/.test(request)||!okBet(bet))return fail(`배팅은 1~${MAX_BET}칩이에요.`);
      const old=await byRequest(request);
      if(old?.result)return respond(JSON.parse(old.result));
      let cur=await gsGet(mine,'bj');
      if(cur){const v=await show(cur);if(v)return respond({...v,resumed:true});const settled=await byRequest(request);return settled?.result?respond(JSON.parse(settled.result)):fail('이미 처리된 선택이에요. 현재 카드를 확인해 주세요.',409);}
      if(old)return fail('이미 처리된 카드 받기 요청이에요. 다시 확인해 주세요.');
      // 요청 기록과 초기 판 생성·칩 차감은 D1 트리거 한 번으로 처리한다.
      const deck=newDeck(),p1=deck.pop(),d1=deck.pop(),p2=deck.pop(),d2=deck.pop();
      const g={bet,deck,p:[p1,p2],d:[d1,d2],dbl:false,boost:await hasEffect(mine,'boost'),roundId:randomBytes(12).toString('hex'),request,...await dealerStartQuota(mine)};
      await db.prepare("INSERT OR IGNORE INTO bj_start_requests(uid,request,round_id,bet,data,at) SELECT ?,?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM gstate WHERE uid=? AND game='bj') AND EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=?) AND COALESCE((SELECT n FROM plays WHERE uid=? AND day=? AND game='bj'),0)<?")
        .bind(mine,request,g.roundId,bet,JSON.stringify(g),Date.now(),mine,mine,bet,mine,g.quotaDay,g.quotaLimit).run();
      const saved=await byRequest(request);
      if(saved?.result)return respond(JSON.parse(saved.result));
      cur=await gsGet(mine,'bj');
      if(cur){const v=await show(cur);if(v)return respond(v);}
      const finished=await byRequest(request);
      if(finished?.result)return respond(JSON.parse(finished.result));
      const quota=await dealerQuota(mine,'bj');
      if(!saved && !quota.remaining)return dealerLimitError('bj',quota.limit);
      return fail(saved?'이미 처리된 카드 받기 요청이에요. 다시 확인해 주세요.':'칩이 모자라거나 이미 진행 중인 판이 있어요.');
    }
    const cur=await gsGet(mine,'bj');
    if(!cur)return fail('진행 중인 판이 없어요.');
    const g=cur.data;
    // 구버전에서 시작한 판은 이어갈 수 있지만, 새 판은 정확한 판 ID와 상태 버전 필수.
    if((g.roundId||q.roundId!==undefined||q.version!==undefined)&&(q.roundId!==(g.roundId??'legacy')||q.version!==cur.ver))return fail('이미 처리된 선택이에요. 현재 카드를 확인해 주세요.',409);
    if(isNatural(g.p)||isNatural(g.d)){const v=await show(cur);return v?respond(v):fail('이미 끝난 판이에요.');}
    let extra=0;
    if(act==='bj_double'){
      if(g.p.length!==2||g.dbl)return fail('더블다운은 처음 두 장일 때만 할 수 있어요.');
      if(!(await debit(mine,g.bet)))return fail('더블다운할 칩이 모자라요.');
      extra=g.bet;g.bet*=2;g.dbl=true;g.p.push(g.deck.pop());
    }
    if(act==='bj_hit')g.p.push(g.deck.pop());
    if(act==='bj_hit'&&handVal(g.p)<21){
      const ver=await gsSet(mine,'bj',g,cur.ver,cur.raw);
      if(!ver)return fail('이미 처리된 선택이에요. 현재 카드를 확인해 주세요.',409);
      return respond(bjView(g,false,{},ver));
    }
    const v=await settle(cur,g);
    if(!v){await credit(mine,extra);return fail('이미 끝난 판이에요.');}
    return respond(v);
  }

  // ── 섯다 (딜러전): 딜러의 첫 장은 공개 · 동점은 딜러가 이김 · 다이하면 배팅의 절반만 돌려받음 ──
  if (act === 'sd_state' || act === 'sd_start' || act === 'sd_exchange' || act === 'sd_go' || act === 'sd_die') {
    const respond=async v=>reply({...v,chips:await chipsOf(mine),dealerQuota:await dealerQuota(mine,'sd')});
    const sdView = (g, final, extra = {}) => ({ bet: g.bet, player: g.p, pname: sdRank(g.p).name, dealer: final ? g.d : [g.d[0], -1], dname: final ? sdRank(g.d).name : null, exchanged: !!g.exchanged, final, ...extra });
    let cur = await gsGet(mine, 'sd');
    if (act === 'sd_state') return respond({ active: cur ? sdView(cur.data, false) : null });
    if (act === 'sd_start') {
      if (cur) return respond({ ...sdView(cur.data, false), resumed: true });
      if (!okBet(bet)) return fail(`배팅은 1~${MAX_BET}칩이에요.`);
      const d = sdDeck(), g = { bet, boost:await hasEffect(mine,'boost'), roundId: randomBytes(12).toString('hex'), p: [d.pop(), d.pop()], d: [d.pop(), d.pop()], pool: d, exchanged: false, ...await dealerStartQuota(mine) };
      const started=await ENV.DB.prepare("INSERT OR IGNORE INTO gstate(uid,game,ver,data) SELECT ?,'sd',1,? WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=? AND chips>=?) AND COALESCE((SELECT n FROM plays WHERE uid=? AND day=? AND game='sd'),0)<?")
        .bind(mine,JSON.stringify(g),mine,bet,mine,g.quotaDay,g.quotaLimit).run();
      if(!changed(started)){
        cur=await gsGet(mine,'sd');if(cur)return respond({...sdView(cur.data,false),resumed:true});
        const quota=await dealerQuota(mine,'sd');
        if(!quota.remaining)return dealerLimitError('sd',quota.limit);
        return fail('칩이 모자라요.');
      }
      return respond(sdView(g,false));
    }
    if (!cur) return fail('진행 중인 판이 없어요.');
    const g = cur.data;
    if (act === 'sd_exchange') {
      if (g.exchanged) return fail('패 교환은 한 판에 한 번만 가능해요.');
      if (q.index !== 0 && q.index !== 1) return fail('교환할 패 한 장을 골라 주세요.');
      // 이전 버전에서 시작한 판도 현재 배분된 패를 제외한 더미로 이어서 진행.
      g.pool ??= sdDeck().filter(c => !g.p.includes(c) && !g.d.includes(c));
      if (!g.pool.length) return fail('교환할 패가 없어요.');
      g.p[q.index] = g.pool.pop(); // 버린 패는 다시 더미에 넣지 않음
      g.exchanged = true;
      if (!(await gsSet(mine, 'sd', g, cur.ver))) return fail('패 상태가 바뀌었어요. 다시 확인해 주세요.');
      return respond(sdView(g,false));
    }
    let result, payout = 0;
    if (act === 'sd_die') { result = 'die'; payout = Math.floor(g.bet / 2); }
    else {
      const w = sdWinners({ p: g.p, d: g.d }, ['p', 'd']);
      if (w.length === 1 && w[0] === 'p') { result = 'win'; payout = g.bet * HOUSE_WIN_MULT; } else result = w.length === 2 ? 'tie' : 'lose';
    }
    payout=await loanWinPayout(mine,g.bet,eventPayout(g.bet,payout,g.boost));
    if(!(await soloHistory(mine,'sd',g.bet,payout,result,cur,'sd')))return fail('이미 끝난 판이거나 패 상태가 바뀌었어요. 다시 확인해 주세요.');
    await big('섯다', payout - g.bet);
    return respond({ ...sdView(g, act === 'sd_go', { result, payout, boosted:!!g.boost, net: payout - g.bet }), final: true, dealer: act === 'sd_go' ? g.d : [g.d[0], -1], dname: act === 'sd_go' ? sdRank(g.d).name : null });
  }

  // ── 룰렛 ──
  if (act === 'rl_spin') {
    const bets = q.bets;
    if (!Array.isArray(bets) || !bets.length || bets.length > 40) return fail('배팅을 확인해 주세요.');
    let total = 0;
    for (const b of bets) {
      const okType = b && (b.t === 'n' ? Number.isInteger(b.v) && b.v >= 0 && b.v <= 36 : Object.hasOwn(RL_TYPES, b.t));
      if (!okType || !Number.isInteger(b.a) || b.a < 1) return fail('배팅을 확인해 주세요.');
      total += b.a;
    }
    if (total > MAX_BET) return fail(`한 판에 ${MAX_BET}칩까지만 걸 수 있어요.`);
    if (!(await debit(mine, total))) return fail('칩이 모자라요.');
    const n = randomInt(37);
    let payout = 0;
    const wins = [];
    for (const b of bets) {
      const matched = b.t === 'n' ? b.v === n : RL_TYPES[b.t](n);
      if (matched) { const pay = b.a * HOUSE_WIN_MULT; payout += pay; wins.push({ t: b.t, v: b.v ?? null, a: b.a, pay }); }
    }
    const boosted=await hasEffect(mine,'boost'); payout=await loanWinPayout(mine,total,eventPayout(total,payout,boosted));
    await soloHistory(mine,'rl',total,payout);
    await big('룰렛', payout - total);
    return reply({ n, color: rlColor(n), wins, total, payout, boosted, net: payout - total, chips: await chipsOf(mine) });
  }

  // ── 딜러와 러시안룰렛: 6칸 중 한 칸이 꽝, 번갈아 당기고 걸린 쪽이 짐. 이기면 3배 ──
  if (act === 'rd_status') {
    const cur = await gsGet(mine, 'rd');
    const used=await playsUsed(mine,'rd');
    return reply({ unlimited:false, used, limit: DEALER_DAY, remaining: Math.max(0, DEALER_DAY - used), maxBet: MAX_BET, active: cur ? { bet: cur.data.bet, n: cur.data.n } : null, chips: await chipsOf(mine) });
  }
  if (act === 'rd_start') {
    const cur = await gsGet(mine, 'rd');
    if (cur) return reply({ ok: true, resumed: true, bet: cur.data.bet, n: cur.data.n, chips: await chipsOf(mine) });
    if (!okBet(bet)) return fail(`딜러전은 한 번에 최대 ${MAX_BET}칩까지만 걸 수 있어요.`);
    if (!(await usePlay(mine, 'rd', DEALER_DAY))) return fail(`딜러와 하는 러시안룰렛은 하루 ${DEALER_DAY}번까지만 할 수 있어요. 내일 다시 와 주세요!`, 429);
    if (!(await debit(mine, bet))) {
      await ENV.DB.prepare('UPDATE plays SET n = n - 1 WHERE uid = ? AND day = ? AND game = ?').bind(mine, kstDay(), 'rd').run();
      return fail('칩이 모자라요.');
    }
    if (!(await gsSet(mine, 'rd', { bet, hit: randomInt(6), n: 0, boost:await hasEffect(mine,'boost') }, 0))) { await ENV.DB.prepare('UPDATE plays SET n=MAX(0,n-1) WHERE uid=? AND day=? AND game=?').bind(mine,kstDay(),'rd').run(); await credit(mine, bet); return fail('이미 진행 중인 판이 있어요.'); }
    return reply({ ok: true, bet, n: 0, chips: await chipsOf(mine) });
  }
  if (act === 'rd_pull') {
    const cur = await gsGet(mine, 'rd');
    if (!cur) return fail('진행 중인 판이 없어요.');
    const g = cur.data, events = [];
    if (g.n === g.hit) { // 내가 걸림
      const payout=eventPayout(g.bet,0,g.boost);if(!(await soloHistory(mine,'rr',g.bet,payout,'lose',cur,'rd')))return fail('이미 끝난 판이에요.');
      return reply({ events: [{ who: 'me', hit: true }], done:true, win:false,payout,net:payout-g.bet,boosted:!!g.boost,left:6-g.n,chips:await chipsOf(mine) });
    }
    g.n++; events.push({ who: 'me', hit: false });
    if (g.n === g.hit) { // 딜러가 걸림
      events.push({ who: 'dealer', hit: true });
      const payout = await loanWinPayout(mine,g.bet,eventPayout(g.bet,g.bet * 3,g.boost));
      if(!(await soloHistory(mine,'rr',g.bet,payout,'win',cur,'rd')))return fail('이미 끝난 판이에요.');
      await big('러시안룰렛', payout - g.bet);
      return reply({ events, done: true, win: true, payout, net:payout-g.bet,boosted:!!g.boost,left: 6 - g.n, chips: await chipsOf(mine) });
    }
    g.n++; events.push({ who: 'dealer', hit: false });
    if (!(await gsSet(mine, 'rd', g, cur.ver))) return fail('잠시 뒤에 다시 해 주세요.');
    return reply({ events, done: false, left: 6 - g.n, chips: await chipsOf(mine) });
  }
  if (act === 'rd_quit') { // 중간에 그만두면 건 칩은 잃음
    const cur = await gsGet(mine, 'rd');
    let payout=0; if(cur){const p=eventPayout(cur.data.bet,0,cur.data.boost);if(await soloHistory(mine,'rr',cur.data.bet,p,'forfeit',cur,'rd',0))payout=p;}
    return reply({ ok:true,payout,net:cur?payout-cur.data.bet:0,chips:await chipsOf(mine) });
  }

  // ── 야추 1인: 코인을 걸고 혼자 13칸을 채움. 300점↑ 2배 · 270점↑ 원금 · 그 아래는 잃음 ──
  if (act === 'yzs_start') {
    if (!okBet(bet)) return fail(`배팅은 1~${MAX_BET}칩이에요.`);
    if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
    const old=await gsGet(mine,'yzs');
    if(old) await soloHistory(mine,'yz',old.data.bet,eventPayout(old.data.bet,0,old.data.boost),'forfeit',old,'yzs',0);
    await gsPut(mine, 'yzs', { bet, at: Date.now(), boost:await hasEffect(mine,'boost') }); // 전에 끝내지 않은 판이 있으면 그 판은 진 것
    return reply({ ok: true, chips: await chipsOf(mine) });
  }
  if (act === 'yzs_end') {
    const cur = await gsGet(mine, 'yzs');
    if (!cur) return fail('진행 중인 판이 없어요.');
    const forfeit = q.forfeit === true || !validYz(q.s) || Date.now() - cur.data.at < 25e3; // 너무 빨리 끝낸 판도 인정하지 않음
    const total = forfeit ? 0 : yzTotal(q.s);
    const bet_ = cur.data.bet, payout = await loanWinPayout(mine,bet_,eventPayout(bet_,total >= 300 ? bet_ * HOUSE_WIN_MULT : total >= 270 ? bet_ : 0,cur.data.boost));
    if(!(await soloHistory(mine,'yz',bet_,payout,forfeit?'forfeit':gameResult(bet_,payout),cur,'yzs',forfeit?0:1)))return fail('이미 끝난 판이에요.');
    await big('야추', payout - bet_);
    return reply({ total, payout, boosted:!!cur.data.boost, net: payout - bet_, result: total >= 300 ? 'win' : total >= 270 ? 'push' : 'lose', forfeit, chips: await chipsOf(mine) });
  }
  return fail('알 수 없는 요청이에요.');
}

// 러시안룰렛: 기록은 한 번 쓰면 바꾸지 않아서(onlyIfNew) 동시에 눌러도 먼저 저장된 것만 인정됨
//  rr/<id>/head 도전장 · rr/<id>/answer 수락·취소 · rr/<id>/move/<n> n번째 방아쇠
const DAY = 24 * 3600e3, OPEN_MAX = 5;
async function roulette(q, me, store, read) {
  const once = (k, v) => store.setJSON(k, v, { onlyIfNew: true });
  const mine = key(me), id = String(q.id ?? '');
  const other = (head, name) => (head.a === name ? head.b : head.a);

  // 지금 상태를 계산. 하루 넘게 답이 없는 도전은 취소, 하루 넘게 안 당긴 사람은 패배
  async function state(mid) {
    const head = await read(`rr/${mid}/head`);
    if (!head || (head.a !== me && head.b !== me)) return null;
    const m = { id: mid, a: head.a, b: head.b, bet: head.bet, me, n: 0, status: 'invite' };
    let answer = await read(`rr/${mid}/answer`);
    if (!answer && Date.now() - head.at > DAY) {
      await once(`rr/${mid}/answer`, { type: 'cancel', at: Date.now() });
      answer = await read(`rr/${mid}/answer`);
    }
    if (!answer) return m;
    if (answer.type !== 'accept') return { ...m, status: 'cancel' };
    let last = answer.at;
    for (let n = 0; n < 6; n++) {
      const turn = n % 2 ? head.b : head.a;
      let move = await read(`rr/${mid}/move/${n}`);
      if (!move && Date.now() - last > DAY) {
        await once(`rr/${mid}/move/${n}`, { loser: turn, at: Date.now() });
        move = await read(`rr/${mid}/move/${n}`);
      }
      if (!move) return { ...m, status: 'play', n, turn };
      const loser = move.loser ?? (n === answer.hit ? turn : null);
      if (loser) {
        const winner=other(head,loser),at=move.at;
        await ENV.DB.batch([head.a,head.b].map(name=>{const uid=key(name),id=`rr/${mid}/paid/${uid}`;return ENV.DB.prepare("INSERT OR IGNORE INTO game_history(id,uid,game,mode,bet,result,at,counted) SELECT ?,?,'rr','pvp',?,?,?,1 WHERE EXISTS(SELECT 1 FROM wallet WHERE uid=?) AND NOT EXISTS(SELECT 1 FROM kv WHERE k=?) AND NOT EXISTS(SELECT 1 FROM game_item_settlements WHERE k=?)").bind(id,uid,head.bet,name===winner?'win':'lose',at,uid,id,id)}));
        return { ...m, status: 'done', n, winner, shot: !move.loser,finishedAt:at };
      } // shot: 탄에 맞아 끝남 (포기·시간 초과는 아님)
      last = move.at;
    }
    return { ...m, status: 'cancel' };
  }

  if (q.do === 'rr_list') {
    const { blobs } = await store.list({ prefix: `rrof/${mine}/` });
    const matches = (await Promise.all(blobs.slice(0, 40).map(b => state(b.key.split('/').pop())))).filter(Boolean);
    return reply({ matches });
  }

  if (q.do === 'rr_invite') {
    const to = clean(q.to), bet = Number(q.bet);
    if(await anyLoanOverdue([me,to]))return fail(LOAN_BLOCK);
    if (!/^[a-z0-9]{8,40}$/.test(id)) return fail('요청이 올바르지 않아요.');
    if (!Number.isInteger(bet) || bet < 1 || bet > 200) return fail('배팅금은 1~200코인이에요.'); // 카지노 배팅 한도
    if (to === me) return fail('자기 자신과는 할 수 없어요.');
    if (!to || !(await read(`user/${key(to)}`))) return fail('그런 이름의 사람이 없어요.', 404);
    if(!await canStartTogether([me,to]))return fail(HOURS_PVP,403);
    const mid = `${mine}-${id}`;
    if (!(await read(`rr/${mid}/head`))) {
      const { blobs } = await store.list({ prefix: `rrof/${mine}/` });
      if (blobs.length >= OPEN_MAX) return fail('진행 중인 대결이 너무 많아요.');
      if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
      const made = await once(`rr/${mid}/head`, { a: me, b: to, bet, boost:await hasEffect(mine,'boost'),at: Date.now() });
      if (!made.modified) await credit(mine, bet);
    }
    await once(`rrof/${mine}/${mid}`, 1);
    await once(`rrof/${key(to)}/${mid}`, 1);
    return reply({ ok: true });
  }

  if (!/^[0-9a-f]+-[a-z0-9]{8,40}$/.test(id)) return fail('없는 대결이에요.', 404);
  let m = await state(id);
  if (!m) return fail('없는 대결이에요.', 404);

  if (q.do === 'rr_accept') {
    if(await anyLoanOverdue([m.a,m.b]))return fail(LOAN_BLOCK);
    if (m.b !== me) return fail('받을 수 없는 도전이에요.');
    if (m.status === 'invite') {
      if(!await canStartTogether([m.a,m.b]))return fail(HOURS_PVP,403);
      if (!(await debit(mine, m.bet))) return fail('칩이 모자라요.');
      const done = await once(`rr/${id}/answer`, { type: 'accept', hit: randomInt(6),boost:await hasEffect(mine,'boost'),at:Date.now() });
      if (!done.modified) await credit(mine, m.bet); // 그 사이 취소됐으면 돌려줌
    }
    if ((await read(`rr/${id}/answer`))?.type !== 'accept') return fail('이미 취소된 도전이에요.');
    return reply({ ok: true });
  }
  if (q.do === 'rr_cancel') {
    if (m.status === 'invite') await once(`rr/${id}/answer`, { type: 'cancel', at: Date.now() });
    if ((await state(id)).status === 'play') return fail('이미 시작된 대결이에요.');
    return reply({ ok: true });
  }
  if (q.do === 'rr_pull' || q.do === 'rr_forfeit') {
    if (m.status === 'play') {
      if (q.do === 'rr_forfeit') await once(`rr/${id}/move/${m.n}`, { loser: me, at: Date.now() });
      else if (m.turn === me && q.n === m.n) await once(`rr/${id}/move/${m.n}`, { at: Date.now() });
      m = await state(id);
    }
    return reply({ match: m }); // 꽝의 위치는 보내지 않음
  }
  if (q.do === 'rr_get') return reply({ match: m });

  // 정산: 끝난 판의 코인은 한 사람당 한 번, 한 기기에서만
  const sk = `rr/${id}/paid/${mine}`;
  if (m.status !== 'done' && m.status !== 'cancel') return fail('아직 끝나지 않았어요.');
  if (q.do === 'rr_settle') {
    const head=await read(`rr/${id}/head`),accept=await read(`rr/${id}/answer`);
    const boost=m.a===me?head?.boost:accept?.boost;
    const payout=m.status==='done'?await loanWinPayout(mine,m.bet,eventPayout(m.bet,m.winner===me?m.bet*2:0,boost)):(m.a===me?m.bet:0);
    const ok=!(await read(sk))&&await paidOnce(sk,mine,payout,m.status==='done'?{game:'rr',mode:'pvp',bet:m.bet,result:m.winner===me?'win':'lose',at:m.finishedAt??Date.now(),counted:1}:null);
    if(ok) await once(sk,{at:Date.now()});
    return reply({ok,payout:ok?payout:0,net:ok?payout-m.bet:0,chips:await chipsOf(mine)});
  }
  if (q.do === 'rr_ack') {
    if (await read(sk) || await ENV.DB.prepare('SELECT 1 AS ok FROM game_item_settlements WHERE k=?').bind(sk).first()) await store.delete(`rrof/${mine}/${id}`);
    return reply({ ok: true });
  }
  return fail('알 수 없는 요청이에요.');
}
// ───────── 게임 방: 한글 비(2인), 루미큐브(2~4인) ─────────
//  gm/<id>/s/<번호> 에 상태를 차례로 쌓음. 같은 번호는 먼저 저장한 쪽만 인정(onlyIfNew)해서 동시에 눌러도 안전
const SIZE = { yz: 2, tile: 4, bj: 4, sd: 4, rr: 3, curse: 3, horse: 6 }; // yz: 각자 따로 하고 점수를 겨룸
const YZ_IDLE_MS = 5 * 60e3; // 야추 대결: 5분 동안 아무 진전이 없으면 뒤처진 쪽이 짐
const WAIT_MS = 3600e3, RAIN_MS = 24 * 3600e3, TURN_MS = 60e3, COUNT_MS = 5000, MISS_MAX = 3, FIRST_MELD = 30, ROOM_MAX = 5;

// 타일 0~103: 색 4 × 숫자 13 × 2벌, 104·105: 조커
const isJoker = t => t >= 104;
const numOf = t => (t % 13) + 1;
const colorOf = t => Math.floor((t % 52) / 13);
const points = t => (isJoker(t) ? 30 : numOf(t));
// 올바른 묶음이면 합계, 아니면 0
function setValue(set) {
  if (set.length < 3) return 0;
  const real = set.filter(t => !isJoker(t));
  const nums = real.map(numOf), colors = real.map(colorOf), len = set.length;
  let best = 0;
  if (len <= 4 && nums.every(n => n === nums[0]) && new Set(colors).size === colors.length) best = (nums[0] ?? 13) * len;
  if (len <= 13 && colors.every(c => c === colors[0]) && new Set(nums).size === nums.length) {
    const lo = Math.min(...nums), hi = Math.max(...nums);
    if (hi - lo + 1 <= len) {
      const start = Math.max(1, Math.min(lo, 14 - len)); // 조커는 큰 숫자로 계산
      best = Math.max(best, ((start * 2 + len - 1) * len) / 2);
    }
  }
  return best;
}

const active = s => s.players.filter(p => !s.out.includes(p));

// ───────── 섯다 (화투 20장: 1~10월 × 2장, 1·3·8월의 한 장씩이 광) ─────────
const sdMonth = c => (c % 10) + 1;
const sdGwang = c => c < 10 && [1, 3, 8].includes(c + 1);
function sdDeck() {
  const d = Array.from({ length: 20 }, (_, i) => i);
  for (let i = d.length - 1; i > 0; i--) { const j = randomInt(i + 1); [d[i], d[j]] = [d[j], d[i]]; }
  return d;
}
// 높을수록 센 패. 광땡 > 장땡 > 땡 > 알리·독사·구삥·장삥·장사·세륙 > 끗
function sdRank(h) {
  const [a, b] = h.map(sdMonth).sort((x, y) => x - y), gw = sdGwang(h[0]) && sdGwang(h[1]);
  if (gw && a === 3 && b === 8) return { r: 1000, name: '38광땡' };
  if (gw && a === 1 && b === 8) return { r: 900, name: '18광땡' };
  if (gw && a === 1 && b === 3) return { r: 890, name: '13광땡' };
  if (a === b) return { r: 600 + a, name: a === 10 ? '장땡' : `${a}땡` };
  const k = `${a}${b}`, sp = { 12: [500, '알리'], 14: [490, '독사'], 19: [480, '구삥'], '110': [470, '장삥'], 410: [460, '장사'], 46: [450, '세륙'] }[k];
  if (sp) return { r: sp[0], name: sp[1] };
  const m = (a + b) % 10;
  const tag = k === '37' ? '땡잡이 · ' : k === '47' ? '암행어사 · ' : '';
  return { r: 300 + m, name: tag + (m === 0 ? '망통' : `${m}끗`) };
}
const sdKind = h => { const [a, b] = h.map(sdMonth).sort((x, y) => x - y); return a === 3 && b === 7 ? 'ddang' : a === 4 && b === 7 ? 'spy' : ''; };
// 승부에 남은 사람들 중 이긴 사람(들). 암행어사는 18·13광땡을, 땡잡이는 1~9땡을 잡음
function sdWinners(hands, who) {
  const rk = Object.fromEntries(who.map(p => [p, sdRank(hands[p]).r]));
  const top = Math.max(...who.map(p => rk[p]));
  const spies = who.filter(p => sdKind(hands[p]) === 'spy'), dd = who.filter(p => sdKind(hands[p]) === 'ddang');
  if ((top === 900 || top === 890) && spies.length) return spies;
  if (top >= 601 && top <= 609 && dd.length) return dd;
  return who.filter(p => rk[p] === top);
}

// ───────── 블랙잭 유저 대결 (딜러 없음: 21에 가장 가까운 사람이 판돈을 가져감) ─────────
const bjAlive = s => active(s);
function bjStart(s) {
  s.go = s.at = Date.now();
  const deck = [];
  for (let i = 0; i < 52; i++) deck.push(i);
  for (let i = deck.length - 1; i > 0; i--) { const j = randomInt(i + 1); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  s.fin = {};
  for (const p of s.players) s.hands[p] = [deck.pop(), deck.pop()];
  for (const p of s.players) if (handVal(s.hands[p]) === 21) s.fin[p] = true; // 처음 두 장이 21이면 자동으로 멈춤
  s.pool = deck;
  s.turn = s.players.find(p => !s.fin[p]) ?? null;
  s.log = '카드를 두 장씩 받았어요. 첫 장은 다른 사람에게 보이지 않아요.';
  if (!s.turn) bjJudge(s);
}
function bjNext(s) {
  const alive = bjAlive(s);
  if (alive.length === 1) { s.log = '다른 사람이 모두 나가서 남은 사람이 이겼어요.'; return finish(s, alive); }
  let i = s.players.indexOf(s.turn);
  for (let k = 0; k < s.players.length; k++) {
    i = (i + 1) % s.players.length;
    const p = s.players[i];
    if (!s.out.includes(p) && !s.fin[p]) { s.turn = p; s.at = Date.now(); return; }
  }
  bjJudge(s);
}
function bjJudge(s) {
  const alive = bjAlive(s);
  const key = p => { const v = handVal(s.hands[p]); return v > 21 ? -1 : v * 2 + (isNatural(s.hands[p]) ? 1 : 0); };
  let top = Math.max(...alive.map(key)), winners;
  if (top < 0) { // 모두 버스트: 가장 덜 넘은 사람
    const low = Math.min(...alive.map(p => handVal(s.hands[p])));
    winners = alive.filter(p => handVal(s.hands[p]) === low);
    s.log = '모두 버스트! 가장 덜 넘은 사람이 이겼어요.';
  } else {
    winners = alive.filter(p => key(p) === top);
    s.log = winners.length > 1 ? '비겨서 판돈을 나눠 가져요.' : isNatural(s.hands[winners[0]]) ? '블랙잭으로 이겼어요!' : '';
  }
  s.turn = null; s.reveal = true;
  finish(s, winners);
}

// ───────── 섯다 유저 대결 (카드 두 장, 한 장은 공개 · 승부/다이를 동시에 고름) ─────────
function sdStart(s) {
  s.go = s.at = Date.now();
  const d = sdDeck();
  for (const p of s.players) s.hands[p] = [d.pop(), d.pop()];
  s.pool = d;
  s.sdExchanged = [];
  s.dec = {};
  s.log = '카드를 두 장씩 받았어요. 한 장을 교환하거나 승부할지 다이할지 골라요.';
}
function sdSettle(s) {
  const alive = active(s), goers = alive.filter(p => s.dec[p] === 'go');
  if (alive.some(p => !s.dec[p])) return false;
  if (!goers.length) { s.log = '모두 다이! 남은 사람이 판돈을 나눠 가져요.'; s.reveal = false; return finish(s, alive); }
  s.reveal = true;
  const win = goers.length === 1 ? goers : sdWinners(s.hands, goers);
  s.log = goers.length === 1 ? '다른 사람이 모두 다이했어요.' : win.length > 1 ? '비겨서 판돈을 나눠 가져요.' : '';
  finish(s, win);
  return true;
}

// 러시안룰렛 공개 방: 2~3인, 탈락자를 제외하고 마지막 한 사람이 승리.
function rrRoomStart(s) {
  s.rrRound = 1; s.rrStep = 0; s.rrHit = randomInt(6);
  s.turn = s.players[0]; s.rrLast = null;
  s.log = '게임이 시작됐어요.';
}
function rrNextPlayer(s, from) {
  const i = s.players.indexOf(from);
  for (let n = 1; n <= s.players.length; n++) {
    const p = s.players[(i+n) % s.players.length];
    if (!s.out.includes(p)) return p;
  }
  return null;
}
function rrRoomOut(s, who, reason) {
  s.out.push(who);
  s.rrLast = { who, reason };
  s.log = reason === 'hit' ? `${who} 님이 탈락했어요.` : reason === 'timeout' ? `${who} 님이 시간 초과로 탈락했어요.` : `${who} 님이 포기했어요.`;
  const remaining = active(s);
  if (remaining.length === 1) {
    s.turn = null;
    finish(s, remaining);
    return;
  }
  // 탈락자가 나오면 남은 플레이어끼리 다음 라운드. 진행 중인 상대의 차례는 유지.
  const wasTurn = s.turn === who;
  if (wasTurn) s.turn = rrNextPlayer(s, who);
  s.rrRound++; s.rrStep = 0; s.rrHit = randomInt(6); s.at = Date.now();
}
// 괴담 카지노 오리지널 저주탄 룰렛: 봉인석을 발동하는 2~3인 턴제 마법 대결.
const CURSE_ITEMS=['heal','peek','ward','rotate'];
const CURSE_ITEM_NAMES={heal:'회복석',peek:'감시석',ward:'방벽석',rotate:'재봉인석'};
const CURSE_HP=3, CURSE_ITEM_CAP=3, CURSE_REFILL_ROUNDS=4;
function curseLog(s,msg,last=null){
  s.log=msg;s.curse.history.push(msg);if(s.curse.history.length>8)s.curse.history.shift();
  if(last)s.curse.last=last;
}
function curseShuffle(){
  const deck=[1,1,1,0,0,0];
  for(let i=deck.length-1;i>0;i--){const j=randomInt(i+1);[deck[i],deck[j]]=[deck[j],deck[i]];}
  return deck;
}
function curseItem(){return CURSE_ITEMS[randomInt(CURSE_ITEMS.length)];}
function curseStart(s){
  s.go=s.at=Date.now();
  s.turn=s.players[randomInt(s.players.length)];
  s.curse={
    hp:Object.fromEntries(s.players.map(p=>[p,CURSE_HP])),
    shield:Object.fromEntries(s.players.map(p=>[p,false])),
    guardUsed:Object.fromEntries(s.players.map(p=>[p,false])),
    items:Object.fromEntries(s.players.map(p=>[p,[curseItem(),curseItem()]])),
    deck:curseShuffle(),round:1,turnNo:1,used:false,peek:null,history:[],last:null
  };
  curseLog(s,'저주탄 3개와 공포탄 3개를 섞었어요. 아이템은 각자 두 개를 받았어요.');
}
function curseReload(s){
  const c=s.curse;c.deck=curseShuffle();c.round++;
  if(c.round<=CURSE_REFILL_ROUNDS)for(const p of active(s)){if(c.items[p].length<CURSE_ITEM_CAP)c.items[p].push(curseItem());}
  curseLog(s,c.round<=CURSE_REFILL_ROUNDS?'새 봉인석 6개! 생존자에게 아이템을 하나씩 보충해요.':'새 봉인석 6개! 이제 아이템 보충은 없어요.');
}
function curseAdvance(s,from){
  const c=s.curse,remaining=active(s);
  if(remaining.length===1){s.turn=null;finish(s,remaining);return;}
  if(remaining.length===0){s.turn=null;s.status='cancel';return;}
  s.turn=rrNextPlayer(s,from);s.at=Date.now();c.turnNo++;c.used=false;c.peek=null;
  if(!c.deck.length)curseReload(s);
}
function curseOut(s,p,reason){
  const c=s.curse,wasTurn=s.turn===p;c.hp[p]=0;c.shield[p]=false;
  if(!s.out.includes(p))s.out.push(p);
  curseLog(s,`${p} 님이 ${reason==='quit'?'포기':'탈락'}했어요.`,{type:reason,who:p});
  if(active(s).length<=1||wasTurn)curseAdvance(s,p);
}
function curseAttack(s,me,target){
  const c=s.curse,token=c.deck.pop();
  let type='blank';
  if(token===1){
    if(c.shield[target]){c.shield[target]=false;type='blocked';}
    else{c.hp[target]=Math.max(0,c.hp[target]-1);type='hit';if(c.hp[target]===0){s.out.push(target);c.shield[target]=false;}}
  }
  const ended=c.hp[target]===0, label=me===target?`${me} 님이 자신에게 발동`:`${me} → ${target}`;
  curseLog(s,token===0?`${label}: 공포탄! 피해가 없어요.`:type==='blocked'?`${target} 님의 방벽이 저주를 막았어요!`:`${label}: 저주탄! 체력 -1${ended?' · 탈락!':''}`,{type,who:me,target,token,eliminated:ended});
  curseAdvance(s,me);
}
function curseUse(s,me,index){
  const c=s.curse,items=c.items[me];
  if(c.used)return '이번 턴에는 이미 아이템을 사용했어요.';
  if(!Number.isInteger(index)||index<0||index>=items.length)return '보유한 아이템이 아니에요.';
  const kind=items[index];
  if(kind==='heal'&&c.hp[me]>=CURSE_HP)return '체력이 이미 가득 찼어요.';
  if(kind==='ward'&&c.shield[me])return '이미 방벽이 있어요.';
  if(kind==='rotate'&&c.deck.length<2)return '남은 봉인석이 두 개 이상이어야 해요.';
  items.splice(index,1);c.used=true;
  if(kind==='heal')c.hp[me]++;
  else if(kind==='ward')c.shield[me]=true;
  else if(kind==='peek')c.peek={who:me,token:c.deck[c.deck.length-1]};
  else if(kind==='rotate')c.deck.unshift(c.deck.pop());
  curseLog(s,`${me} 님이 ${CURSE_ITEM_NAMES[kind]}을 사용했어요.`,{type:'item',who:me,item:kind});
  return true;
}
function cursePublic(s,me){
  const c=s.curse;if(!c)return null;
  return {hp:c.hp,shield:c.shield,guardUsed:c.guardUsed,round:c.round,turnNo:c.turnNo,
    items:c.items[me]??[],itemCounts:Object.fromEntries(s.players.map(p=>[p,c.items[p]?.length??0])),
    used:s.turn===me&&c.used,peek:c.peek?.who===me&&s.turn===me?c.peek.token:null,
    curseLeft:c.deck.filter(x=>x===1).length,blankLeft:c.deck.filter(x=>x===0).length,
    history:c.history,last:c.last};
}

function finish(s, winners) { if(s.forced&&winners.length!==1){s.status='cancel';s.winners=[];s.log='무승부 · 양쪽 배팅 반환';return;} s.status = 'done'; s.winners = winners; }
function nextTurn(s) {
  const alive = active(s);
  if (alive.length === 1) return finish(s, alive);
  // 더 가져올 패가 없고 모두 넘겼으면 손에 남은 점수가 가장 적은 사람
  if (!s.pool.length && s.passes >= alive.length) {
    const sum = p => s.hands[p].reduce((a, t) => a + points(t), 0), low = Math.min(...alive.map(sum));
    // 상금은 나누지 않음: 점수가 같으면 패가 적은 사람, 그래도 같으면 추첨
    let top = alive.filter(p => sum(p) === low);
    const few = Math.min(...top.map(p => s.hands[p].length));
    top = top.filter(p => s.hands[p].length === few);
    return finish(s, [top[randomInt(top.length)]]);
  }
  let i = s.players.indexOf(s.turn);
  do i = (i + 1) % s.players.length; while (s.out.includes(s.players[i]));
  s.turn = s.players[i];
  s.at = Date.now();
}
function drawTile(s, who) {
  if (s.pool.length) { s.hands[who].push(s.pool.pop()); s.passes = 0; } else s.passes++;
}
const HORSE_PVP_MS=23200, HORSE_PVP_BONUS=200;
function horseRoomPayout(s,name){
  if(s.status==='cancel')return s.bet;
  const i=s.winners.indexOf(name);if(i<0)return 0;
  // Integer chip remainder goes to winners in join order, so the full pot is distributed.
  return Math.floor(s.pot/s.winners.length)+(i<s.pot%s.winners.length?1:0);
}
function start(s) {
  s.status = 'play';
  s.go = Date.now() + COUNT_MS; // 모두가 같은 때에 시작하도록 잠깐 기다렸다가
  s.at = s.go;
  s.pot = s.forced ? 800 : s.bet * s.players.length;
  if(s.game==='horse'){
    s.pot+=HORSE_PVP_BONUS;s.horseOrder=Array.from({length:9},(_,i)=>i+1);
    for(let i=8;i>0;i--){const j=randomInt(i+1);[s.horseOrder[i],s.horseOrder[j]]=[s.horseOrder[j],s.horseOrder[i]];}
    s.seed=randomInt(1,2**31);s.raceMs=HORSE_PVP_MS;return;
  }
  if (s.game === 'bj') return bjStart(s);
  if (s.game === 'sd') return sdStart(s);
  if (s.game === 'rr') return rrRoomStart(s);
  if (s.game === 'curse') return curseStart(s);
  if (s.game === 'yz') s.ys = Object.fromEntries(s.players.map(p => [p, Array(13).fill(null)]));
  if (s.game !== 'tile') { s.seed = randomInt(1, 2 ** 31); return; }
  const pool = Array.from({ length: 106 }, (_, i) => i);
  for (let i = pool.length - 1; i > 0; i--) { const j = randomInt(i + 1); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  for (const p of s.players) s.hands[p] = pool.splice(0, 14);
  s.pool = pool;
  s.turn = s.players[0];
}
// 야추(2인 동시 진행): 칸별 점수를 서버가 보관하고, 서로 같은 칸 수를 채워야 다음 칸으로 갈 수 있음
const yzCount = a => (a || []).filter(v => v !== null && v !== undefined).length;
const yzTotal = a => {
  const x = (a || []).map(v => v ?? 0), up = x.slice(0, 6).reduce((p, c) => p + c, 0);
  return up + (up >= 63 ? 35 : 0) + x.slice(6).reduce((p, c) => p + c, 0);
};
function yzScores(s) { for (const p of s.players) s.scores[p] = yzTotal((s.ys ?? {})[p]); }
function yzJudge(s) {
  yzScores(s);
  const top = Math.max(...s.players.map(p => s.scores[p]));
  const best = s.players.filter(p => s.scores[p] === top);
  if(best.length===s.players.length && best.length>1){
    s.status='done';s.winners=best;s.tie=true;s.log='무승부 · 각자 배팅 반환';return;
  }
  finish(s,best);
}
function judgeRain(s) {
  if (!s.players.every(p => p in s.scores)) return;
  // 아무도 하지 않고 시간이 지났으면 각자 건 코인을 돌려줌
  const order = s.order ?? [];
  if (!order.length) { s.status = 'cancel'; return; }
  const top = Math.max(...s.players.map(p => s.scores[p]));
  // 상금은 나누지 않음: 점수가 같으면 먼저 점수를 낸 사람
  const best = s.players.filter(p => s.scores[p] === top);
  finish(s, [order.find(p => best.includes(p)) ?? best[0]]);
}
// 시간이 지난 일 처리. 바뀌었으면 true
function tick(s) {
  const late = Date.now() - s.at;
  if(s.forced && s.status==='wait'){
    if(late<=DAY)return false;
    const ready=s.players.filter(p=>s.ready?.[p]);
    if(ready.length===1){s.log='야차 준비 시간(24시간) 초과';finish(s,ready);}
    else s.status='cancel';
    return true;
  }
  if (s.status === 'wait' && late > WAIT_MS) { s.status = 'cancel'; return true; }
  if (s.status !== 'play') return false;
  if(s.game==='horse'){if(Date.now()<s.go+HORSE_PVP_MS)return false;finish(s,s.players.filter(p=>s.horsePicks?.[key(p)]===s.horseOrder[0]));return true;}
  if (s.game === 'bj') {
    if (late <= TURN_MS) return false;
    s.fin[s.turn] = true; s.log = `${s.turn} 님이 시간 초과로 멈췄어요.`;
    bjNext(s);
    return true;
  }
  if (s.game === 'sd') {
    if (late <= TURN_MS) return false;
    for (const p of active(s)) if (!s.dec[p]) s.dec[p] = 'die';
    s.log = '시간이 지나 고르지 않은 사람은 다이했어요.';
    sdSettle(s);
    return true;
  }
  if(s.game==='curse'){
    if(late<=TURN_MS)return false;
    const p=s.turn,c=s.curse;c.hp[p]=Math.max(0,c.hp[p]-1);
    if(c.hp[p]===0){if(!s.out.includes(p))s.out.push(p);c.shield[p]=false;}
    curseLog(s,`${p} 님이 시간 초과로 체력 1을 잃었어요.${c.hp[p]===0?' · 탈락!':''}`,{type:'timeout',who:p,eliminated:c.hp[p]===0});
    curseAdvance(s,p);return true;
  }
  if (s.game === 'rr') {
    if (late <= DAY) return false;
    rrRoomOut(s, s.turn, 'timeout');
    return true;
  }
  if (s.game === 'yz') {
    if (late <= YZ_IDLE_MS) return false;
    const [a, b] = s.players, ca = yzCount((s.ys ?? {})[a]), cb = yzCount((s.ys ?? {})[b]);
    if (ca === cb) { s.status = 'cancel'; return true; } // 둘 다 멈췄으면 건 코인을 돌려줌
    yzScores(s);
    s.log = '응답이 없어 앞선 쪽이 이겼어요.';
    finish(s, [ca > cb ? a : b]);
    return true;
  }
  if (s.game !== 'tile') {
    if (late <= RAIN_MS) return false;
    for (const p of s.players) if (!(p in s.scores)) s.scores[p] = 0;
    judgeRain(s);
    return true;
  }
  if (late <= TURN_MS) return false;
  const who = s.turn;
  s.misses[who] = (s.misses[who] || 0) + 1;
  if (s.misses[who] >= MISS_MAX) { s.out.push(who); s.log = `${who} 님이 자리를 비워 빠졌어요.`; }
  else { drawTile(s, who); s.log = `${who} 님이 시간 초과로 패를 가져갔어요.`; }
  nextTurn(s);
  return true;
}
function playTiles(s, me, board) {
  const fail_ = m => m;
  if (!Array.isArray(board) || board.length > 60 || !board.every(set => Array.isArray(set) && set.length && set.every(t => Number.isInteger(t) && t >= 0 && t < 106))) return fail_('요청이 올바르지 않아요.');
  const next = board.flat(), before = new Set(s.board.flat()), hand = new Set(s.hands[me]);
  if (new Set(next).size !== next.length) return fail_('같은 패가 두 번 있어요.');
  if ([...before].some(t => !next.includes(t))) return fail_('바닥의 패는 손으로 가져갈 수 없어요.');
  const used = next.filter(t => !before.has(t));
  if (used.some(t => !hand.has(t))) return fail_('내 손에 없는 패가 있어요.');
  if (!used.length) return fail_('손에서 낸 패가 없어요.');
  const bad = board.findIndex(set => !setValue(set));
  if (bad >= 0) return fail_(`${bad + 1}번째 묶음이 규칙에 맞지 않아요.`);
  if (!s.opened.includes(me)) {
    const same = (a, b) => a.length === b.length && a.every(t => b.includes(t));
    if (!s.board.every(old => board.some(set => same(set, old)))) return fail_(`첫 등록 전에는 바닥의 묶음을 바꿀 수 없어요.`);
    const sum = board.filter(set => set.every(t => !before.has(t))).reduce((a, set) => a + setValue(set), 0);
    if (sum < FIRST_MELD) return fail_(`첫 등록은 합이 ${FIRST_MELD} 이상이어야 해요. (지금 ${sum})`);
    s.opened.push(me);
  }
  s.board = board;
  s.hands[me] = s.hands[me].filter(t => !used.includes(t));
  s.passes = 0;
  s.misses[me] = 0;
  s.log = `${me} 님이 ${used.length}장을 냈어요.`;
  if (!s.hands[me].length) finish(s, [me]);
  else nextTurn(s);
  return null;
}
// 남의 패와 남은 더미는 보내지 않음
function view(id, s, me) {
  const { hands, pool, nonce, seed, scores, began, dec, fin, sdExchanged, rrHit, boost, curse, ...rest } = s;
  const out = {
    ...rest, id, me, boosted:!s.forced&&!!boost?.[me],
    seed: s.status === 'play' && s.players.includes(me) ? seed : undefined,
    hand: hands[me] || [],
    counts: Object.fromEntries(Object.entries(hands).map(([p, h]) => [p, h.length])),
    left_pool: pool.length,
    scores: s.status === 'done' ? scores : me in scores ? { [me]: scores[me] } : {},
    began: !!began[me],
    starts_in: s.status === 'play' && s.go ? Math.max(0, s.go - Date.now()) : 0,
    wait_ms: Math.max(0, (s.status === 'play' ? (s.game === 'tile' || s.game === 'bj' || s.game === 'sd' || s.game === 'curse' ? TURN_MS : RAIN_MS) : (s.forced?DAY:WAIT_MS)) - (Date.now() - s.at)),
  };
  if(s.game==='horse'){out.horsePicks=s.players.map(name=>({name,horse:s.horsePicks?.[key(name)]??null}));out.serverNow=Date.now();out.raceMs=HORSE_PVP_MS;out.boosted=false;}
  if(s.game==='curse')out.curse=cursePublic(s,me);
  if(s.status==='done'||s.status==='cancel'){const normal=s.status==='cancel'||s.tie?s.bet:s.winners.includes(me)?Math.floor(s.pot/s.winners.length):0;out.payout=s.game==='horse'?horseRoomPayout(s,me):s.forced||s.status==='cancel'?normal:eventPayout(s.bet,normal,boost?.[me]);out.net=out.payout-s.bet;}
  if (s.game === 'bj' || s.game === 'sd') {
    // 남의 카드는 첫 장만 가려 둠(섯다는 첫 장만 보임). 끝나면 이긴 판을 가린 카드 없이 공개
    const done = s.status === 'done' && s.reveal;
    out.shown = {};
    for (const p of s.players) {
      const h = hands[p] || [];
      if (p === me) out.shown[p] = h;
      else if (s.game === 'bj') out.shown[p] = done || s.status === 'done' ? h : h.map((c, i) => (i === 0 ? -1 : c));
      else out.shown[p] = done && dec[p] === 'go' ? h : h.map((c, i) => (i === 0 ? c : -1));
    }
    if (s.game === 'bj') {
      out.fin = fin ?? {};
      out.totals = {};
      for (const p of s.players) if (p === me || done) out.totals[p] = handVal(hands[p] || []);
    } else {
      out.decided = Object.fromEntries(s.players.map(p => [p, !!(dec ?? {})[p]]));
      out.exchanged = (sdExchanged ?? []).includes(me);
      out.dec = s.status === 'done' ? dec : (dec ?? {})[me] ? { [me]: dec[me] } : {};
      out.names = {};
      for (const p of s.players) if (hands[p]?.length === 2 && (p === me || (done && dec[p] === 'go'))) out.names[p] = sdRank(hands[p]).name;
    }
  }
  return out;
}
async function roomView(id,s,me){
  const v=view(id,s,me);
  if(s.status==='done'||s.status==='cancel'){
    const prior=await ENV.DB.prepare('SELECT payout FROM game_item_settlements WHERE k=?').bind(`gm/${id}/paid/${key(me)}`).first();
    v.payout=prior?.payout??await loanWinPayout(key(me),s.bet,v.payout??0);
    v.net=v.payout-s.bet;
  }
  return v;
}
async function rooms(q, me, store, read) {
  const mine = key(me), id = String(q.id ?? '');
  const latest = async rid => {
    const { blobs } = await store.list({ prefix: `gm/${rid}/s/` });
    if (!blobs.length) return null;
    const k = blobs.map(b => b.key).sort().pop();
    return { seq: Number(k.split('/').pop()), s: await read(k) };
  };
  const commit = async (rid, seq, s) => {
    const k = `gm/${rid}/s/${String(seq).padStart(6, '0')}`;
    s.nonce = randomBytes(8).toString('hex');
    await store.setJSON(k, s, { onlyIfNew: true });
    return (await read(k))?.nonce === s.nonce;
  };
  // 최신 상태에 change 를 적용. change 는 바꿨으면 true, 그대로면 false, 거절이면 문구
  async function update(rid, change = () => false) {
    for (let i = 0; i < 6; i++) {
      const cur = await latest(rid);
      if (!cur?.s) return { error: '없는 방이에요.' };
      const s = cur.s;
      let ticked=false;
      if(s.forced&&s.status==='wait'&&await anyLoanOverdue(s.players)){s.status='cancel';s.log='연체로 시작할 수 없어 배팅을 돌려받아요.';ticked=true;}
      else ticked=tick(s);
      const copy=structuredClone(s);
      const r=await change(copy,cur.seq+(ticked?1:0));
      const next = r === true ? copy : s;
      if((ticked||r===true)&&['done','cancel'].includes(next.status)&&!next.finishedAt){next.finishedAt=Date.now();next.played=!!next.go;}
      if ((ticked || r === true) && !(await commit(rid, cur.seq + 1, next))) continue;
      await logRoomResults(rid,next);
      if(next.game==='horse'&&['done','cancel'].includes(next.status)){
        for(const p of next.players){const uid=key(p),pay=await loanWinPayout(uid,next.bet,horseRoomPayout(next,p));await paidOnce(`gm/${rid}/paid/${uid}`,uid,pay,roomMeta(next,p));}
      }
      if(next.game==='yz' && next.status==='done' && next.tie){
        for(const p of next.players)await paidOnce(`gm/${rid}/paid/${key(p)}`,key(p),next.bet,roomMeta(next,p));
      }
      if(next.private && next.status==='cancel'){
        for(const p of next.players)await paidOnce(`gm/${rid}/paid/${key(p)}`,key(p),next.bet,roomMeta(next,p));
      }
      if(next.forced && (next.status==='done'||next.status==='cancel')){
        // 야차는 승자를 포함해 양쪽 정산을 서버에서 자동 완료. 재조회해도 주어진 정산 키로 한 번만 지급.
        for(const p of next.players){const uid=key(p), pay=next.status==='cancel'||next.tie?next.bet:next.winners.includes(p)?await loanWinPayout(uid,next.bet,800):0;await paidOnce(`gm/${rid}/paid/${uid}`,uid,pay,roomMeta(next,p));}
        await ENV.DB.prepare('UPDATE item_duels SET done=1 WHERE id=?').bind(rid).run();
      }
      if (next.status !== 'wait') await store.delete(`gmopen/${next.game}/${rid}`);
      return { s: next, seq: cur.seq + (ticked || r === true ? 1 : 0), applied: r === true, error: typeof r === 'string' ? r : null };
    }
    return { error: '잠시 뒤에 다시 해 주세요.' };
  }
  const answer = async r => (r.error ? fail(r.error) : reply({ room: { ...await roomView(id,r.s,me), seq:r.seq } }));

  if (q.do === 'gm_rooms') {
    if(q.game==='tile')return reply({rooms:[]});
    if (!Object.hasOwn(SIZE,q.game)) return fail('없는 게임이에요.');
    const { blobs } = await store.list({ prefix: `gmopen/${q.game}/` });
    const found = await Promise.all(blobs.slice(0, 30).map(async b => {
      const rid = b.key.split('/').pop(), r = await update(rid);
      return r.s?.status === 'wait' && !r.s.private ? { id: rid, host: r.s.host, bet: r.s.bet, count: r.s.players.length, max: SIZE[q.game], joined: r.s.players.includes(me), gone: r.s.out.includes(me) } : null;
    }));
    return reply({ rooms: found.filter(Boolean) });
  }
  if (q.do === 'gm_mine') {
    const { blobs } = await store.list({ prefix: `gmof/${mine}/` });
    const found = await Promise.all(blobs.slice(0, 20).map(async b => {
      const rid = b.key.split('/').pop(), r = await update(rid);
      if (!r.s) return null;
      // 들어가려다 못 들어간 방의 표시는 지움
      if (!r.s.players.includes(me) && !r.s.out.includes(me)) { if (r.s.status !== 'wait') await store.delete(b.key); return null; }
      return { ...await roomView(rid,r.s,me), seq:r.seq };
    }));
    return reply({ rooms: found.filter(Boolean) });
  }
  const openCount = async () => (await store.list({ prefix: `gmof/${mine}/` })).blobs.length;
  if (q.do === 'gm_create') {
    if(q.game==='tile')return fail('루미큐브는 신규 방을 열 수 없어요.');
    if(await loanOverdue(mine))return fail(LOAN_BLOCK);
    const bet = Number(q.bet);
    if (!/^[a-z0-9]{8,40}$/.test(id) || !Object.hasOwn(SIZE,q.game)) return fail('요청이 올바르지 않아요.');
    if (!Number.isInteger(bet) || bet < 1 || bet > 200) return fail('배팅금은 1~200코인이에요.'); // 카지노 배팅 한도
    const rid = `${mine}-${id}`;
    if (!(await latest(rid))) {
      if ((await openCount()) >= ROOM_MAX) return fail('참여 중인 방이 너무 많아요.');
      if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
      if (!(await commit(rid, 0, { game: q.game, host: me, bet, boost:{[me]:await hasEffect(mine,'boost')}, players: [me], out: [], status: 'wait', at: Date.now(), winners: [], pot: 0, hands: {}, board: [], pool: [], opened: [], passes: 0, misses: {}, scores: {}, began: {}, log: '' }))) await credit(mine, bet);
    }
    await store.setJSON(`gmof/${mine}/${rid}`, 1);
    await store.setJSON(`gmopen/${q.game}/${rid}`, 1);
    return reply({ ok: true, id: rid });
  }

  if (!/^[0-9a-f]+-[a-z0-9]{8,40}$/.test(id)) return fail('없는 방이에요.', 404);
  if (q.do === 'gm_join') {
    const seen = await latest(id);
    if (!seen?.s) return fail('없는 방이에요.', 404);
    if(seen.s.private&&!seen.s.players.includes(me))return fail('초대받은 회원만 입장할 수 있어요.',403);
    if(seen.s.game==='tile'&&!seen.s.players.includes(me))return fail('루미큐브는 새로 참여할 수 없어요.');
    if(await loanOverdue(mine)||await anyLoanOverdue(seen.s.players))return fail(LOAN_BLOCK);
    if (!seen.s.players.includes(me) && (seen.s.status !== 'wait' || seen.s.players.length >= SIZE[seen.s.game])) return fail('이미 마감된 방이에요.');
    if (!seen.s.players.includes(me) && (await openCount()) >= ROOM_MAX) return fail('참여 중인 방이 너무 많아요.');
    // 정산 표시를 먼저 남겨, 중간에 끊겨도 코인을 돌려받을 수 있게 함
    const already = seen.s.players.includes(me);
    if (!already && !await canStartTogether([...seen.s.players,me]))return fail(HOURS_PVP,403);
    await store.setJSON(`gmof/${mine}/${id}`, 1);
    if (!already && !(await debit(mine, seen.s.bet))) return fail('칩이 모자라요.');
    const boost = await hasEffect(mine,'boost');
    const r = await update(id, async s => {
      if (s.players.includes(me)) return false;
      if (!await canStartTogether([...s.players,me])) return HOURS_PVP;
      if (s.out.includes(me)) return '나간 방에는 다시 들어갈 수 없어요.';
      if (s.status !== 'wait' || s.players.length >= SIZE[s.game]) return '이미 마감된 방이에요.';
      s.players.push(me); (s.boost??={})[me]=boost;
      return true;
    });
    if (!already && (r.error || !r.applied)) await credit(mine, seen.s.bet); // 실패 또는 같은 계정의 중복 참여 요청은 환불
    return r.error ? fail(r.error) : reply({ ok: true });
  }

  const peek = await latest(id);
  if (!peek?.s || !(peek.s.players.includes(me) || peek.s.out.includes(me))) return fail('참여한 방이 아니에요.', 404);
  const inRoom = s => s.players.includes(me) && !s.out.includes(me);

  if (q.do === 'gm_get') return answer(await update(id));
  if(q.do==='gm_ready') return answer(await update(id,async s=>{
    if(await anyLoanOverdue(s.players))return LOAN_BLOCK;
    if(!s.forced||!inRoom(s)||s.status!=='wait')return s.status==='play'?false:'준비할 수 없는 방이에요.';
    if(!await canStartTogether(s.players))return HOURS_PVP;
    if(s.ready[me])return false; s.ready[me]=true; if(s.players.every(p=>s.ready[p]))start(s); return true;
  }));
  if (q.do === 'gm_leave') return answer(await update(id, s => {
    if(s.forced)return '야차 대결은 거절하거나 취소할 수 없어요.';
    if (s.status !== 'wait') return '이미 시작된 방이에요.';
    if (!s.players.includes(me)) return false;
    if (s.host === me || s.private) s.status = 'cancel';
    else { s.players = s.players.filter(p => p !== me); s.out.push(me); }
    return true;
  }));
  if(q.do==='gm_horse_pick') return answer(await update(id,s=>{
    if(s.game!=='horse'||s.status!=='wait'||!inRoom(s))return '말을 선택할 수 없는 방이에요.';
    if(!Number.isInteger(q.horse)||q.horse<1||q.horse>9)return '말을 한 마리 선택해 주세요.';
    (s.horsePicks??={})[mine]=q.horse;return true;
  }));
  if (q.do === 'gm_start') return answer(await update(id, async s => {
    if(await anyLoanOverdue(s.players))return LOAN_BLOCK;
    if(s.forced)return '두 사람이 준비하면 자동으로 시작해요.';
    if (s.host !== me) return '방장만 시작할 수 있어요.';
    if (s.status !== 'wait') return s.status === 'play' ? false : '이미 종료된 방이에요.';
    if (s.players.length < 2) return '2명부터 시작할 수 있어요.';
    if(s.game==='horse'&&!s.players.every(p=>Number.isInteger(s.horsePicks?.[key(p)])))return '모든 참가자가 말을 한 마리씩 선택해야 해요.';
    if(!await canStartTogether(s.players))return HOURS_PVP;
    start(s);
    return true;
  }));
  if (q.do === 'gm_begin') return answer(await update(id, s => {
    if (s.game === 'tile' || s.status !== 'play' || !inRoom(s)) return '지금은 시작할 수 없어요.';
    const device = String(q.device ?? '').slice(0, 40);
    if (s.began[me]) return '이미 한 번 시작했어요.';
    s.began[me] = device;
    return true;
  }));
  if (q.do === 'gm_yz') return answer(await update(id, s => {
    if (s.game !== 'yz' || s.status !== 'play' || !inRoom(s)) return '진행 중인 판이 아니에요.';
    if (!s.began[me]) return '먼저 시작해 주세요.';
    const next = q.ys, cur = ((s.ys ??= {})[me] ??= Array(13).fill(null));
    if (!Array.isArray(next) || next.length !== 13 || !next.every(v => v === null || (Number.isInteger(v) && v >= 0 && v <= 60))) return '점수가 올바르지 않아요.';
    if (cur.some((v, i) => v !== null && next[i] !== v)) return '이미 적은 칸은 바꿀 수 없어요.';
    const added = yzCount(next) - yzCount(cur);
    if (!added) return false;
    if (added !== 1) return '한 번에 한 칸만 적을 수 있어요.';
    const other = s.players.find(p => p !== me);
    if (yzCount(next) > yzCount(s.ys[other]) + 1) return '상대가 끝날 때까지 기다려 주세요.';
    s.ys[me] = next;
    s.at = Date.now();
    if (yzCount(next) === 13) (s.order ??= []).push(me);
    if (s.players.every(p => yzCount(s.ys[p]) === 13)) yzJudge(s);
    return true;
  }));
  if (q.do === 'gm_forfeit') return answer(await update(id, s => {
    if (s.game !== 'yz' || s.status !== 'play' || !inRoom(s)) return false;
    yzScores(s);
    s.log = `${me} 님이 포기했어요.`;
    finish(s, s.players.filter(p => p !== me));
    return true;
  }));
  if (q.do === 'gm_score') return answer(await update(id, s => {
    const score = Number(q.score);
    if (s.game !== 'rain' || !Number.isInteger(score) || score < 0 || score > 5000) return '점수가 올바르지 않아요.';
    if (s.status !== 'play' || me in s.scores) return false;
    if (!s.began[me]) return '먼저 시작해 주세요.';
    s.scores[me] = score;
    (s.order ??= []).push(me);
    judgeRain(s);
    return true;
  }));
  if (q.do === 'gm_play' || q.do === 'gm_draw') return answer(await update(id, s => {
    if (s.game !== 'tile' || s.status !== 'play') return '진행 중인 판이 아니에요.';
    if (s.turn !== me) return '내 차례가 아니에요.';
    if (q.do === 'gm_play') return playTiles(s, me, q.board) ?? true;
    const empty = !s.pool.length;
    drawTile(s, me);
    s.misses[me] = 0;
    s.log = `${me} 님이 ${empty ? '차례를 넘겼어요.' : '패를 가져갔어요.'}`;
    nextTurn(s);
    return true;
  }));
  if (q.do === 'gm_hit' || q.do === 'gm_stand') return answer(await update(id, (s,seq) => {
    if (s.game !== 'bj' || s.status !== 'play') return '진행 중인 판이 아니에요.';
    if (s.turn !== me) return '내 차례가 아니에요.';
    if(q.seq!==seq)return '이미 처리된 선택이에요. 현재 카드를 확인해 주세요.';
    if (q.do === 'gm_stand') { s.fin[me] = true; s.log = `${me} 님이 멈췄어요.`; return bjNext(s), true; }
    s.hands[me].push(s.pool.pop());
    const v = handVal(s.hands[me]);
    s.log = v > 21 ? `${me} 님이 버스트!` : `${me} 님이 카드를 받았어요.`;
    if (v >= 21) { s.fin[me] = true; return bjNext(s), true; }
    s.at = Date.now();
    return true;
  }));
  if (q.do === 'gm_sd_exchange') return answer(await update(id, s => {
    if (s.game !== 'sd' || s.status !== 'play' || !inRoom(s)) return '진행 중인 판이 아니에요.';
    if (s.dec[me]) return '승부나 다이를 고른 뒤에는 교환할 수 없어요.';
    if ((s.sdExchanged ?? []).includes(me)) return '패 교환은 한 판에 한 번만 가능해요.';
    if (q.index !== 0 && q.index !== 1) return '교환할 패 한 장을 골라 주세요.';
    // 이전 버전에서 시작한 판도 이미 배분된 모든 패를 제외하고 더미를 복구.
    if (!Array.isArray(s.sdExchanged)) {
      const dealt = new Set(Object.values(s.hands).flat());
      s.pool = sdDeck().filter(c => !dealt.has(c));
      s.sdExchanged = [];
    }
    if (!s.pool.length) return '교환할 패가 없어요.';
    s.hands[me][q.index] = s.pool.pop();
    s.sdExchanged.push(me);
    // 기존 판의 제한시간은 유지한다.
    return true;
  }));
  if (q.do === 'gm_sd') return answer(await update(id, s => {
    if (s.game !== 'sd' || s.status !== 'play' || !inRoom(s)) return '진행 중인 판이 아니에요.';
    if (q.pick !== 'go' && q.pick !== 'die') return '승부나 다이를 골라 주세요.';
    if (s.dec[me]) return false;
    s.dec[me] = q.pick;
    sdSettle(s);
    return true;
  }));
  if(q.do==='gm_curse_item'||q.do==='gm_curse_act')return answer(await update(id,s=>{
    if(s.game!=='curse'||s.status!=='play'||!inRoom(s))return '진행 중인 대결이 아니에요.';
    if(s.turn!==me||q.turnNo!==s.curse.turnNo)return '이미 진행된 차례거나 내 차례가 아니에요.';
    if(q.do==='gm_curse_item')return curseUse(s,me,q.index);
    if(q.kind==='guard'){
      if(s.curse.guardUsed[me]||s.curse.shield[me])return '방어는 한 판에 한 번, 방벽이 없을 때만 사용할 수 있어요.';
      s.curse.guardUsed[me]=true;s.curse.shield[me]=true;
      curseLog(s,`${me} 님이 방벽을 펼치고 차례를 넘겼어요.`,{type:'guard',who:me});
      curseAdvance(s,me);return true;
    }
    if(q.kind==='self'){curseAttack(s,me,me);return true;}
    if(q.kind!=='attack'||q.target===me||!active(s).includes(q.target))return '공격할 상대를 선택해 주세요.';
    curseAttack(s,me,q.target);return true;
  }));
  if (q.do === 'gm_rr_pull') return answer(await update(id, s => {
    if (s.game !== 'rr' || s.status !== 'play' || !inRoom(s)) return '진행 중인 판이 아니에요.';
    if (s.turn !== me) return '내 차례가 아니에요.';
    if (q.round !== s.rrRound || q.step !== s.rrStep) return '이미 진행된 차례예요.';
    if (s.rrStep === s.rrHit) rrRoomOut(s, me, 'hit');
    else {
      s.rrStep++; s.rrLast = { who: me, reason: 'safe' };
      s.log = `${me} 님은 통과했어요.`;
      s.turn = rrNextPlayer(s, me); s.at = Date.now();
    }
    return true;
  }));
  if (q.do === 'gm_quit') return answer(await update(id, s => {
    if(s.status==='play'&&inRoom(s)&&s.game==='curse'){curseOut(s,me,'quit');return true;}
    if (s.status === 'play' && inRoom(s) && s.game === 'rr') {
      rrRoomOut(s, me, 'quit'); return true;
    }
    if (s.status === 'play' && inRoom(s) && s.game === 'bj') {
      const turn = s.turn === me;
      s.out.push(me); s.log = `${me} 님이 포기했어요.`;
      if (bjAlive(s).length === 1) finish(s, bjAlive(s));
      else if (turn) bjNext(s);
      return true;
    }
    if (s.status === 'play' && inRoom(s) && s.game === 'sd') {
      s.out.push(me); s.dec[me] = 'die'; s.log = `${me} 님이 포기했어요.`;
      if (bjAlive(s).length === 1) finish(s, bjAlive(s)); else sdSettle(s);
      return true;
    }
    if (s.game !== 'tile' || s.status !== 'play' || !inRoom(s)) return false;
    const turn = s.turn === me;
    s.out.push(me);
    s.log = `${me} 님이 포기했어요.`;
    if (active(s).length === 1) finish(s, active(s));
    else if (turn) nextTurn(s);
    return true;
  }));

  // 정산: 한 사람당 한 번, 한 기기에서만
  const r = await update(id);
  if (r.error) return fail(r.error);
  const s = r.s, sk = `gm/${id}/paid/${mine}`;
  const leftEarly = s.out.includes(me) && !s.players.includes(me);
  if (!(leftEarly || s.status === 'done' || s.status === 'cancel')) return fail('아직 끝나지 않았어요.');
  if (q.do === 'gm_settle') {
    let payout = (leftEarly || s.status==='cancel' || (s.tie && s.players.includes(me))) ? s.bet : s.winners.includes(me) ? Math.floor(s.pot/s.winners.length) : 0;
    if(s.game==='horse'&&!leftEarly)payout=horseRoomPayout(s,me);
    else if(!s.forced && !leftEarly && s.status==='done') payout=eventPayout(s.bet,payout,s.boost?.[me]);
    payout=await loanWinPayout(mine,s.bet,payout);
    const ok=!(await read(sk)) && await paidOnce(sk,mine,payout,roomMeta(s,me,leftEarly));
    if(ok) await store.setJSON(sk,{at:Date.now()},{onlyIfNew:true});
    return reply({ ok, payout:ok?payout:0, net:ok?payout-s.bet:0,chips:await chipsOf(mine) });
  }
  if (q.do === 'gm_ack') {
    if (await read(sk) || await ENV.DB.prepare('SELECT 1 AS ok FROM game_item_settlements WHERE k=?').bind(sk).first()) await store.delete(`gmof/${mine}/${id}`);
    return reply({ ok: true });
  }
  return fail('알 수 없는 요청이에요.');
}

export default {
  async fetch(request, env) {
    ENV = env;
    if (new URL(request.url).pathname === '/api/game') {
      try { return await handle(request); }
      catch (e) { console.error(e); return fail('서버에 문제가 생겼어요. 잠시 뒤에 다시 해 주세요.', 500); }
    }
    const u = new URL(request.url);
    if (u.pathname === '/') u.pathname = '/index.html'; // html_handling 을 끄고 직접 연결 (iframe 주소가 바뀌지 않게)
    return env.ASSETS.fetch(new Request(u, request)); // 나머지는 화면(public 폴더)
  },
};
