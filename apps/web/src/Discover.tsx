import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, ChevronLeft, ChevronRight, Expand, Monitor, Play, Square, Activity } from 'lucide-react';
import type { Evidence } from '@qa-studio/engine';
import { api, useAction, useGet, useStream, useStudio } from './api';
import type { Entry } from './api';
import { date, elapsed, link, stages } from './data';
import type { Session, StepProps } from './data';
import { Badge, Button, Empty, Problem, Progress, Tabs, Toggle } from './ui';

function Timeline({events}: {events: Entry[]}) {
  const list = useRef<HTMLDivElement>(null);
  const [follow,setFollow] = useState(true);
  useEffect(() => {
    if (follow && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [events,follow]);
  return <>
    <div className="between mb-3"><b className="row"><Activity/> Agent timeline</b>
      <Toggle label="Follow" checked={follow} onChange={setFollow}/></div>
    <div className="timeline" ref={list}>
      {!events.length && <Empty>Start discovery to watch browser actions here.</Empty>}
      {events.map((e,i) => {
        const tool = e.step ?? e.record;
        const text = tool?.tool ?? e.name ?? e.text ?? e.result?.tcId ?? e.title ?? e.label ?? e.message ??
          (e.type === 'mode' ? e.model || 'Deterministic discovery' : e.status);
        const description = e.detail ?? e.reason ?? e.result?.reason ?? e.error;
        return <div key={i} className={'event '+e.type}>
          <div className="between"><strong>{text || e.type}</strong>
            <small>{tool ? elapsed(tool.ms) : e.type === 'llm' ? elapsed(e.ms ?? 0) : e.at && new Date(e.at).toLocaleTimeString('en-GB')}</small></div>
          {description && <p>{description}</p>}
          {e.result && <Badge value={e.result.status}/>}
          {tool && <details><summary>{tool.ok ? 'Arguments and result' : 'Action failed'}</summary>
            <pre>{JSON.stringify(tool.args,null,2)}{'\n'}{e.record?.text ?? e.step?.summary}</pre></details>}
        </div>;
      })}
    </div>
  </>;
}
function Findings({data}: {data:Evidence}) {
  return <div className="panel">
    <div className="between"><h2>Saved evidence</h2><small>{date(data.generatedAt)}</small></div>
    <p>{data.page.title} · {data.page.links.length} links · {data.screenshots.length} captures</p>
    {data.warnings.map((w,i)=><div key={i} className="notice amber">{w}</div>)}
    {data.form ? data.form.fields.map(field=><details className="line" key={field.key}>
      <summary>{field.label || field.key} · {field.kind} {field.required && ' · Required'}</summary>
      <code>{field.best?.playwright}</code>
      <p>{field.messages.required?.text}</p>
      {field.messages.invalid.map((v,i)=><p key={i}>{v.rule} · {v.message?.text || v.outcome}</p>)}
      {field.messages.server.map((v,i)=><p key={i}>{v.text}</p>)}
    </details>) : data.components.map((c,i)=><div key={i} className="line"><b>{c.name || c.kind}</b>
      <p>{c.controls.map(x=>x.name).join(' · ')}</p></div>)}
    {data.form?.otp && <details className="line"><summary>OTP probes</summary><pre>{JSON.stringify(data.form.otp.probes,null,2)}</pre></details>}
  </div>;
}

export function Discover(props: StepProps) {
  const {item,theme} = props;
  const [params,setParams] = useSearchParams();
  const sessions = useGet<Session[]>('/agent-sessions?itemId='+item.id, true, 5000);
  const choices = sessions.data?.filter(s=>s.theme===theme) ?? [];
  const selected = params.get('session') ?? choices[0]?.id ?? '';
  return <Live key={selected} {...props} selected={selected} choices={choices}
    select={id=>setParams({session:id})}/>;
}

function Live({item,ingest,theme,selected,choices,select}: StepProps & {selected:string;choices:Session[];select:(id:string)=>void}) {
  const {server,prefs} = useStudio();
  const [headed,setHeaded] = useState(prefs.showDiscovery);
  const [env,setEnv] = useState(prefs.site);
  const [useLlm,setAI] = useState(prefs.useLlm);
  const [tcId,setTc] = useState('');
  const [tab,setTab] = useState('Timeline');
  const [index,setIndex] = useState<number|null>(null);
  const action = useAction();
  const base = '/items/'+item.id;
  const {discovered,contract} = stages(item,theme);
  const evidence = useGet<Evidence>(base+'/artifacts/evidence?theme='+theme,discovered);
  const session = selected ? '/agent-sessions/'+selected : '';
  const { events, done, offline } = useStream(session);
  const running = !!session && !done;
  const mode = events.find(e=>e.type==='mode');
  const shots = selected ? events.filter(e=>e.type==='screenshot') :
    evidence.data?.screenshots.map(s=>({url:'/api'+base+'/'+s.file,label:s.label})) ?? [];
  const n = index ?? shots.length-1;
  const shot = shots[n];
  const jobs = new Map(events.flatMap(e=>e.result ? [[e.result.tcId,e.result] as const] : []));
  const usage = events.filter(e=>e.type==='llm');
  const tokens = usage.reduce((t,e)=>t+(e.promptTokens??0)+(e.completionTokens??0),0);
  const phase = events.findLast(e=>e.type==='phase');
  const status = done?.status ?? events.findLast(e=>e.type==='status')?.status ?? (running ? 'connecting' : 'ready');
  function start() {
    if (!tcId && contract && !window.confirm('Rediscovery archives this theme’s contract and code. You will need to review and approve a new contract. Continue?')) return;
    action.mutate(async ()=>{
      const next = await api<{id:string}>(base+'/discover',{
        theme, env, headed, useLlm, model:prefs.model, temperature:prefs.temperature, ...(tcId ? {tcId} : {}),
      });
      select(next.id);
    });
  }
  return <div className="stack">
    <div className="between">
      <div className="row">
        <select aria-label="Discovery scope" disabled={running} value={tcId} onChange={e=>setTc(e.target.value)}>
          <option value="">Full discovery</option>
          {ingest.testCases.map(t=><option key={t.id} value={t.id}>Try {t.id} live</option>)}
        </select>
        <select aria-label="Environment" value={env} disabled={running} onChange={e=>setEnv(e.target.value)}>{server.sites.map(s=><option key={s}>{s}</option>)}</select>
        <Toggle label="Show browser" checked={headed} onChange={setHeaded}/>
        <Toggle label="Use local AI" checked={useLlm} onChange={setAI}/>
      </div>
      <div className="row">
        {running ? <Button variant="danger" disabled={action.isPending} onClick={()=>action.mutate(()=>api(session+'/stop',{}))}><Square/> Stop</Button> :
          <Button disabled={action.isPending || !!tcId && !useLlm} onClick={start}><Play/> {tcId ? 'Try case' : 'Start discovery'}</Button>}
        {discovered && !running && <Button asChild variant="outline"><Link to={link(item.id,theme,'contract')}>Contract <ArrowRight/></Link></Button>}
      </div>
    </div>
    {tcId && <p>A live trial needs a local model. It keeps your saved evidence and approval intact.</p>}
    {choices.length>0 && <label className="row muted">Session
      <select value={selected} onChange={e=>select(e.target.value)}>
        <option value="">Saved evidence</option>
        {choices.map(s=><option key={s.id} value={s.id}>{date(s.createdAt)} · {s.status} · {s.id.slice(0,6)}</option>)}
      </select></label>}
    <Problem error={action.error || evidence.error || done?.error || (offline && 'Stream disconnected. Reconnecting…')}/>
    <div className="discovery split">
      <div className="stack min-w-0">
        <section className="panel capture">
          <div className="between"><div className="row"><Monitor/><b>Browser</b><Badge value={status}/></div>
            {shot && <a href={shot.url} target="_blank" rel="noreferrer" aria-label="Open full screenshot"><Expand/></a>}</div>
          <div className="address">{choices.find(c=>c.id===selected)?.env ?? env}{ingest.page.path}?theme={theme}</div>
          <div className="screen">{shot ? <img src={shot.url} alt={shot.label || 'Browser screenshot'}/> :
            <div className="stack items-center"><Monitor size={38}/><p>{running ? 'Waiting for the first capture…' : 'Screenshots will appear here'}</p></div>}</div>
          <div className="between"><span>{shot?.label ?? phase?.name ?? 'No captures'}</span>
            <div className="row"><button aria-label="Previous capture" disabled={n<=0} onClick={()=>setIndex(n-1)}><ChevronLeft/></button>
              {n+1} / {shots.length}
              <button aria-label="Next capture" disabled={n>=shots.length-1} onClick={()=>setIndex(n+1)}><ChevronRight/></button>
              {index!==null && <button onClick={()=>setIndex(null)}>Latest</button>}</div></div>
        </section>
        <div className="panel between metrics">
          <div><small>Mode</small><b>{mode ? mode.model || 'No LLM' : '—'}</b></div>
          <div><small>Tokens</small><b>{tokens.toLocaleString()}</b></div>
          <div><small>AI latency</small><b>{elapsed(usage.reduce((t,e)=>t+(e.ms??0),0))}</b></div>
          <div><small>Tool calls</small><b>{events.filter(e=>e.record).length || events.filter(e=>e.step).length}</b></div>
        </div>
      </div>
      <section className="panel stack">
        <Tabs options={['Timeline','Test cases']} value={tab} onChange={setTab}/>
        {tab==='Timeline' ? <Timeline events={events}/> : <>
          <b>{jobs.size} of {ingest.testCases.length} cases reported</b>
          <Progress done={jobs.size} total={ingest.testCases.length}/>
          <div className="timeline">{ingest.testCases.map(tc=><details key={tc.id} className="line">
            <summary>{tc.id} <Badge value={jobs.get(tc.id)?.status ?? (events.some(e=>e.type==='job' && e.tcId===tc.id) ? 'started':'not-run')}/></summary>
            <p>{tc.scenario ?? tc.description}</p><p>{jobs.get(tc.id)?.reason}</p></details>)}</div>
        </>}
      </section>
    </div>
    {evidence.data && <Findings data={evidence.data}/>}
  </div>;
}
