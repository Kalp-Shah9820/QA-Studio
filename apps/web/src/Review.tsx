import { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, CodeXml, FileCheck, Save, X } from 'lucide-react';
import type { Contract } from '@qa-studio/engine';
import { ApiError, api, useAction, useGet, useStudio } from './api';
import { link, stages } from './data';
import type { Coverage, StepProps } from './data';
import { Badge, Busy, Button, Empty, Problem, Tabs } from './ui';

const Editor = lazy(()=>import('./Editor'));
const pretty = (v:unknown)=>JSON.stringify(v,null,2);
export function Review({item,theme}: StepProps) {
  const {prefs} = useStudio();
  const state = stages(item,theme);
  const path = '/items/'+item.id+'/contract';
  const draft = useGet<Contract>(path+'/'+theme,state.contract);
  const action = useAction();
  const [edited,edit] = useState<string|null>(null);
  const [focus,setFocus] = useState('');
  const [issues,setIssues] = useState<string[]>([]);
  const [reviewer,setReviewer] = useState(prefs.reviewer);
  const [tab,setTab] = useState('Cases');
  const c = draft.data;
  const dirty = edited!==null && edited!==pretty(c);
  useEffect(()=>{
    if (!dirty) return;
    const warn=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  if (!state.discovered) return <Empty>Complete <Link to={link(item.id,theme,'discover')}>discovery</Link> before building a contract.</Empty>;
  const busy = action.isPending;
  function build() {
    if (c && !window.confirm('Rebuild from evidence? This replaces the current contract and any review edits.')) return;
    action.mutate(async ()=>{
      await api(path,{theme,force:!!c,useLlm:prefs.useLlm,model:prefs.model,temperature:prefs.temperature});
      edit(null);setFocus('');
    });
  }
  return <section className="stack">
    <div className="between">
      <div className="row"><h2>Contract review</h2>{c && <Badge value={dirty?'unsaved':c.status}/>}</div>
      <div className="row">
        <Button variant={c?'outline':'primary'} onClick={build} disabled={busy || dirty || draft.isFetching}><FileCheck/>{c?'Rebuild':'Build contract'}</Button>
        {c && <Button variant="outline" disabled={!dirty || busy || !!issues.length} onClick={()=>action.mutate(async()=>{
          await api(path+'/'+theme, JSON.parse(edited!), 'PUT');
          edit(null);
        })}><Save/> Save draft</Button>}
        {dirty && <Button variant="ghost" onClick={()=>{edit(null);action.reset();}}>Discard</Button>}
        {c && c.status==='draft' && <>
          <input aria-label="Reviewer" className="w-40" value={reviewer} maxLength={100} onChange={e=>setReviewer(e.target.value)}/>
          <Button disabled={dirty || busy || !!issues.length || !reviewer.trim()} onClick={()=>action.mutate(async()=>{
            await api(path+'/'+theme+'/approve',{by:reviewer.trim()});
          })}><Check/> Approve</Button>
        </>}
        {c?.status==='approved' && !dirty && <Button asChild><Link to={link(item.id,theme,'code')}>Open code <ArrowRight/></Link></Button>}
      </div>
    </div>
    {busy && <Busy text="Updating contract…"/>}
    <Problem error={action.error || draft.error || issues.join('\n')}/>
    {!c && !busy && <Empty>Build a draft from this theme’s evidence, then check each mapping before approval.</Empty>}
    {c && <>
      <p>{c.summary.automated} automated · {c.summary.manual} manual · {c.summary.unverified} unverified · {c.mapping.mode} mapping
        {c.approval && ' · Approved by '+c.approval.by}. Saving edits requires a new approval.</p>
      <div className="review">
        <div className="panel case-list">
          <Tabs options={['Cases','Review notes']} value={tab} onChange={setTab}/>
          {tab==='Cases' ? c.testCases.map(t=><button key={t.tcId} className="case" aria-pressed={focus===t.tcId} onClick={()=>setFocus(t.tcId)}>
            <span className="between"><code>{t.tcId}</code><Badge value={t.status}/></span>
            {t.title}<small>{t.reason || t.checks.join(' · ')}</small>
          </button>) : c.review.length ? c.review.map((r,i)=><div className="line" key={i}><code>{r.ref}</code><p>{r.text}</p></div>) : <Empty>No review notes.</Empty>}
        </div>
        <div className="panel editor-pane"><div className="between"><b>contract.{theme}.json</b><small>JSON Schema</small></div>
          <Suspense fallback={<Busy text="Loading editor…"/>}>
            <Editor value={edited ?? pretty(c)} change={edit} focus={focus} issues={setIssues}/>
          </Suspense>
        </div>
      </div>
    </>}
  </section>;
}

export function Gate({data,error}: {data?:Coverage;error?:Error|null}) {
  const coverage = error ? (error instanceof ApiError ? error.coverage : undefined) : data;
  if (!coverage) return error ? <Problem error={error}/> : <Busy text="Checking coverage…"/>;
  return <section className="panel">
    <div className="between"><h2>Coverage gate</h2><Badge value={coverage.ok?'passed':'failed'}/></div>
    <p>{coverage.counts.tests} tests · {coverage.counts.testCases} test cases · {coverage.counts.manual} manual · {coverage.counts.unverified} unverified</p>
    {coverage.rules.map(r=><div className="line" key={r.id}>
      <span className="row">{r.ok?<Check className="text-emerald-700"/>:<X className="text-red-700"/>}{r.title}</span>
      {r.details.map((s,i)=><p key={i}>{s}</p>)}
    </div>)}
  </section>;
}

export function Code({item,theme}:StepProps) {
  const [tab,setTab] = useState('Spec');
  const action = useAction();
  const state = stages(item,theme);
  const path = '/items/'+item.id;
  const coverage = useGet<Coverage>(path+'/coverage?theme='+theme,state.generated);
  const source = useGet<unknown>(path+'/artifacts/'+(tab==='Spec'?'spec':'data')+'?theme='+theme,state.generated);
  return <div className="stack">
    <div className="between"><h2>Generated tests</h2><div className="row">
      <Button disabled={!state.approved || action.isPending} onClick={()=>action.mutate(async()=>{await api(path+'/codegen',{theme});})}>
        <CodeXml/> {state.generated?'Regenerate':'Generate code'}</Button>
      {state.generated && coverage.data?.ok && !coverage.error && <Button variant="outline" asChild><Link to={link(item.id,theme,'run')}>Configure run <ArrowRight/></Link></Button>}
    </div></div>
    <Problem error={action.error || source.error}/>
    {!state.generated ? <Empty>{state.approved?'Generate a Playwright spec and test data from the approved contract.':
      <Link to={link(item.id,theme,'contract')}>Review and approve the contract first →</Link>}</Empty> :
      <div className="split">
        <div className="panel editor-pane"><Tabs options={['Spec','Test data']} value={tab} onChange={setTab}/>
          {source.data!==undefined && <Suspense fallback={<Busy/>}><Editor key={tab} language={tab==='Spec'?'typescript':'json'}
            value={tab==='Spec'?String(source.data):pretty(source.data)}/></Suspense>}</div>
        <Gate data={coverage.data} error={coverage.error}/>
      </div>}
  </div>;
}
