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
async function gsSet(uid, game, data, ver) {
  const s = JSON.stringify(data);
  if (!ver) return changed(await ENV.DB.prepare('INSERT INTO gstate (uid, game, ver, data) VALUES (?, ?, 1, ?) ON CONFLICT(uid, game) DO NOTHING').bind(uid, game, s).run()) ? 1 : 0;
  return changed(await ENV.DB.prepare('UPDATE gstate SET ver = ver + 1, data = ? WHERE uid = ? AND game = ? AND ver = ?').bind(s, uid, game, ver).run()) ? ver + 1 : 0;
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

const MASTER = '마스터', MASTER_MS = 12 * 3600e3, FAIL_MAX = 20, FAIL_MS = 10 * 60e3;

// ───────── 요청 처리 ─────────
async function handle(req) {
  await ensureSchema();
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

  // 내 정보: 칩·출석·순위
  if (act === 'me') {
    await ensureWallet(mine, me);
    await ENV.DB.prepare('UPDATE wallet SET seen = ? WHERE uid = ?').bind(Date.now(), mine).run();
    const w = await getWallet(mine);
    const rank = ((await ENV.DB.prepare('SELECT COUNT(*) AS c FROM wallet WHERE chips > ?').bind(w.chips).first())?.c ?? 0) + 1;
    return reply({ name: me, chips: w.chips, rank, daily: dailyInfo(w), maxBet: MAX_BET, dealerLeft: Math.max(0, DEALER_DAY - (await playsUsed(mine, 'rd'))) });
  }
  if (act === 'daily_claim') {
    const w = await getWallet(mine);
    if (!w) return fail('계정을 찾을 수 없어요.', 404);
    const info = dailyInfo(w);
    if (info.claimed) return fail('오늘 출석 보상은 이미 받았어요.');
    const ok = changed(await ENV.DB.prepare('UPDATE wallet SET chips = chips + ?1, streak = ?2, last_day = ?3 WHERE uid = ?4 AND (last_day IS NULL OR last_day <> ?3)').bind(info.reward, info.day, kstDay(), mine).run());
    if (!ok) return fail('오늘 출석 보상은 이미 받았어요.');
    const nw = await getWallet(mine);
    return reply({ ok: true, reward: info.reward, day: info.day, chips: nw.chips, daily: dailyInfo(nw) });
  }
  if (act === 'board') {
    const rows = await ENV.DB.prepare('SELECT name, chips, streak FROM wallet ORDER BY chips DESC, joined ASC LIMIT 20').all();
    const w = await getWallet(mine);
    const rank = w ? ((await ENV.DB.prepare('SELECT COUNT(*) AS c FROM wallet WHERE chips > ?').bind(w.chips).first())?.c ?? 0) + 1 : null;
    return reply({ board: rows.results ?? [], me: { name: me, chips: w?.chips ?? 0, rank }, total: (await ENV.DB.prepare('SELECT COUNT(*) AS c FROM wallet').first())?.c ?? 0 });
  }

  if (/^(slot|bj|rl|rd|yzs|sd)_/.test(act)) return playGame(act, q, me, mine);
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

  if (q.do === 'master_activity') {
    const userFilter = clean(q.user || '').toLocaleLowerCase();
    const rows = await ENV.DB.prepare('SELECT v FROM kv WHERE k >= ? AND k < ? ORDER BY k DESC LIMIT 400').bind('activity/', 'activity0').all();
    const logs = (rows.results ?? []).map(r => { try { return JSON.parse(r.v); } catch { return null; } }).filter(Boolean)
      .filter(x => !userFilter || String(x.user || x.target || '').toLocaleLowerCase().includes(userFilter)).slice(0, 300);
    return reply({ logs, now: Date.now() });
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
    return reply({ now: Date.now(), users, signups, closed: !!(await read('config/server'))?.closed });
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

    if (q.do === 'master_delete') {
      await remember();
      const mineKeys = (await Promise.all(['rrof', 'gmof'].map(k => keys(`${k}/${fk}/`)))).flat();
      await Promise.all([`user/${fk}`, `pwreq/${fk}`, ...mineKeys].map(k => store.delete(k)));
      await ENV.DB.batch([
        ENV.DB.prepare('DELETE FROM wallet WHERE uid = ?').bind(fk),
        ENV.DB.prepare('DELETE FROM gstate WHERE uid = ?').bind(fk),
        ENV.DB.prepare('DELETE FROM plays WHERE uid = ?').bind(fk),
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
    else await ENV.DB.prepare('UPDATE wallet SET chips = MAX(0, chips - ?) WHERE uid = ?').bind(n, uid).run();
    await logAct({ user: MASTER, action: q.kind === 'coin' ? '칩 지급' : '칩 회수', target: to, detail: { n } });
    return reply({ ok: true, chips: await chipsOf(uid) });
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
function bjView(g, final, extra = {}) {
  return { game: 'bj', bet: g.bet, doubled: !!g.dbl, canDouble: !final && g.p.length === 2 && !g.dbl,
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
  if (cur && !(await gsDel(mine, 'bj', cur.ver))) return null;
  await credit(mine, payout);
  return { result, payout, net: payout - g.bet };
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
    if (i < 6) return v % (i + 1) === 0 && v <= 5 * (i + 1);
    if (v === 50) return true; // 야추 보너스(조커)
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

  // ── 슬롯머신 ──
  if (act === 'slot_spin') {
    if (!okBet(bet)) return fail(`배팅은 1~${MAX_BET}칩이에요.`);
    if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
    const reels = [pickSymbol(), pickSymbol(), pickSymbol()], mult = slotMult(reels), payout = bet * mult;
    await credit(mine, payout);
    await big('슬롯머신', payout - bet);
    return reply({ reels, mult, payout, net: payout - bet, chips: await chipsOf(mine) });
  }

  // ── 블랙잭 ──
  if (act === 'bj_state') {
    const cur = await gsGet(mine, 'bj');
    return reply({ active: cur ? bjView(cur.data, false) : null, chips: await chipsOf(mine) });
  }
  if (act === 'bj_start') {
    const cur = await gsGet(mine, 'bj');
    if (cur) return reply({ ...bjView(cur.data, false), resumed: true, chips: await chipsOf(mine) });
    if (!okBet(bet)) return fail(`배팅은 1~${MAX_BET}칩이에요.`);
    if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
    const deck = newDeck(), p1 = deck.pop(), d1 = deck.pop(), p2 = deck.pop(), d2 = deck.pop();
    const g = { bet, deck, p: [p1, p2], d: [d1, d2], dbl: false };
    const pn = isNatural(g.p), dn = isNatural(g.d);
    if (pn || dn) { // 처음 두 장이 블랙잭이면 바로 끝
      const forced = pn && dn ? { result: 'push', payout: bet } : pn ? { result: 'blackjack', payout: bet * HOUSE_WIN_MULT } : { result: 'lose', payout: 0 };
      const r = await bjFinish(mine, null, g, forced);
      await big('블랙잭', r.net);
      return reply({ ...bjView(g, true, r), chips: await chipsOf(mine) });
    }
    if (!(await gsSet(mine, 'bj', g, 0))) { await credit(mine, bet); return fail('이미 진행 중인 판이 있어요. 새로 고쳐 주세요.'); }
    return reply({ ...bjView(g, false), chips: await chipsOf(mine) });
  }
  if (act === 'bj_hit' || act === 'bj_stand' || act === 'bj_double') {
    const cur = await gsGet(mine, 'bj');
    if (!cur) return fail('진행 중인 판이 없어요.');
    const g = cur.data;
    let extra = 0;
    if (act === 'bj_double') {
      if (g.p.length !== 2 || g.dbl) return fail('더블다운은 처음 두 장일 때만 할 수 있어요.');
      if (!(await debit(mine, g.bet))) return fail('더블다운할 칩이 모자라요.');
      extra = g.bet; g.bet *= 2; g.dbl = true; g.p.push(g.deck.pop());
    }
    if (act === 'bj_hit') g.p.push(g.deck.pop());
    const v = handVal(g.p);
    if (act === 'bj_hit' && v < 21) {
      if (!(await gsSet(mine, 'bj', g, cur.ver))) return fail('잠시 뒤에 다시 해 주세요.');
      return reply({ ...bjView(g, false), chips: await chipsOf(mine) });
    }
    const r = await bjFinish(mine, cur, g);
    if (!r) { await credit(mine, extra); return fail('이미 끝난 판이에요.'); }
    await big('블랙잭', r.net);
    return reply({ ...bjView(g, true, r), chips: await chipsOf(mine) });
  }

  // ── 섯다 (딜러전): 딜러의 첫 장은 공개 · 동점은 딜러가 이김 · 다이하면 배팅의 절반만 돌려받음 ──
  if (act === 'sd_state' || act === 'sd_start' || act === 'sd_exchange' || act === 'sd_go' || act === 'sd_die') {
    const sdView = (g, final, extra = {}) => ({ bet: g.bet, player: g.p, pname: sdRank(g.p).name, dealer: final ? g.d : [g.d[0], -1], dname: final ? sdRank(g.d).name : null, exchanged: !!g.exchanged, final, ...extra });
    let cur = await gsGet(mine, 'sd');
    if (act === 'sd_state') return reply({ active: cur ? sdView(cur.data, false) : null, chips: await chipsOf(mine) });
    if (act === 'sd_start') {
      if (cur) return reply({ ...sdView(cur.data, false), resumed: true, chips: await chipsOf(mine) });
      if (!okBet(bet)) return fail(`배팅은 1~${MAX_BET}칩이에요.`);
      if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
      const d = sdDeck(), g = { bet, roundId: randomBytes(12).toString('hex'), p: [d.pop(), d.pop()], d: [d.pop(), d.pop()], pool: d, exchanged: false };
      if (!(await gsSet(mine, 'sd', g, 0))) { await credit(mine, bet); return fail('이미 진행 중인 판이 있어요. 새로 고쳐 주세요.'); }
      return reply({ ...sdView(g, false), chips: await chipsOf(mine) });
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
      return reply({ ...sdView(g, false), chips: await chipsOf(mine) });
    }
    let result, payout = 0;
    if (act === 'sd_die') { result = 'die'; payout = Math.floor(g.bet / 2); }
    else {
      const w = sdWinners({ p: g.p, d: g.d }, ['p', 'd']);
      if (w.length === 1 && w[0] === 'p') { result = 'win'; payout = g.bet * HOUSE_WIN_MULT; } else result = w.length === 2 ? 'tie' : 'lose';
    }
    // 지급과 판 종료를 동일한 D1 트랜잭션에 넣어 둘 중 하나만 반영되지 않도록 함.
    // 상태 버전과 원본 JSON을 함께 비교해 교환 직후나 새 판과의 경합에서 이중 지급 방지.
    const db = ENV.DB;
    const [paid, ended] = await db.batch([
      db.prepare("UPDATE wallet SET chips = chips + ? WHERE uid = ? AND EXISTS (SELECT 1 FROM gstate WHERE uid = ? AND game = 'sd' AND ver = ? AND data = ?)")
        .bind(payout, mine, mine, cur.ver, cur.raw),
      db.prepare("DELETE FROM gstate WHERE uid = ? AND game = 'sd' AND ver = ? AND data = ? AND EXISTS (SELECT 1 FROM wallet WHERE uid = ?)")
        .bind(mine, cur.ver, cur.raw, mine),
    ]);
    if (!changed(paid) || !changed(ended)) return fail('이미 끝난 판이거나 패 상태가 바뀌었어요. 다시 확인해 주세요.');
    await big('섯다', payout - g.bet);
    return reply({ ...sdView(g, act === 'sd_go', { result, payout, net: payout - g.bet }), final: true, dealer: act === 'sd_go' ? g.d : [g.d[0], -1], dname: act === 'sd_go' ? sdRank(g.d).name : null, chips: await chipsOf(mine) });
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
    await credit(mine, payout);
    await big('룰렛', payout - total);
    return reply({ n, color: rlColor(n), wins, total, payout, net: payout - total, chips: await chipsOf(mine) });
  }

  // ── 딜러와 러시안룰렛: 6칸 중 한 칸이 꽝, 번갈아 당기고 걸린 쪽이 짐. 이기면 3배 ──
  if (act === 'rd_status') {
    const cur = await gsGet(mine, 'rd');
    return reply({ used: await playsUsed(mine, 'rd'), limit: DEALER_DAY, remaining: Math.max(0, DEALER_DAY - (await playsUsed(mine, 'rd'))), maxBet: MAX_BET, active: cur ? { bet: cur.data.bet, n: cur.data.n } : null, chips: await chipsOf(mine) });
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
    if (!(await gsSet(mine, 'rd', { bet, hit: randomInt(6), n: 0 }, 0))) { await credit(mine, bet); return fail('이미 진행 중인 판이 있어요.'); }
    return reply({ ok: true, bet, n: 0, chips: await chipsOf(mine) });
  }
  if (act === 'rd_pull') {
    const cur = await gsGet(mine, 'rd');
    if (!cur) return fail('진행 중인 판이 없어요.');
    const g = cur.data, events = [];
    if (g.n === g.hit) { // 내가 걸림
      if (!(await gsDel(mine, 'rd', cur.ver))) return fail('이미 끝난 판이에요.');
      return reply({ events: [{ who: 'me', hit: true }], done: true, win: false, payout: 0, left: 6 - g.n, chips: await chipsOf(mine) });
    }
    g.n++; events.push({ who: 'me', hit: false });
    if (g.n === g.hit) { // 딜러가 걸림
      if (!(await gsDel(mine, 'rd', cur.ver))) return fail('이미 끝난 판이에요.');
      events.push({ who: 'dealer', hit: true });
      const payout = g.bet * 3;
      await credit(mine, payout);
      await big('러시안룰렛', payout - g.bet);
      return reply({ events, done: true, win: true, payout, left: 6 - g.n, chips: await chipsOf(mine) });
    }
    g.n++; events.push({ who: 'dealer', hit: false });
    if (!(await gsSet(mine, 'rd', g, cur.ver))) return fail('잠시 뒤에 다시 해 주세요.');
    return reply({ events, done: false, left: 6 - g.n, chips: await chipsOf(mine) });
  }
  if (act === 'rd_quit') { // 중간에 그만두면 건 칩은 잃음
    const cur = await gsGet(mine, 'rd');
    if (cur) await gsDel(mine, 'rd', cur.ver);
    return reply({ ok: true, chips: await chipsOf(mine) });
  }

  // ── 야추 1인: 코인을 걸고 혼자 13칸을 채움. 300점↑ 2배 · 270점↑ 원금 · 그 아래는 잃음 ──
  if (act === 'yzs_start') {
    if (!okBet(bet)) return fail(`배팅은 1~${MAX_BET}칩이에요.`);
    if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
    await gsPut(mine, 'yzs', { bet, at: Date.now() }); // 전에 끝내지 않은 판이 있으면 그 판은 진 것
    return reply({ ok: true, chips: await chipsOf(mine) });
  }
  if (act === 'yzs_end') {
    const cur = await gsGet(mine, 'yzs');
    if (!cur) return fail('진행 중인 판이 없어요.');
    const forfeit = q.forfeit === true || !validYz(q.s) || Date.now() - cur.data.at < 25e3; // 너무 빨리 끝낸 판도 인정하지 않음
    const total = forfeit ? 0 : yzTotal(q.s);
    if (!(await gsDel(mine, 'yzs', cur.ver))) return fail('이미 끝난 판이에요.');
    const bet_ = cur.data.bet, payout = total >= 300 ? bet_ * HOUSE_WIN_MULT : total >= 270 ? bet_ : 0;
    await credit(mine, payout);
    await big('야추', payout - bet_);
    return reply({ total, payout, net: payout - bet_, result: total >= 300 ? 'win' : total >= 270 ? 'push' : 'lose', forfeit, chips: await chipsOf(mine) });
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
      if (loser) return { ...m, status: 'done', n, winner: other(head, loser), shot: !move.loser }; // shot: 탄에 맞아 끝남 (포기·시간 초과는 아님)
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
    if (!/^[a-z0-9]{8,40}$/.test(id)) return fail('요청이 올바르지 않아요.');
    if (!Number.isInteger(bet) || bet < 1 || bet > 200) return fail('배팅금은 1~200코인이에요.'); // 카지노 배팅 한도
    if (to === me) return fail('자기 자신과는 할 수 없어요.');
    if (!to || !(await read(`user/${key(to)}`))) return fail('그런 이름의 사람이 없어요.', 404);
    const mid = `${mine}-${id}`;
    if (!(await read(`rr/${mid}/head`))) {
      const { blobs } = await store.list({ prefix: `rrof/${mine}/` });
      if (blobs.length >= OPEN_MAX) return fail('진행 중인 대결이 너무 많아요.');
      if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
      const made = await once(`rr/${mid}/head`, { a: me, b: to, bet, at: Date.now() });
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
    if (m.b !== me) return fail('받을 수 없는 도전이에요.');
    if (m.status === 'invite') {
      if (!(await debit(mine, m.bet))) return fail('칩이 모자라요.');
      const done = await once(`rr/${id}/answer`, { type: 'accept', hit: randomInt(6), at: Date.now() });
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
    const ok = (await once(sk, { at: Date.now() })).modified;
    // 취소된 판: 도전한 사람만 걸어 둔 코인을 돌려받음 (받는 사람은 아직 안 냄)
    const payout = !ok ? 0 : m.status === 'done' ? (m.winner === me ? m.bet * 2 : 0) : (m.a === me ? m.bet : 0);
    await credit(mine, payout);
    return reply({ ok, payout, chips: await chipsOf(mine) });
  }
  if (q.do === 'rr_ack') {
    if (await read(sk)) await store.delete(`rrof/${mine}/${id}`);
    return reply({ ok: true });
  }
  return fail('알 수 없는 요청이에요.');
}
// ───────── 게임 방: 한글 비(2인), 루미큐브(2~4인) ─────────
//  gm/<id>/s/<번호> 에 상태를 차례로 쌓음. 같은 번호는 먼저 저장한 쪽만 인정(onlyIfNew)해서 동시에 눌러도 안전
const SIZE = { yz: 2, tile: 4, bj: 4, sd: 4 }; // yz: 각자 따로 하고 점수를 겨룸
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

function finish(s, winners) { s.status = 'done'; s.winners = winners; }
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
function start(s) {
  s.status = 'play';
  s.go = Date.now() + COUNT_MS; // 모두가 같은 때에 시작하도록 잠깐 기다렸다가
  s.at = s.go;
  s.pot = s.bet * s.players.length;
  if (s.game === 'bj') return bjStart(s);
  if (s.game === 'sd') return sdStart(s);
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
  // 상금은 나누지 않음: 점수가 같으면 먼저 13칸을 채운 사람
  const best = s.players.filter(p => s.scores[p] === top);
  finish(s, [(s.order ?? []).find(p => best.includes(p)) ?? best[0]]);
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
  if (s.status === 'wait' && late > WAIT_MS) { s.status = 'cancel'; return true; }
  if (s.status !== 'play') return false;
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
  const { hands, pool, nonce, seed, scores, began, dec, fin, sdExchanged, ...rest } = s;
  const out = {
    ...rest, id, me,
    seed: s.status === 'play' && s.players.includes(me) ? seed : undefined,
    hand: hands[me] || [],
    counts: Object.fromEntries(Object.entries(hands).map(([p, h]) => [p, h.length])),
    left_pool: pool.length,
    scores: s.status === 'done' ? scores : me in scores ? { [me]: scores[me] } : {},
    began: !!began[me],
    starts_in: s.status === 'play' && s.go ? Math.max(0, s.go - Date.now()) : 0,
    wait_ms: Math.max(0, (s.status === 'play' ? (s.game === 'tile' || s.game === 'bj' || s.game === 'sd' ? TURN_MS : RAIN_MS) : WAIT_MS) - (Date.now() - s.at)),
  };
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
      const s = cur.s, ticked = tick(s), copy = structuredClone(s);
      const r = change(copy);
      const next = r === true ? copy : s;
      if ((ticked || r === true) && !(await commit(rid, cur.seq + 1, next))) continue;
      if (next.status !== 'wait') await store.delete(`gmopen/${next.game}/${rid}`);
      return { s: next, seq: cur.seq + (ticked || r === true ? 1 : 0), error: typeof r === 'string' ? r : null };
    }
    return { error: '잠시 뒤에 다시 해 주세요.' };
  }
  const answer = r => (r.error ? fail(r.error) : reply({ room: { ...view(id, r.s, me), seq: r.seq } }));

  if (q.do === 'gm_rooms') {
    if (!SIZE[q.game]) return fail('없는 게임이에요.');
    const { blobs } = await store.list({ prefix: `gmopen/${q.game}/` });
    const found = await Promise.all(blobs.slice(0, 30).map(async b => {
      const rid = b.key.split('/').pop(), r = await update(rid);
      return r.s?.status === 'wait' ? { id: rid, host: r.s.host, bet: r.s.bet, count: r.s.players.length, max: SIZE[q.game], joined: r.s.players.includes(me), gone: r.s.out.includes(me) } : null;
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
      return { ...view(rid, r.s, me), seq: r.seq };
    }));
    return reply({ rooms: found.filter(Boolean) });
  }
  const openCount = async () => (await store.list({ prefix: `gmof/${mine}/` })).blobs.length;
  if (q.do === 'gm_create') {
    const bet = Number(q.bet);
    if (!/^[a-z0-9]{8,40}$/.test(id) || !SIZE[q.game]) return fail('요청이 올바르지 않아요.');
    if (!Number.isInteger(bet) || bet < 1 || bet > 200) return fail('배팅금은 1~200코인이에요.'); // 카지노 배팅 한도
    const rid = `${mine}-${id}`;
    if (!(await latest(rid))) {
      if ((await openCount()) >= ROOM_MAX) return fail('참여 중인 방이 너무 많아요.');
      if (!(await debit(mine, bet))) return fail('칩이 모자라요.');
      await commit(rid, 0, { game: q.game, host: me, bet, players: [me], out: [], status: 'wait', at: Date.now(), winners: [], pot: 0, hands: {}, board: [], pool: [], opened: [], passes: 0, misses: {}, scores: {}, began: {}, log: '' });
    }
    await store.setJSON(`gmof/${mine}/${rid}`, 1);
    await store.setJSON(`gmopen/${q.game}/${rid}`, 1);
    return reply({ ok: true, id: rid });
  }

  if (!/^[0-9a-f]+-[a-z0-9]{8,40}$/.test(id)) return fail('없는 방이에요.', 404);
  if (q.do === 'gm_join') {
    const seen = await latest(id);
    if (!seen?.s) return fail('없는 방이에요.', 404);
    if (!seen.s.players.includes(me) && (await openCount()) >= ROOM_MAX) return fail('참여 중인 방이 너무 많아요.');
    // 정산 표시를 먼저 남겨, 중간에 끊겨도 코인을 돌려받을 수 있게 함
    await store.setJSON(`gmof/${mine}/${id}`, 1);
    const already = seen.s.players.includes(me);
    if (!already && !(await debit(mine, seen.s.bet))) return fail('칩이 모자라요.');
    const r = await update(id, s => {
      if (s.players.includes(me)) return false;
      if (s.out.includes(me)) return '나간 방에는 다시 들어갈 수 없어요.';
      if (s.status !== 'wait' || s.players.length >= SIZE[s.game]) return '이미 마감된 방이에요.';
      s.players.push(me);
      return true;
    });
    if (r.error && !already) await credit(mine, seen.s.bet); // 못 들어갔으면 돌려줌
    return r.error ? fail(r.error) : reply({ ok: true });
  }

  const peek = await latest(id);
  if (!peek?.s || !(peek.s.players.includes(me) || peek.s.out.includes(me))) return fail('참여한 방이 아니에요.', 404);
  const inRoom = s => s.players.includes(me) && !s.out.includes(me);

  if (q.do === 'gm_get') return answer(await update(id));
  if (q.do === 'gm_leave') return answer(await update(id, s => {
    if (s.status !== 'wait') return '이미 시작된 방이에요.';
    if (!s.players.includes(me)) return false;
    if (s.host === me) s.status = 'cancel';
    else { s.players = s.players.filter(p => p !== me); s.out.push(me); }
    return true;
  }));
  if (q.do === 'gm_start') return answer(await update(id, s => {
    if (s.host !== me) return '방장만 시작할 수 있어요.';
    if (s.status !== 'wait') return false;
    if (s.players.length < 2) return '2명부터 시작할 수 있어요.';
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
  if (q.do === 'gm_hit' || q.do === 'gm_stand') return answer(await update(id, s => {
    if (s.game !== 'bj' || s.status !== 'play') return '진행 중인 판이 아니에요.';
    if (s.turn !== me) return '내 차례가 아니에요.';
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
  if (q.do === 'gm_quit') return answer(await update(id, s => {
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
    const ok = (await store.setJSON(sk, { at: Date.now() }, { onlyIfNew: true })).modified;
    let payout = 0;
    if (ok && (leftEarly || s.status === 'cancel')) payout = s.bet;
    else if (ok && s.winners.includes(me)) payout = Math.floor(s.pot / s.winners.length);
    await credit(mine, payout);
    return reply({ ok, payout, chips: await chipsOf(mine) });
  }
  if (q.do === 'gm_ack') {
    if (await read(sk)) await store.delete(`gmof/${mine}/${id}`);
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
