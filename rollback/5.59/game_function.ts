// Card Duel rules engine (server-side port of the DP5 browser rules).
// Pure functions: no DOM, no timers, no randomness except the shuffle.
// Both players are humans. The AI logic is not ported.

export const NEED = 3;            // Boost points per Charge or Attack-twice
export const RCOST = { C: 3, A: 0, S: 0 }; // Boost cost to replace (A and S are free as Refresh)
export const FREE_HINTS = 3;
export const TURN_MS = 60000; // time allowed per turn before the server plays for you

const other = (s) => (s === 'P1' ? 'P2' : 'P1');

function shuffle(a) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- values ----------
let _EL = null;
let _D = null;

// Charge bonus: top-5 cards get +3 (charge 1) and +5 (charge 2); other cards +2 and +4.
const TOP_BONUS = [0, 3, 5];
const NORMAL_BONUS = [0, 2, 4];

function actVal(ch, a) {
  const c = ch.ch || 0;
  let v = a.v[_EL.indexOf(ch.e)];
  if (c > 0) {
    const f = finSet(ch, _D);
    v += f && f.has(a.n) ? TOP_BONUS[c] : NORMAL_BONUS[c];
  }
  for (const s of ch.sp) if (a.b[s]) v += a.b[s];
  return v;
}

const FIN = {};
function finSet(ch, D) {
  if (!ch || !D) return null;
  // Naruto: finishers are the cards linked to the character (Story character, sheet 2).
  if (Array.isArray(ch.link)) return new Set(ch.link);
  // WWE keeps the top-5 rule. Football has no finishers.
  if (!ch.sig) return null;
  const key = _EL.join() + '|' + ch.n;
  if (!FIN[key]) {
    const i = _EL.indexOf(ch.e);
    FIN[key] = new Set(
      D.A.map((a, j) => ({ n: a.n, j, v: actVal({ ...ch, ch: 0 }, a), pk: a.v[i] === Math.max(...a.v) ? 1 : 0 }))
        .sort((x, y) => y.v - x.v || y.pk - x.pk || x.j - y.j)
        .slice(0, 5)
        .map((x) => x.n)
    );
  }
  return FIN[key];
}
export function isFin(ch, a, D) {
  const f = finSet(ch, D);
  return !!(f && a && (ch.ch || 0) > 0 && f.has(a.n));
}
export function moveName(ch, a, D) {
  if (!ch.sig) return a.n; // Naruto and football keep their own card names
  return isFin(ch, a, D) ? (ch.ch >= 2 ? ch.fin : ch.sig) : a.n;
}

// Special cards: "add" specials give Strength-like value, others are utilities.
export function specInfo(ch, s, team) {
  let ok = s.u.includes(ch.n);
  if (s.n === 'Final Stand') ok = ok && team.length === 1;
  if (s.n === 'Combination Strike') {
    const e = new Set(team.map((t) => t.e));
    ok = ok && ((e.has('Water') && e.has('Lightning')) || (e.has('Fire') && e.has('Wind')));
  }
  if (s.n === 'Legacy Combination')
    ok = ok && ['Hokage', 'Akatsuki', 'Team 7'].some((g) => team.filter((t) => t.sp.includes(g)).length >= 2);
  if (!ok || s.k !== 'add') return { ok: false, val: 1, kind: 'burn' };
  return { ok: true, val: s.v, kind: 'add' };
}

function impact(P, c, a, s) {
  let v = actVal(P.team[c], P.acts[a]);
  if (s != null) v += specInfo(P.team[c], P.specs[s], P.team).val;
  return v;
}

function power(ch, D) {
  let m = 0;
  for (const a of D.A) m += actVal(ch, a);
  return m / D.A.length;
}

