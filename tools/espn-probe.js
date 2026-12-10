// One-off probe (branch espn-metrics-test only): lists which stat names ESPN gives for EPL teams and leaders.
const CORE = 'https://sports.core.api.espn.com/v2/sports/soccer/leagues/eng.1';
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1';
const d = new Date(); const season = d.getMonth() >= 6 ? d.getFullYear() : d.getFullYear() - 1;
const get = async u => { const r = await fetch(u.replace(/^http:/, 'https:'), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(r.status + ' ' + u); return r.json(); };
(async () => {
  const t = await get(`${SITE}/teams`);
  const teams = t.sports[0].leagues[0].teams.map(x => x.team);
  console.log('season', season, 'teams', teams.length, teams.slice(0, 3).map(x => x.id + ':' + x.displayName).join(', '));
  const id = teams[0].id;
  for (const u of [`${CORE}/seasons/${season}/types/1/teams/${id}/statistics`, `${CORE}/seasons/${season}/types/1/teams/${id}/statistics/0`]) {
    try {
      const j = await get(u);
      const cats = ((j.splits || {}).categories) || [];
      console.log('TEAM STATS OK', u);
      for (const c of cats) console.log(' ', c.name, ':', (c.stats || []).map(s => s.name + '=' + s.value).join(' '));
      break;
    } catch (e) { console.log('team stats fail', String(e.message)); }
  }
  try {
    const j = await get(`${CORE}/seasons/${season}/types/1/leaders`);
    console.log('LEADERS', (j.categories || []).map(c => c.name + '(' + (c.leaders || []).length + ')').join(' '));
  } catch (e) { console.log('leaders fail', String(e.message)); }
  try {
    const j = await get(`https://site.api.espn.com/apis/v2/sports/soccer/eng.1/standings`);
    const e = (((j.children || [])[0] || {}).standings || {}).entries || [];
    console.log('STANDINGS', e.length, e[0] && e[0].stats.map(s => s.name).join(' '));
  } catch (e) { console.log('standings fail', String(e.message)); }
})();
