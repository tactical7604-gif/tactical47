// EPL team + player metrics → data/metrics.json, read by the app's '지표' tab (and copied into the 투자실 app by the Tue/Fri task).
// Runs on GitHub Actions every 6 hours (.github/workflows/metrics.yml). Plain Node 20, no packages.
// Source: ESPN's public data (the same place the app reads fixtures from). FotMob has refused automated requests (HTTP 401) since 2026-12-01.
// Team numbers are added up from each finished match's team stats (xG, xGA, npxG, goals prevented, box touches, final-third regains),
// so a match is fetched once and kept in data/metrics-matches.json. Nothing is guessed: a part that fails is listed in `missing`,
// and if ESPN can't be read at all the run fails (red in GitHub) and the last good copy stays in place.

const fs = require('fs');
const OUT = 'data/metrics.json';
const CACHE = 'data/metrics-matches.json';
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1';
const STAND = 'https://site.api.espn.com/apis/v2/sports/soccer/eng.1/standings';
const CORE = 'https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1';
const now = new Date();
const SEASON = now.getMonth() >= 6 ? now.getFullYear() : now.getFullYear() - 1;   /* ESPN names a season by its start year */

const KO = {
  'Arsenal': '아스널', 'Manchester City': '맨시티', 'Brighton & Hove Albion': '브라이튼', 'Brighton and Hove Albion': '브라이튼', 'Chelsea': '첼시',
  'Liverpool': '리버풀', 'Brentford': '브렌트퍼드', 'Everton': '에버턴', 'AFC Bournemouth': '본머스', 'Bournemouth': '본머스',
  'Tottenham Hotspur': '토트넘', 'Aston Villa': '아스톤 빌라', 'Hull City': '헐 시티', 'Leeds United': '리즈', 'Newcastle United': '뉴캐슬',
  'Ipswich Town': '입스위치', 'Fulham': '풀럼', 'Coventry City': '코번트리', 'Manchester United': '맨유', 'Crystal Palace': '크리스탈 팰리스',
  'Nottingham Forest': '노팅엄', 'Sunderland': '선덜랜드', 'West Ham United': '웨스트햄', 'Burnley': '번리', 'Wolverhampton Wanderers': '울버햄튼',
  'Leicester City': '레스터', 'Southampton': '사우샘프턴'
};
const ko = n => KO[n] || n;
const num = x => (x == null || !Number.isFinite(+x)) ? null : +x;
const r2 = x => num(x) == null ? null : Math.round(+x * 100) / 100;
const why = e => String((e && e.cause && (e.cause.code || e.cause.message)) || (e && e.message) || e);
const sleep = ms => new Promise(res => setTimeout(res, ms));

async function get(url, tries = 3) {
  url = String(url).replace(/^http:/, 'https:').replace('.espn.pvt/', '.espn.com/');
  for (let k = 0; k < tries; k++) {
    try {
      const r = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } catch (e) { if (k === tries - 1) throw e; await sleep(2000 * (k + 1)); }
  }
}
/* run fn over items, a few at a time, so ESPN gets a gentle trickle of requests */
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); await sleep(150); }
  }));
  return out;
}
const flat = j => { const o = {}; (((j || {}).splits || {}).categories || []).forEach(c => (c.stats || []).forEach(s => { if (s && s.name) o[s.name] = num(s.value); })); return o; };
const idOf = ref => (String(ref || '').match(/\/(\d+)(?:\?|$)/) || [])[1] || '';

/* chance of each result from the two teams' xG (Poisson), → expected points */
function xPts(a, b) {
  const p = l => { const r = []; let f = Math.exp(-l); for (let k = 0; k <= 10; k++) { r.push(f); f = f * l / (k + 1); } return r; };
  const pa = p(a), pb = p(b); let w = 0, d = 0;
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) { const q = pa[i] * pb[j]; if (i > j) w += q; else if (i === j) d += q; }
  return 3 * w + d;
}