// ---------- deck ----------
function draw(st, k, side) {
  let x;
  if (!st.deck[k].length) {
    if (st.cfg.deck === 'noreshuffle') { st.empty = true; return null; }
    st.deck[k] = shuffle(st.disc[k]);
    st.disc[k] = [];
  }
  x = st.deck[k].pop();
  return x ? (k === 'C' ? { ...x, ch: 0 } : x) : null;
}
function discard(st, k, x) {
  if (!x) return;
  st.disc[k].push(k === 'C' ? { ...x, ch: 0 } : x);
}
function refill(st, sides) {
  for (const side of sides) {
    const P = st[side];
    P.acts.forEach((x, i) => { if (!x) P.acts[i] = draw(st, 'A', side); });
    P.specs.forEach((x, i) => { if (!x) P.specs[i] = draw(st, 'S', side); });
  }
}

// ---------- match setup ----------
export function createMatch(world, cfg) {
  // world = { D: {C,A,S,EL} }; cfg = { n: team size, deck: 'shared'|'noreshuffle' }
  const D = world.D;
  _EL = D.EL; _D = D;
  const st = {
    cfg: { n: cfg.n || 4, deck: cfg.deck || 'shared', mode: cfg.mode === 'expert' ? 'expert' : 'fun' },
    D,
    deck: { C: shuffle(D.C), A: shuffle(D.A), S: shuffle(D.S) },
    disc: { C: [], A: [], S: [] },
    empty: false,
    att: 'P1',
    phase: 'atk',
    atkVal: 0,
    gap: 0,
    sacSide: null,
    bonus: { P1: false, P2: false },
    free: { P1: false, P2: false },
    over: false,
    winner: null,
    moveNo: 0,
    lastAtk: null,
    lastDef: null,
    log: [],
  };
  for (const side of ['P1', 'P2']) {
    st[side] = { team: [], acts: [], specs: [], pts: 0, rep: { C: null, A: null, S: null } };
    for (let i = 0; i < st.cfg.n; i++) {
      st[side].team.push(draw(st, 'C', side));
      st[side].acts.push(draw(st, 'A', side));
      st[side].specs.push(draw(st, 'S', side));
    }
  }
  return st;
}

// ---------- public view (what a player may see) ----------
export function viewFor(st, side) {
  _EL = st.D.EL; _D = st.D;
  const opp = other(side);
  const mine = st[side];
  const theirs = st[opp];
  return {
    side,
    left: st.deadline ? Math.max(0, st.deadline - Date.now()) : 0,
    turnMs: TURN_MS,
    mode: st.cfg.mode || 'fun',
    sacSide: st.sacSide,
    phase: st.phase,
    att: st.att,
    atkVal: st.atkVal,
    again: !!st.again,
    gap: st.gap,
    moveNo: st.moveNo || 0,
    lastAtk: st.lastAtk || null,
    lastDef: st.lastDef || null,
    over: st.over,
    winner: st.winner,
    you: { team: mine.team, acts: mine.acts, specs: mine.specs, pts: mine.pts, bonus: st.bonus[side], free: st.free[side] },
    opp: {
      // Opponent's hand is hidden. Only public information is shown.
      team: theirs.team.map((c) => ({ n: c.n, s: c.s, e: c.e, sp: c.sp, ch: c.ch || 0 })),
      actCount: theirs.acts.filter(Boolean).length,
      specCount: theirs.specs.filter(Boolean).length,
      pts: theirs.pts,
      bonus: st.bonus[opp],
    },
    log: st.log.slice(-30),
  };
}

