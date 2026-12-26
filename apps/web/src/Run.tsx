import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { ArrowRight, Play } from 'lucide-react';
import { api, useAction, useGet, useStream, useStudio } from './api';
import { active, date, elapsed, link, runName, stages, title } from './data';
import type { Coverage, Item, Run, StepProps } from './data';
import { Badge, BrowserList, Button, Empty, Heading, Problem, Progress, Toggle } from './ui';
import { Gate } from './Review';

export function Configure({item,theme}: StepProps) {
  const {server,prefs} = useStudio();
  const navigate = useNavigate();
  const [itemIds,choose] = useState([item.id]);
  const [env,setEnv] = useState(prefs.site);
  const [browsers,setBrowsers] = useState(prefs.browsers);
  const [headed,show] = useState(prefs.headed);
  const action = useAction();
  const items = useGet<Item[]>('/items');
  const runs = useGet<Run[]>('/runs?itemId='+item.id);
  const available = stages(item,theme).generated;
  const gates = useQueries({queries:itemIds.map(id=>{
    const path = '/items/'+id+'/coverage?theme='+theme;
    return {queryKey:[path],queryFn:()=>api<Coverage>(path),enabled:available,retry:false};
  })});
  const ready = available && browsers.length>0 && gates.every(g=>g.data?.ok && !g.error && !g.isFetching);
  if (!available) return <Empty><Link to={link(item.id,theme,'code')}>Generate the approved tests to unlock Run →</Link></Empty>;
  return <div className="split">
    <div className="stack">
      <section className="panel stack roomy">
        <h2>Configure run</h2>
        <label className="field">Environment<select value={env} onChange={e=>setEnv(e.target.value)}>{server.sites.map(s=><option key={s}>{s}</option>)}</select></label>
        <div><h3 className="mb-3">Test items · {theme}</h3>
          <b>{title(item)}</b><p>{item.id}</p>
          {items.data?.filter(x=>x.id!==item.id && stages(x,theme).generated).map(x=><div key={x.id} className="line">
            <Toggle label={title(x)+' · '+x.id} checked={itemIds.includes(x.id)}
              onChange={v=>choose(v ? [...itemIds,x.id] : itemIds.filter(i=>i!==x.id))}/></div>)}
        </div>
        <div><h3 className="mb-3">Browsers</h3><BrowserList value={browsers} onChange={setBrowsers}/></div>
        <Toggle label="Show browser during execution" checked={headed} onChange={show}/>
        <Problem error={action.error || items.error}/>
        <Button disabled={!ready || action.isPending} onClick={()=>action.mutate(async()=>{
          const r = await api<{runId:string}>('/runs',{itemIds,theme,env,browsers,headed});
          navigate('/runs/'+r.runId);
        })}><Play/> Start run</Button>
      </section>
      <section className="panel"><h2>Recent runs</h2>
        {runs.data?.filter(r=>r.theme.split(',').includes(theme)).slice(0,5).map(r=>
          <Link key={r.id} className="line between" to={(active(r.status)?'/runs/':'/reports/')+r.id}>{date(r.createdAt)}<Badge value={r.status}/></Link>)}
        <Problem error={runs.error}/>
      </section>
    </div>
    <div className="stack">{gates.map((g,i)=><div key={itemIds[i]} className="stack">
      {itemIds.length>1 && <b>{itemIds[i]}</b>}<Gate data={g.data} error={g.error}/></div>)}</div>
  </div>;
}

export function Console() {
  const {id} = useParams();
  const path = '/runs/'+id;
  const run = useGet<Run>(path);
  const {events,done,offline} = useStream(run.data ? path : '');
  const output = useRef<HTMLPreElement>(null);
  const [follow,setFollow] = useState(true);
  useEffect(()=>{
    if (follow && output.current) output.current.scrollTop = output.current.scrollHeight;
  },[events,follow]);
  const total = events.find(e=>e.type==='begin')?.total ?? 0;
  const tests = events.filter(e=>e.type==='test-end');
  const status = done?.status ?? events.findLast(e=>e.type==='status')?.status ?? run.data?.status;
  const logs = events.filter(e=>e.type==='log' || e.type==='error').map(e=>e.line || e.message);
  return <div className="stack">
    <Heading title="Run console" note={run.data && runName(run.data)+' · '+run.data.theme+' · '+run.data.browsers.join(', ')}>
      {status && <Badge value={status}/>}
      {done && <Button asChild><Link to={'/reports/'+id}>View report <ArrowRight/></Link></Button>}
    </Heading>
    <Problem error={run.error || done?.error || (offline && 'Connection interrupted. Reconnecting…')}/>
    <section className="panel stack">
      <div className="between"><b>{tests.length} / {total} tests</b><Toggle label="Follow log" checked={follow} onChange={setFollow}/></div>
      <Progress done={tests.length} total={total}/>
      <pre ref={output} className="console">{logs.join('\n') || (done?'No console output saved.':'Waiting for Playwright…')}</pre>
    </section>
    <section className="panel"><h2>Test results</h2>
      {tests.reverse().map((e,i)=><div className="line between" key={i}>
        <div>{e.title}<p>{e.itemId} · {e.browser} · {elapsed(e.durationMs??0)}</p></div><Badge value={e.status!}/></div>)}
    </section>
  </div>;
}
