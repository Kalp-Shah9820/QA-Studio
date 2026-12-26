import { useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, Download, ExternalLink, Terminal } from 'lucide-react';
import { api, useGet } from './api';
import { active, compare, date, elapsed, rate, runName, title } from './data';
import type { Item, Report, Run, Test } from './data';
import { Trend } from './Dashboard';
import { Badge, Busy, Button, Empty, Heading, Problem, SearchBox, Tabs } from './ui';

function attachment(id:string,file:string) {
  return '/api/runs/'+id+'/'+file.replaceAll('\\','/').split('/').map(encodeURIComponent).join('/');
}
function audit(t:Test) {
  // M6 reports predate the kind annotation.
  return t.kind ? t.kind.startsWith('audit-') : /^CHK-\d+ (Accessibility scan|Title and meta|Links answer|Images have alt|No console errors|Performance budget|No horizontal scrolling)/.test(t.title);
}

function Results({run,tab}: {run:Report;tab:string}) {
  const [search,setSearch] = useState('');
  const [status,setStatus] = useState('');
  const rows = tab==='Test cases' ? run.tcs : tab==='Audits' ? run.tests.filter(audit) : run.tests;
  const matching = rows.filter(r=>(!status || status===r.status) && JSON.stringify(r).toLowerCase().includes(search.toLowerCase()));
  return <>
    <div className="between">
      <div className="row"><SearchBox placeholder="Filter results" value={search} onChange={setSearch}/>
        <select aria-label="Result status" value={status} onChange={e=>setStatus(e.target.value)}>
          <option value="">All statuses</option>{Array.from(new Set(rows.map(r=>r.status))).map(s=><option key={s}>{s}</option>)}
        </select></div>
      <small>{matching.length} of {rows.length} results</small>
    </div>
    <div className="table-wrap"><table>
      <thead><tr><th>Item / browser</th><th>{tab==='Test cases'?'Test case':'Check'}</th><th>Status</th><th>{tab==='Test cases'?'Reason / checks':'Time / evidence'}</th></tr></thead>
      <tbody>{matching.map((r,i)=><tr key={i}>
        <td><b>{r.itemId}</b><p>{r.theme} · {r.browser}</p></td>
        <td>{'tcId' in r && <div><code>{r.tcId}</code></div>}{r.title}</td>
        <td><Badge value={r.status}/></td>
        <td>{'tcId' in r ? r.reason || r.checks.join(', ') : <>
          {elapsed(r.durationMs)}
          {!!r.error && <details><summary>Failure details</summary><pre>{r.error}</pre></details>}
          {r.attachments.filter(a=>/\.(zip|png)$/i.test(a.path)).map((a,k)=>
            <a className="block" key={k} href={attachment(run.id,a.path)} target="_blank" rel="noreferrer">{a.name} ↗</a>)}
        </>}</td>
      </tr>)}</tbody>
    </table></div>
    {!matching.length && <Empty>No matching results.</Empty>}
  </>;
}
export function ReportPage() {
  const {id=''} = useParams();
  const path = '/runs/'+id;
  const {data:r,error} = useGet<Report>(path);
  const [tab,setTab] = useState('Test cases');
  if (!r) return error?<Problem error={error}/>:<Busy/>;
  const summary = r.summary;
  const images = r.tests.flatMap(t=>t.attachments.filter(a=>a.path.endsWith('.png')).map(a=>({url:attachment(id,a.path),title:t.title,browser:t.browser})));
  return <div className="stack roomy">
    <Heading title="Run report" note={date(r.createdAt)+' · '+r.theme+' · '+r.browsers.join(', ')}>
      <Badge value={r.status}/><Button variant="outline" asChild><Link to={path}><Terminal/> Console</Link></Button>
      {summary && <><Button variant="outline" asChild><a href={'/api'+path+'/export.json'} download>JSON</a></Button>
        <Button asChild><a href={'/api'+path+'/export.csv'} download><Download/> Download QA CSV</a></Button></>}
    </Heading>
    <Problem error={r.error}/>
    {!summary ? <Empty>Results unavailable. <Link to={path}>Check the run console →</Link></Empty> : <>
      <div className="between"><span>{r.itemIds.join(' · ')}</span><small>{r.env} · {elapsed(summary.durationMs)}</small></div>
      {!!summary.bugsOn.length && <div className="notice amber">Defects enabled · {summary.bugsOn.join(', ')}</div>}
      <div className="report-stats">{Object.entries(summary.tcTotals).map(([s,n])=><div key={s} className="panel">
        <Badge value={s}/><h1>{n}</h1><small>Test cases</small></div>)}</div>
      <section className="panel stack">
        <div className="between"><h2>Results</h2><span>{summary.totals.passed} / {summary.totals.tests} Playwright tests passed</span></div>
        <Tabs options={['Test cases','Tests','Audits','Screenshots','Playwright report']} value={tab} onChange={setTab}/>
        {tab==='Playwright report' ? <>
          <a href={'/api'+path+'/report'} target="_blank" rel="noreferrer" className="row">Open report and traces in a new tab <ExternalLink/></a>
          <iframe title="Playwright report" src={'/api'+path+'/report'}/></> :
          tab==='Screenshots' ? <div className="cards">{images.length ? images.map((i,k)=>
            <a key={k} href={i.url} target="_blank" rel="noreferrer"><img src={i.url} alt={i.title}/><p>{i.browser} · {i.title}</p></a>) :
            <Empty>No failure screenshots for this run.</Empty>}</div> :
          <Results key={tab} tab={tab} run={r}/>}
      </section>
    </>}
  </div>;
}