// ---------- resolution helpers ----------
function applyRep(st, side) {
  const P = st[side];
  const r = P.rep;
  P.rep = { C: null, A: null, S: null };
  if (repCost(r) > P.pts) { r.C = null; if (repCost(r) > P.pts) r.A = null; }
  P.pts -= repCost(r);
  if (r.C != null && P.team[r.C]) {
    const old = P.team[r.C];
    P.team[r.C] = null;
    const n = draw(st, 'C', side);
    if (n) { discard(st, 'C', old); P.team[r.C] = n; st.log.push(`${side} replaced ${old.n} with ${n.n}.`); }
    else P.team[r.C] = old;
  }
  if (r.A != null && P.acts[r.A]) {
    const old = P.acts[r.A];
    P.acts[r.A] = null;
    const n = draw(st, 'A', side);
    if (n) { discard(st, 'A', old); P.acts[r.A] = n; }
    else P.acts[r.A] = old;
  }
  if (r.S != null && P.specs[r.S]) {
    const old = P.specs[r.S];
    P.specs[r.S] = null;
    const n = draw(st, 'S', side);
    if (n) { discard(st, 'S', old); P.specs[r.S] = n; }
    else P.specs[r.S] = old;
  }
}
function repCost(r) { return (r.C != null ? RCOST.C : 0) + (r.A != null ? RCOST.A : 0) + (r.S != null ? RCOST.S : 0); }

function useCards(st, side, c, a, s) {
  const P = st[side];
  if (s != null) { discard(st, 'S', P.specs[s]); P.specs[s] = null; }
  discard(st, 'A', P.acts[a]);
  P.acts[a] = null;
}

function bestSubset(st, T, gap) {
  let b = null;
  const n = T.length;
  for (let m = 1; m < 1 << n; m++) {
    let s = 0, val = 0; const ids = [];
    for (let i = 0; i < n; i++) if (m & (1 << i)) { s += T[i].s; val += power(T[i], st.D); ids.push(i); }
    if (s >= gap) { const sc = val * 10 + s; if (!b || sc < b.sc) b = { sc, ids }; }
  }
  return b ? b.ids : T.map((_, i) => i);
}

function kill(st, side, idx) {
  const T = st[side].team;
  [...idx].sort((a, b) => b - a).forEach((i) => { discard(st, 'C', T[i]); T.splice(i, 1); });
}

// ---------- turn flow ----------
function startTurn(st) {
  if (st.over) return;
  refill(st, ['P1', 'P2']);
  if (!st.P1.team.length || !st.P2.team.length) return endMatch(st, false);
  if (st.cfg.deck === 'noreshuffle' && (!st.P1.acts.some(Boolean) || !st.P2.acts.some(Boolean))) return endMatch(st, true);
  st.again = false;
  if (st.bonus[st.att]) { st.bonus[st.att] = false; st.again = true; st.log.push(`${st.att} attacks twice.`); }
  else st.att = other(st.att);
  st.free = { P1: false, P2: false };
  st.phase = 'atk';
  st.atkVal = 0;
  if (!st[st.att].acts.some(Boolean)) {
    // Attacker has no action cards.
    if (st.cfg.deck === 'noreshuffle') return endMatch(st, true);
    st.log.push(`${st.att} has no action cards left.`);
    return endMatch(st, true);
  }
}

function resolve(st, att, def, a, d) {
  if (d >= a) {
    const sur = d - a;
    st[def].pts += sur;
    st.log.push(`${def} blocked. +${sur} Boost.`);
    st.phase = 'atk';
    return startTurn(st);
  }
  const gap = a - d;
  st.gap = gap;
  const T = st[def].team;
  const tot = T.reduce((x, t) => x + t.s, 0);
  if (tot < gap) {
    T.forEach((t) => discard(st, 'C', t));
    st[def].team = [];
    st.log.push(`${def} cannot cover a gap of ${gap}. Whole team falls.`);
    return startTurn(st);
  }
  st.phase = 'sac';
  st.sacSide = def;
  st.log.push(`Gap ${gap}: ${def} must sacrifice.`);
}

export function sacrifice(st, side, idx) {
  if (st.phase !== 'sac' || side !== st.sacSide) return err('Not your sacrifice.');
  const T = st[side].team;
  const set = [...new Set(idx)];
  if (set.some((i) => !Number.isInteger(i) || i < 0 || i >= T.length)) return err('Bad character index.');
  const sum = set.reduce((x, i) => x + T[i].s, 0);
  if (sum < st.gap) return err(`Sacrifice must total ${st.gap} or more.`);
  const sur = sum - st.gap;
  st[side].pts += sur;
  kill(st, side, set);
  st.log.push(`${side} sacrifices ${set.length} character(s).`);
  st.phase = 'atk';
  st.sacSide = null;
  startTurn(st);
  return ok();
}

