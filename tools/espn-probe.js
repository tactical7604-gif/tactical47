// One-off probe (branch espn-metrics-test only): which ESPN fields exist for EPL matches and players.
const CORE = 'https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1';
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1';
const d = new Date(); const season = d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1;
const get = async u => { const r = await fetch(u.replace(/^http:/, 'https:'), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); };
const names = j => (((j.splits || {}).categories) || []).flatMap(c => (c.stats || []).map(s => s.name + '=' + s.value));
(async () => {
  const sb = await get(`${SITE}/scoreboard?dates=${season}0701-${season + 1}0630&limit=500`);
  const ev = (sb.events || []);
  const done = ev.filter(e => e.status && e.status.type && e.status.type.completed);
  console.log('SCOREBOARD events', ev.length, 'completed', done.length, 'first', ev[0] && ev[0].date, 'last', ev[ev.length - 1] && ev[ev.length - 1].date);
  const e = done[done.length - 1];
  const c = e.competitions[0];
  console.log('EVENT', e.id, e.name, c.competitors.map(x => x.id + ' ' + x.homeAway + ' ' + x.score).join(' | '));
  const cs = await get(`${CORE}/events/${e.id}/competitions/${e.id}/competitors/${c.competitors[0].id}/statistics`);
  console.log('MATCH STATS', names(cs).join(' '));
  const L = await get(`${CORE}/seasons/${season}/types/1/leaders`);
  const cat = (L.categories || []).find(x => x.name === 'goals') || L.categories[0];
  const ref = cat.leaders[0].athlete.$ref; const aid = (ref.match(/athletes\/(\d+)/) || [])[1];
  console.log('LEADER', cat.name, aid, cat.leaders[0].value, 'keys', Object.keys(cat.leaders[0]).join(','));
  const as = await get(`${CORE}/seasons/${season}/types/1/athletes/${aid}/statistics`);
  console.log('ATHLETE STATS', names(as).join(' '));
  const a = await get(ref);
  console.log('ATHLETE', a.displayName, a.team && a.team.$ref);
  const gl = L.categories.find(x => x.name === 'saves');
  if (gl) { const gid = (gl.leaders[0].athlete.$ref.match(/athletes\/(\d+)/) || [])[1]; const g = await get(`${CORE}/seasons/${season}/types/1/athletes/${gid}/statistics`); console.log('KEEPER STATS', names(g).filter(s => /expect|prevent|save|conced|faced/i.test(s)).join(' ')); }
})().catch(e => { console.log('FAIL', e.message); process.exit(1); });