(async () => {
  const cache = fs.existsSync(CACHE) ? JSON.parse(fs.readFileSync(CACHE, 'utf8')) : {};
  if (cache.season !== SEASON) { cache.season = SEASON; cache.matches = {}; cache.names = {}; }
  const out = { at: now.toISOString(), src: [{ name: 'ESPN', url: 'https://www.espn.com/soccer/stats/_/league/ENG.1' }], missing: [], season: `${SEASON}/${SEASON + 1}` };

  /* 1) table: rank, played, W/D/L, points, goals */
  let entries;
  try { entries = ((((await get(STAND)).children || [])[0] || {}).standings || {}).entries || []; }
  catch (e) { console.log('standings failed:', why(e)); process.exit(1); }
  if (!entries.length) { console.log('standings empty'); process.exit(1); }
  const teams = new Map();
  for (const en of entries) {
    const s = {}; (en.stats || []).forEach(x => { s[x.name] = num(x.value); });
    const tm = en.team || {};
    teams.set(String(tm.id), { id: String(tm.id), name: tm.displayName, ko: ko(tm.displayName), rank: s.rank, mp: s.gamesPlayed, w: s.wins, d: s.ties, l: s.losses, pts: s.points, g: s.pointsFor, ga: s.pointsAgainst });
  }

  /* 2) finished league matches, from each team's schedule */
  const evs = new Map();
  await pool([...teams.keys()], 4, async id => {
    try {
      const j = await get(`${SITE}/teams/${id}/schedule?season=${SEASON}`);
      for (const e of j.events || []) {
        const c = (e.competitions || [])[0] || {};
        if (!(((c.status || {}).type || {}).completed)) continue;
        const cs = c.competitors || [];
        if (cs.length === 2 && cs.every(x => teams.has(String(x.id)))) evs.set(String(e.id), cs.map(x => ({ id: String(x.id), g: num((x.score || {}).value) })));
      }
    } catch (e) { out.missing.push('일정 ' + teams.get(id).ko + ': ' + why(e)); }
  });

  /* 3) team stats for matches we haven't stored yet */
  const KEEP = { expectedGoals: 'xg', expectedGoalsConceded: 'xga', expectedGoalsNonPenalty: 'npxg', goalsPrevented: 'gp', touchesInOppBox: 'box', possWonAtt3rd: 'won3', ppda: 'ppda', penaltyKickShots: 'pk' };
  const todo = [...evs.keys()].filter(id => !cache.matches[id]);
  let failed = 0;
  await pool(todo, 3, async eid => {
    try {
      const side = await Promise.all(evs.get(eid).map(async t => {
        const s = flat(await get(`${CORE}/events/${eid}/competitions/${eid}/competitors/${t.id}/statistics`));
        const o = { id: t.id, g: t.g }; for (const [k, v] of Object.entries(KEEP)) o[v] = r2(s[k]);
        return o;
      }));
      if (side.some(o => o.xg == null)) throw new Error('no xG yet');
      cache.matches[eid] = side;
    } catch (e) { failed++; if (failed <= 3) console.log('match', eid, why(e)); }
  });
  if (failed) out.missing.push(`경기 ${failed}개 기록 아직 못 받음 (다음 실행 때 다시)`);

  /* 4) add matches up per team */
  for (const t of teams.values()) Object.assign(t, { xg: 0, xga: 0, npxg: 0, gp: 0, boxTouch: 0, won3: 0, ppdaSum: 0, ppdaN: 0, pkWon: 0, xpts: 0, xmp: 0 });
  for (const eid of evs.keys()) {
    const m = cache.matches[eid]; if (!m) continue;
    const [a, b] = m;
    for (const [me, op] of [[a, b], [b, a]]) {
      const t = teams.get(me.id); if (!t) continue;
      t.xg += me.xg; t.xga += (me.xga != null ? me.xga : op.xg); t.npxg += (me.npxg != null ? me.npxg : me.xg);
      t.gp += me.gp || 0; t.boxTouch += me.box || 0; t.won3 += me.won3 || 0; t.pkWon += me.pk || 0;
      if (me.ppda != null) { t.ppdaSum += me.ppda; t.ppdaN++; }
      t.xpts += xPts(me.xg, op.xg); t.xmp++;
    }
  }
  for (const t of teams.values()) {
    const n = t.xmp;
    if (!n) { for (const k of ['xg', 'xga', 'npxg', 'gp', 'boxTouch', 'pkWon', 'xpts']) t[k] = null; }
    else {
      for (const k of ['xg', 'xga', 'npxg', 'gp', 'xpts']) t[k] = r2(t[k]);
      t.xgd = r2(t.xg - t.xga);
      t.luckG = r2(t.g - t.xg);          /* goals − xG   (+ = 결정력/운) */
      t.luckGA = r2(t.xga - t.ga);       /* xGA − conceded (+ = 덜 먹음) */
      t.luckPts = r2(t.pts - t.xpts);    /* pts − xPTS   (+ = 운이 좋았음) */
      t.boxTouchPm = r2(t.boxTouch / n);
      t.won3rd = r2(t.won3 / n);         /* per match, as the app shows it */
      t.ppda = t.ppdaN ? r2(t.ppdaSum / t.ppdaN) : null;
      if (n < t.mp) t.xmpShort = t.mp - n;   /* matches in the table but not yet in the xG sums */
    }
    t.gpm = t.mp ? r2(t.g / t.mp) : null; t.gapm = t.mp ? r2(t.ga / t.mp) : null;
    for (const k of ['won3', 'ppdaSum', 'ppdaN']) delete t[k];
  }
  [...teams.values()].filter(t => t.xpts != null).sort((a, b) => b.xpts - a.xpts).forEach((t, i) => { t.xrank = i + 1; });

  /* 5) team season numbers ESPN keeps per team (big chances made, possession, shots on target) */
  await pool([...teams.keys()], 4, async id => {
    try { const s = flat(await get(`${CORE}/seasons/${SEASON}/types/1/teams/${id}/statistics`)); const t = teams.get(id); t.bigCh = num(s.bigChanceCreated); t.poss = r2(s.possessionPct); t.sot = num(s.shotsOnTarget); }
    catch (e) { out.missing.push('팀 시즌 기록 ' + teams.get(id).ko + ': ' + why(e)); }
  });

  /* 6) players: ESPN's season player stats have no xG/xA, so only lists it does have. Pool = everyone in ESPN's league leader lists. */
  out.players = {};
  try {
    const L = await get(`${CORE}/seasons/${SEASON}/types/1/leaders`);
    const ids = new Map();
    for (const c of L.categories || []) for (const l of c.leaders || []) { const a = idOf((l.athlete || {}).$ref); if (a && !ids.has(a)) ids.set(a, idOf((l.team || {}).$ref)); }
    const rows = (await pool([...ids.keys()], 4, async a => {
      try {
        if (!cache.names[a]) { const p = await get(`${CORE}/seasons/${SEASON}/athletes/${a}`); cache.names[a] = p.displayName || p.fullName || a; }
        const s = flat(await get(`${CORE}/seasons/${SEASON}/types/1/athletes/${a}/statistics`));
        const tid = ids.get(a), tn = teams.has(tid) ? teams.get(tid).name : '';
        return { name: cache.names[a], team: tn, teamKo: ko(tn), mins: s.minutes, bigCr: s.bigChanceCreated, chances: s.shotAssists, mp: s.appearances };
      } catch (e) { return null; }
    })).filter(Boolean);
    const top = (k, sub) => rows.filter(r => r[k] != null && r[k] > 0).sort((a, b) => b[k] - a[k]).slice(0, 15)
      .map(r => ({ name: r.name, team: r.team, teamKo: r.teamKo, v: r2(r[k]), sub: sub ? sub(r) : null, mp: r.mp || null }));
    out.players.bigCr = top('bigCr');
    out.players.chances = top('chances', r => r.mins ? r2(r.chances * 90 / r.mins) : null);
    out.missing.push(`선수 순위는 ESPN 상위 선수 ${rows.length}명 중에서 뽑음 · 선수 xG·xA·xGOT·막은 골은 ESPN 시즌 기록에 없음`);
  } catch (e) { out.missing.push('선수 목록: ' + why(e)); }

  out.teams = [...teams.values()].sort((a, b) => (a.rank || 99) - (b.rank || 99));
  for (const t of out.teams) delete t.xmp;
  const withXg = out.teams.filter(t => t.xg != null).length;
  console.log('matches', evs.size, '· new', todo.length - failed, '· failed', failed, '· teams with xG', withXg, '· players', Object.keys(out.players).join(','), '· missing', out.missing.length);
  fs.mkdirSync('data', { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(cache));
  if (withXg < out.teams.length / 2) {   /* most teams without xG means ESPN changed something: keep the last good copy and fail loudly */
    console.log('too few teams with xG; keeping last copy');
    process.exit(1);
  }
  fs.writeFileSync(OUT, JSON.stringify(out));
})().catch(e => { console.log('failed:', why(e)); process.exit(1); });