function endMatch(st, deckOut) {
  st.over = true;
  st.phase = 'over';
  if (!deckOut) {
    st.winner = st.P1.team.length ? 'P1' : 'P2';
  } else {
    const sp = st.P1.team.reduce((x, t) => x + t.s, 0);
    const sa = st.P2.team.reduce((x, t) => x + t.s, 0);
    st.winner = sp > sa ? 'P1' : sa > sp ? 'P2' : st.P1.team.length >= st.P2.team.length ? 'P1' : 'P2';
  }
  st.log.push(`Match over. Winner: ${st.winner}.`);
}

// ---------- actions ----------
const ok = () => ({ ok: true });
const err = (msg) => ({ ok: false, error: msg });

/**
 * Apply one player action. Returns { ok, error? }. Mutates st on success only.
 * Actions:
 *  { type:'play', c, a, s?, rep? }   attacker or defender plays a hit
 *  { type:'charge', c }              attacker spends NEED to Charge a character
 *  { type:'double' }                 attacker spends NEED to attack twice
 *  { type:'util', si, ci? }          use a utility special once per turn
 *  { type:'sacrifice', idx:[...] }   defender covers a gap
 */
export function apply(st, side, action) {
  _EL = st.D.EL; _D = st.D;
  if (st.over) return err('Match is over.');
  if (!action || typeof action !== 'object') return err('Bad action.');
  const P = st[side];
  if (!P) return err('Bad side.');
  const isAtt = side === st.att;

  if (action.type === 'sacrifice') return sacrifice(st, side, action.idx || []);
  if (st.phase === 'sac') return err('Waiting for a sacrifice.');

  if (action.type === 'charge' || action.type === 'double') {
    if (!isAtt || st.phase !== 'atk') return err('You can only spend Boost on your attack.');
    if (P.pts < NEED) return err('Not enough Boost.');
    if (action.type === 'charge') {
      const ch = P.team[action.c];
      if (!ch) return err('No such character.');
      if ((ch.ch || 0) >= 2) return err('Already charged twice.');
      P.pts -= NEED;
      ch.ch = (ch.ch || 0) + 1;
      st.log.push(`${side} charges ${ch.n} (level ${ch.ch}).`);
      return ok();
    }
    if (st.bonus[side]) return err('Attack twice already set.');
    P.pts -= NEED;
    st.bonus[side] = true;
    st.log.push(`${side} will attack twice.`);
    return ok();
  }

  if (action.type === 'swap' || action.type === 'revive') {
    if (!isAtt || st.phase !== 'atk') return err('You can only spend Boost on your attack.');
    const cost = action.type === 'revive' ? 2 * NEED : NEED;
    if (P.pts < cost) return err('Not enough Boost.');
    if (action.type === 'swap') {
      const old = P.team[action.c];
      if (!old) return err('Pick a character to swap.');
      const n = draw(st, 'C', side);
      if (!n) return err('No characters left to draw.');
      P.pts -= cost;
      discard(st, 'C', old);
      P.team[action.c] = n;
      st.log.push(`${side} spends a Boost to swap ${old.n} for ${n.n}.`);
    } else {
      if (P.team.length >= st.cfg.n) return err('Your team is full.');
      const n = draw(st, 'C', side);
      if (!n) return err('No characters left to draw.');
      P.pts -= cost;
      P.team.push(n);
      st.log.push(`${side} spends 2 Boosts to revive: ${n.n} joins.`);
    }
    return ok();
  }

  if (action.type === 'util') {
    if (st.free[side]) return err('Utility already used this turn.');
    if (st.phase !== 'atk' && st.phase !== 'def') return err('Not a playing phase.');
    if (st.phase === 'atk' && !isAtt) return err('Not your turn.');
    if (st.phase === 'def' && isAtt) return err('Not your turn.');
    const s = P.specs[action.si];
    if (!s || s.k === 'add') return err('Not a utility special.');
    if (!P.team.some((t) => s.u.includes(t.n))) return err('No character can use this special.');
    P.specs[action.si] = null;
    discard(st, 'S', s);
    P.specs[action.si] = draw(st, 'S', side);
    if (s.k === 'revive') {
      const n = draw(st, 'C', side);
      if (n) P.team.push(n);
    } else {
      const ci = action.ci;
      if (ci == null || !P.team[ci]) return err('Pick a character to swap.');
      const n = draw(st, 'C', side);
      if (n) { const old = P.team[ci]; discard(st, 'C', old); P.team[ci] = n; }
    }
    st.free[side] = true;
    st.log.push(`${side} uses ${s.n}.`);
    return ok();
  }

  if (action.type === 'play') {
    const expected = st.phase === 'atk' ? st.att : st.phase === 'def' ? other(st.att) : null;
    if (side !== expected) return err('Not your turn to play.');
    const ch = P.team[action.c];
    const a = P.acts[action.a];
    if (!ch) return err('No such character.');
    if (!a) return err('No such action card.');
    if (action.s != null && !P.specs[action.s]) return err('No such special.');
    const s = action.s ?? null;

    // Rep (Boost replacements) are chosen with the play, as in the browser.
    P.rep = normaliseRep(P, action.rep);

    const v = impact(P, action.c, action.a, s);
    const desc = `${ch.n} + ${moveName(ch, a, st.D)}${s != null ? ' + ' + P.specs[s].n : ''}`;
    st.moveNo = (st.moveNo || 0) + 1;
    if (st.phase === 'atk') {
      st.lastAtk = { side, ch: ch.n };
      st.lastDef = null;
    } else {
      st.lastDef = { side, ch: ch.n };
    }
    useCards(st, side, action.c, action.a, s);
    applyRep(st, side);

    if (st.phase === 'atk') {
      st.atkVal = v;
      st.log.push(`${side} attacks: ${desc} = ${v}.`);
      st.phase = 'def';
      if (!st[other(side)].acts.some(Boolean)) {
        st.log.push(`${other(side)} has no action cards and defends with 0.`);
        resolve(st, st.att, other(side), v, 0);
      }
      return ok();
    }
    st.log.push(`${side} defends: ${desc} = ${v}.`);
    resolve(st, st.att, side, st.atkVal, v);
    return ok();
  }

  return err('Unknown action.');
}