function Diff({a,b,item}: {a:string;b:string;item:string}) {
  const x = useGet<Report>('/runs/'+a);
  const y = useGet<Report>('/runs/'+b);
  if (x.error || y.error) return <Problem error={x.error || y.error}/>;
  if (!x.data || !y.data) return <Busy/>;
  const filter = (t:{itemId:string})=>!item || t.itemId===item;
  const left = x.data.tests.filter(filter), right = y.data.tests.filter(filter);
  const changes = compare(x.data.tcs.filter(filter), y.data.tcs.filter(filter));
  return <div className="stack">
    <b>Passed checks · {left.filter(t=>t.status==='passed').length}/{left.length} → {right.filter(t=>t.status==='passed').length}/{right.length}</b>
    <p>{changes.length} test-case changes. Cases are matched by item, theme, browser and ID.</p>
    {changes.map(c=><div className="between line" key={c.key}>
      <span>{c.row.itemId} · {c.row.theme} · {c.row.browser} · {c.row.tcId}</span>
      <span className="row"><Badge value={c.from ?? 'absent'}/><ArrowRight/><Badge value={c.to ?? 'absent'}/></span></div>)}
  </div>;
}
export function History() {
  const items = useGet<Item[]>('/items');
  const [item,select] = useState('');
  const [a,setA] = useState('');
  const [b,setB] = useState('');
  const runs = useGet<Run[]>('/runs'+(item?'?itemId='+item:''),true,6000);
  const complete = runs.data?.filter(r=>r.summary) ?? [];
  const recent = complete.slice(0,20);
  const details = useQueries({queries:recent.map(r=>({
    queryKey:['/runs/'+r.id], queryFn:()=>api<Report>('/runs/'+r.id), enabled:!!item, staleTime:60000,
  }))});
  const values = recent.flatMap((r,i)=>{
    const tests = details[i]?.data?.tests.filter(t=>t.itemId===item);
    const pct = item ? (tests ? rate({tests:tests.length,passed:tests.filter(t=>t.status==='passed').length}) : null) : rate(r.summary!.totals);
    return pct===null?[]:[{time:date(r.createdAt),value:pct}];
  }).reverse();
  return <div className="stack roomy">
    <Heading title="Run history" note="Review previous executions and compare test outcomes.">
      <select aria-label="Filter by item" value={item} onChange={e=>{select(e.target.value);setA('');setB('');}}>
        <option value="">All items</option>{items.data?.map(i=><option key={i.id} value={i.id}>{title(i)} · {i.id}</option>)}
      </select>
    </Heading>
    <Problem error={items.error || runs.error || (item && details.find(q=>q.error)?.error)}/>
    {runs.isPending && <Busy/>}
    {!runs.isPending && !runs.data?.length && <Empty>No runs yet.</Empty>}
    {!!complete.length && <section className="panel"><h2>Test pass rate · last {recent.length} runs</h2><Trend values={values}/></section>}
    {complete.length>=2 && <section className="panel stack">
      <h2>Compare runs</h2><div className="compare">
        {[a,b].map((val,i)=><select key={i} value={val} aria-label={i?'Comparison run':'Baseline run'} onChange={e=>(i?setB:setA)(e.target.value)}>
          <option value="">{i?'Choose comparison':'Choose baseline'}</option>
          {complete.map(r=><option value={r.id} key={r.id} disabled={r.id===(i?a:b)}>{date(r.createdAt)} · {runName(r)} · {r.theme} · {r.status}</option>)}
        </select>)}</div>
      {a && b && <Diff a={a} b={b} item={item}/>}
    </section>}
    {!!runs.data?.length && <section className="panel table-wrap"><table><thead><tr>
      <th>Started</th><th>Scope</th><th>Browsers</th><th>Passed checks</th><th>Status</th><th>Details</th>
    </tr></thead><tbody>{runs.data.map(r=><tr key={r.id}>
      <td>{date(r.createdAt)}</td><td>{runName(r)}<p>{r.theme}</p></td><td>{r.browsers.join(', ')}</td>
      <td>{r.summary ? r.summary.totals.passed+' / '+r.summary.totals.tests : '—'}</td>
      <td><Badge value={r.status}/></td><td><Link to={(active(r.status)?'/runs/':'/reports/')+r.id}>{active(r.status)?'Console':'Report'} →</Link></td>
    </tr>)}</tbody></table></section>}
  </div>;
}
