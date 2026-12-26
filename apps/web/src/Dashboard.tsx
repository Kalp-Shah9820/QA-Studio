import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, CalendarDays, FileCheck2, GalleryHorizontalEnd, Mail, PanelsTopLeft, Plus, Video, Wrench } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useGet, useStudio } from './api';
import { active, date, link, rate, runName, stages, title } from './data';
import type { Item, Run } from './data';
import { Badge, Busy, Button, Empty, Heading, Problem, SearchBox, ThemeSelect } from './ui';

export function Trend({values}: {values:{time:string; value:number}[]}) {
  if (!values.length) return <Empty>Completed runs will appear here.</Empty>;
  return <div className="chart" aria-label="Pass rate over time">
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={values} margin={{left:-12,right:16,top:10,bottom:0}}>
        <defs><linearGradient id="fillRate" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor="#6959f2" stopOpacity={0.24}/><stop offset="100%" stopColor="#6959f2" stopOpacity={0.01}/>
        </linearGradient></defs>
        <CartesianGrid vertical={false} strokeDasharray="3 4" stroke="#e3e6f0"/>
        <XAxis dataKey="time" tickFormatter={time=>String(time).slice(-8,-3)} tickLine={false} axisLine={false} tickMargin={9} minTickGap={22}/>
        <YAxis domain={[0,100]} tickFormatter={n=>n+'%'} tickLine={false} axisLine={false} ticks={[0,25,50,75,100]}/>
        <Tooltip formatter={n=>[n+'%', 'Pass rate']} contentStyle={{borderRadius:10}}/>
        <Area dataKey="value" type="linear" strokeWidth={2.5} stroke="#6251e7" fill="url(#fillRate)" dot={{r:3,fill:'#fff',strokeWidth:2}} isAnimationActive={false}/>
      </AreaChart>
    </ResponsiveContainer>
  </div>;
}

function Activity({runs}: {runs:Run[]}) {
  const complete = runs.filter(r=>r.summary?.totals.tests);
  const last = complete[0];
  if (!last?.summary) return null;
  const t = last.summary.totals;
  const pct = rate(t);
  const values = complete.slice(0,10).reverse().map(r=>({time:date(r.createdAt),value:rate(r.summary!.totals)!}));
  return <div className="split summary">
    <section className="panel">
      <div className="between"><h2>Test pass rate</h2><small>Last {values.length} {values.length===1?'run':'runs'}</small></div>
      <Trend values={values}/>
    </section>
    <section className="panel">
      <div className="between"><h2>Latest run</h2><Button asChild variant="ghost"><Link to={'/reports/'+last.id}>View report <ArrowUpRight/></Link></Button></div>
      <div className="donut-block">
        <div className="donut" style={{background:`conic-gradient(#17a588 ${pct}%, #e45765 ${pct}% ${100*(t.failed+t.passed)/t.tests}%, #e4e7ef 0)`}}><div><b>{pct}%</b><small>Passed</small></div></div>
        <div className="legend">{[['Passed',t.passed],['Failed',t.failed],['Skipped',t.skipped]].map(([k,n])=>
          <div key={k} className="between"><span><i/>{k}</span><b>{n}</b></div>)}</div>
      </div>
      <div className="between border-t border-slate-100 pt-3"><span className="muted truncate">{runName(last)} · {last.theme.replace(',', ' + ')}</span><small>{date(last.createdAt)}</small></div>
    </section>
  </div>;
}

const icons = [Mail,Wrench,CalendarDays,GalleryHorizontalEnd,Video];
export function Dashboard({itemsOnly=false}: {itemsOnly?:boolean}) {
  const {prefs} = useStudio();
  const items = useGet<Item[]>('/items',true,12000);
  const history = useGet<Run[]>('/runs',true,5000);
  const sessions = useGet<import('./data').Session[]>('/agent-sessions',true,5000);
  const runs = history.data ?? [];
  const [theme,setTheme] = useState(prefs.theme);
  const [search,setSearch] = useState('');
  const shown = items.data?.filter(i=>(i.id+' '+i.title+' '+i.kind).toLowerCase().includes(search.toLowerCase().trim()));
  return <div className="stack roomy">
    <Heading title={itemsOnly?'Test items':'Dashboard'} note={itemsOnly?'Open an item to review its documents and pipeline.':'Track your test items and browser runs.'}>
      <Button asChild><Link to="/new"><Plus/> New item</Link></Button>
    </Heading>
    <Problem error={items.error || history.error || sessions.error}/>
    {runs.filter(r=>active(r.status)).map(r=><Link key={r.id} to={'/runs/'+r.id} className="notice violet between">{runName(r)} · {r.status} <span>Run console →</span></Link>)}
    {sessions.data?.filter(s=>active(s.status)).map(s=><Link key={s.id} to={link(s.itemId,s.theme,'discover')+'?session='+s.id} className="notice violet between">{s.itemId} · {s.status} <span>Watch discovery →</span></Link>)}
    {!itemsOnly && <Activity runs={runs}/>}
    {items.isPending && <Busy/>}
    {items.data && !items.data.length && <div className="panel welcome"><div className="tile"><FileCheck2/></div>
      <h2>Start your first test item</h2><p>Upload a BRD and a test sheet, or choose a Nimbus sample to explore the workflow.</p>
      <Button asChild><Link to="/new">Choose documents <ArrowRight/></Link></Button></div>}
    {!!items.data?.length && <div className="stack">
      <div className="between"><h2 className="row">Test items <span className="counter">{shown?.length}</span></h2>
        <div className="row"><SearchBox value={search} onChange={setSearch} placeholder="Search items"/><ThemeSelect value={theme} onChange={setTheme}/></div>
      </div>
      {!shown?.length && <Empty>No matching items.</Empty>}
      <div className="cards">{shown?.map(i=>{
        const stage = stages(i,theme);
        const last = runs.find(r=>r.itemIds.includes(i.id) && r.theme.split(',').includes(theme));
        const idx = Number(/^NHS-00([1-5])/.exec(i.id)?.[1] ?? 0)-1;
        const Icon = icons[idx] ?? (i.kind==='form'?FileCheck2:PanelsTopLeft);
        const next = !stage.discovered?'discover':!stage.approved?'contract':!stage.generated?'code':'run';
        return <article key={i.id} className="panel project">
          <div className="between"><div className={'tile t'+idx}><Icon/></div><span className="tag">{i.kind}</span></div>
          <div><small className="mono" title={i.id}>{i.id}</small>
          <h3><Link to={link(i.id,theme)}>{title(i)}</Link></h3></div>
          <div className="stages">{[true,stage.discovered,stage.approved,stage.generated].map((yes,n)=>
            <div className={yes?'complete':''} key={n}>{['Ingested','Discovered','Approved','Generated'][n]}</div>)}</div>
          <div className="between border-t border-slate-100 pt-3">
            {last ? <Link title={date(last.createdAt)+' · '+runName(last)} className="row" to={(active(last.status)?'/runs/':'/reports/')+last.id}><small>Last run</small><Badge value={last.status}/></Link> : <small>No runs yet</small>}
            <Button asChild variant="ghost"><Link to={link(i.id,theme,next)}>{next==='code'?'Generate':next==='contract'?'Review':next==='run'?'Run':'Discover'} <ArrowRight/></Link></Button>
          </div>
        </article>;
      })}</div>
    </div>}
  </div>;
}