function normaliseRep(P, rep) {
  const r = { C: null, A: null, S: null };
  if (!rep) return r;
  // Boost-for-replace is removed. Replacing happens only through the Swap special card.
  if (rep.A != null && P.acts[rep.A]) r.A = rep.A;
  if (rep.S != null && P.specs[rep.S]) r.S = rep.S;
  return r;
}

// ---------- turn clock ----------
// A new deadline starts whenever the turn changes (phase, attacker, or sacrifice).
export function ensureDeadline(st) {
  _EL = st.D.EL; _D = st.D;
  if (st.over) { st.deadline = null; return; }
  const key = [st.phase, st.att, st.sacSide, st.log.length].join('|');
  if (st.deadlineKey !== key) { st.deadlineKey = key; st.deadline = Date.now() + TURN_MS; }
}

// Best legal play for a side: strongest when attacking, cheapest block when defending.
function bestPlay(st, side) {
  const P = st[side];
  const opts = [];
  P.team.forEach((ch, c) => P.acts.forEach((a, ai) => {
    if (!a) return;
    const base = actVal(ch, a);
    opts.push({ c, a: ai, s: null, v: base });
    P.specs.forEach((sp, si) => { if (!sp) return; opts.push({ c, a: ai, s: si, v: base + specInfo(ch, sp, P.team).val }); });
  }));
  if (!opts.length) return null;
  let pick;
  if (st.phase === 'atk') pick = opts.reduce((b, o) => (o.v > b.v ? o : b));
  else {
    const ok = opts.filter((o) => o.v >= st.atkVal);
    pick = ok.length ? ok.reduce((b, o) => (o.v < b.v ? o : b)) : opts.reduce((b, o) => (o.v > b.v ? o : b));
  }
  return { type: 'play', c: pick.c, a: pick.a, s: pick.s };
}

// If the clock has run out, play for the side whose turn it is. Returns true if it moved.
export function autoPlay(st) {
  _EL = st.D.EL; _D = st.D;
  if (st.over || !st.deadline || Date.now() < st.deadline) return false;
  if (st.phase === 'sac') {
    const side = st.sacSide;
    const r = apply(st, side, { type: 'sacrifice', idx: bestSubset(st, st[side].team, st.gap) });
    if (r.ok) st.log.push(`${side} ran out of time and sacrificed.`);
    return r.ok;
  }
  const side = st.phase === 'atk' ? st.att : other(st.att);
  const move = bestPlay(st, side);
  if (!move) return false;
  const r = apply(st, side, move);
  if (r.ok) st.log.push(`${side} ran out of time: played automatically.`);
  return r.ok;
}

// ============================================================
// Card Duel online game function (Phase 2).
// Actions are POSTed as JSON: { action: "...", ... }
// Requires a signed-in user's token in the Authorization header.
// ============================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const WORLDS_URL = 'https://yesnoyes2026.github.io/card-duel/worlds.json';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS = {
  'Access-Control-Allow-Origin': 'https://yesnoyes2026.github.io',
  'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

let worldCache: Record<string, { D: any }> | null = null;
async function getWorld(name: string) {
  if (!worldCache) worldCache = await (await fetch(WORLDS_URL)).json();
  const w = worldCache[name];
  if (!w) throw new Error('Unknown world');
  return w;
}

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

function makeCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

async function loadMatch(id: string) {
  const { data, error } = await admin.from('matches').select('*').eq('id', id).single();
  if (error || !data) throw new Error('Match not found');
  return data;
}

// Open = waiting for 15 minutes at most, active with a move in the last 30 minutes.
const WAIT_MS = 15 * 60 * 1000;
const IDLE_MS = 30 * 60 * 1000;
function isLive(m: any) {
  const age = Date.now() - Date.parse(m.updated_at);
  return m.status === 'waiting' ? age < WAIT_MS : age < IDLE_MS;
}
async function withNames(view: any, m: any) {
  const ids = [m.p1, m.p2].filter(Boolean);
  const { data } = await admin.from('profiles').select('id,username').in('id', ids);
  const nm = (id: string) => (data || []).find((p: any) => p.id === id)?.username || '';
  const me = view.side === 'P1' ? m.p1 : m.p2;
  const opp = view.side === 'P1' ? m.p2 : m.p1;
  view.names = { me: nm(me), opp: nm(opp) };
  return view;
}
async function openMatchesFor(uid: string) {
  const { data } = await admin.from('matches').select('*')
    .or(`p1.eq.${uid},p2.eq.${uid},invited.eq.${uid}`).neq('status', 'over');
  return (data || []).filter(isLive);
}

async function saveState(m: any, st: any) {
  const { error } = await admin.from('matches').update({
    state: st, status: st.over ? 'over' : 'active', updated_at: new Date().toISOString(),
  }).eq('id', m.id);
  if (error) throw new Error(error.message);
}

function sideOf(m: any, uid: string): 'P1' | 'P2' {
  if (m.p1 === uid) return 'P1';
  if (m.p2 === uid) return 'P2';
  throw new Error('You are not in this match');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  try {
    // Who is calling?
    const token = (req.headers.get('Authorization') || '').replace('Bearer ', '');
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: 'Bearer ' + token } },
      auth: { persistSession: false },
    });
    const { data: u } = await userClient.auth.getUser(token);
    if (!u?.user) return json({ error: 'Please sign in.' }, 401);
    const uid = u.user.id;

    const body = await req.json();
    const a = body.action;

    if (a === 'find_user') {
      const { data } = await admin.from('profiles').select('id,username')
        .ilike('username', String(body.username || '').trim()).limit(1);
      if (!data?.length) return json({ error: 'No player with that username.' }, 404);
      return json({ user: data[0] });
    }

    if (a === 'friend_request') {
      if (body.user_id === uid) return json({ error: 'That is you.' }, 400);
      const { error } = await admin.from('friendships').insert({ requester: uid, addressee: body.user_id });
      if (error) return json({ error: 'Already friends or requested.' }, 400);
      return json({ ok: true });
    }

    if (a === 'friend_respond') {
      if (body.accept) {
        const { error } = await admin.from('friendships').update({ status: 'accepted' })
          .eq('requester', body.user_id).eq('addressee', uid).eq('status', 'pending');
        if (error) return json({ error: error.message }, 400);
      } else {
        await admin.from('friendships').delete().eq('requester', body.user_id).eq('addressee', uid);
      }
      return json({ ok: true });
    }

    if (a === 'friends') {
      const { data: rows } = await admin.from('friendships').select('*')
        .or(`requester.eq.${uid},addressee.eq.${uid}`);
      const ids = new Set<string>();
      (rows || []).forEach((r: any) => ids.add(r.requester === uid ? r.addressee : r.requester));
      const { data: profs } = ids.size
        ? await admin.from('profiles').select('id,username').in('id', [...ids])
        : { data: [] as any[] };
      const name = (id: string) => profs?.find((p: any) => p.id === id)?.username || '?';
      const { data: mine } = await admin.from('matches').select('*')
        .or(`p1.eq.${uid},p2.eq.${uid},invited.eq.${uid}`).neq('status', 'over');
      const live = (mine || []).filter(isLive);
      const friendIds = (rows || []).filter((r: any) => r.status === 'accepted')
        .map((r: any) => (r.requester === uid ? r.addressee : r.requester));
      const friends = await Promise.all(friendIds.map(async (id: string) => {
        const busy = (await openMatchesFor(id)).some((m: any) => m.p1 === id || m.p2 === id);
        const inc = live.find((m: any) => m.status === 'waiting' && m.p1 === id && m.invited === uid);
        const sent = live.some((m: any) => m.status === 'waiting' && m.p1 === uid && m.invited === id);
        return { id, username: name(id), busy, sent, challenge: inc ? { match_id: inc.id, world: inc.world, mode: inc.cfg?.mode || 'fun' } : null };
      }));
      return json({
        friends,
        incoming: (rows || []).filter((r: any) => r.status === 'pending' && r.addressee === uid)
          .map((r: any) => ({ id: r.requester, username: name(r.requester) })),
      });
    }

    if (a === 'random_list') {
      const { data: rows } = await admin.from('matches').select('id,world,p1,updated_at,cfg')
        .eq('random', true).eq('status', 'waiting').neq('p1', uid);
      const live = (rows || []).filter(isLive);
      const ids = [...new Set(live.map((r: any) => r.p1))];
      const { data: profs } = ids.length
        ? await admin.from('profiles').select('id,username').in('id', ids)
        : { data: [] as any[] };
      return json({
        games: live.map((r: any) => ({
          id: r.id, world: r.world, mode: r.cfg?.mode || 'fun',
          username: (profs || []).find((p: any) => p.id === r.p1)?.username || '?',
        })),
      });
    }

    if (a === 'create_match') {
      // Invite code (no friend) or challenge a friend (friend_id).
      if ((await openMatchesFor(uid)).length) return json({ error: 'Finish your open match first. Only one match at a time.' }, 400);
      const world = body.world || 'naruto';
      const w = await getWorld(world);
      const cfg = { n: body.n || 4, deck: body.deck || 'shared', mode: body.mode === 'expert' ? 'expert' : 'fun' };
      const st = createMatch(w, cfg);
      let code: string | null = null;
      let invited: string | null = null;
      const random = !!body.random;
      if (random) {
        // Published random game: anyone can jump in.
      } else if (body.friend_id) {
        const { data: f } = await admin.from('friendships').select('*').eq('status', 'accepted')
          .or(`and(requester.eq.${uid},addressee.eq.${body.friend_id}),and(requester.eq.${body.friend_id},addressee.eq.${uid})`);
        if (!f?.length) return json({ error: 'You can only challenge friends.' }, 403);
        invited = body.friend_id;
      } else {
        code = makeCode();
      }
      const { data, error } = await admin.from('matches').insert({
        code, world, cfg, p1: uid, invited, state: st, status: 'waiting', random,
      }).select('id,code').single();
      if (error) return json({ error: error.message }, 500);
      return json({ match_id: data.id, code: data.code });
    }

    if (a === 'join') {
      // Join by code, or accept a friend's challenge by match_id.
      let q = admin.from('matches').select('*').eq('status', 'waiting');
      q = body.code ? q.eq('code', String(body.code).toUpperCase().trim()) : q.eq('id', body.match_id);
      const { data: m } = await q.single();
      if (!m) return json({ error: 'No open match found.' }, 404);
      if (m.p1 === uid) return json({ error: 'You cannot join your own match.' }, 400);
      if (!isLive(m)) return json({ error: 'That code has expired.' }, 400);
      if ((await openMatchesFor(uid)).some((x: any) => x.id !== m.id)) return json({ error: 'Finish your open match first. Only one match at a time.' }, 400);
      if (m.invited && m.invited !== uid) return json({ error: 'That challenge is for someone else.' }, 403);
      const { data: taken, error } = await admin.from('matches').update({ p2: uid, status: 'active', updated_at: new Date().toISOString() })
        .eq('id', m.id).eq('status', 'waiting').select('id');
      if (error) return json({ error: error.message }, 500);
      if (!taken?.length) return json({ error: 'That game was taken.' }, 409);
      return json({ match_id: m.id });
    }

    if (a === 'my_matches') {
      const data = await openMatchesFor(uid);
      return json({ matches: data.map((m: any) => ({ id: m.id, world: m.world, status: m.status, code: m.code, p1: m.p1, p2: m.p2, invited: m.invited, random: m.random, mode: m.cfg?.mode || 'fun', mine: m.p1 === uid, updated_at: m.updated_at })) });
    }

    if (a === 'state' || a === 'play') {
      const m = await loadMatch(body.match_id);
      const side = sideOf(m, uid);
      if (m.status === 'waiting') return json({ waiting: true, code: m.code });
      const st = m.state;
      const before = JSON.stringify(st);
      ensureDeadline(st);
      autoPlay(st);                       // plays for a player who ran out of time
      if (a === 'play') {
        const r = apply(st, side, body.move);
        if (!r.ok) {
          if (JSON.stringify(st) !== before) await saveState(m, st);
          return json({ error: r.error }, 400);
        }
      }
      ensureDeadline(st);
      if (JSON.stringify(st) !== before || a === 'play') await saveState(m, st);
      return json({ view: await withNames(viewFor(st, side), m) });
    }

    if (a === 'forfeit') {
      const m = await loadMatch(body.match_id);
      const side = sideOf(m, uid);
      if (m.status === 'over') return json({ ok: true });
      if (m.status === 'waiting') {
        const { error } = await admin.from('matches').update({
          status: 'over', updated_at: new Date().toISOString(),
        }).eq('id', m.id);
        if (error) throw new Error(error.message);
        return json({ ok: true });
      }
      const st = m.state;
      st.over = true;
      st.winner = side === 'P1' ? 'P2' : 'P1';
      st.phase = 'over';
      await saveState(m, st);
      return json({ ok: true });
    }

    return json({ error: 'Unknown action.' }, 400);
  } catch (e) {
    return json({ error: (e as Error).message || 'Server error' }, 500);
  }
});