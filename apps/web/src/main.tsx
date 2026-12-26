import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HashRouter, Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Check, ChevronRight, Clock3, FileStack, LayoutDashboard, Menu, Settings2, Workflow, X } from 'lucide-react';
import '@fontsource-variable/inter/index.css';
import './style.css';
import { Studio, useGet, useStudio } from './api';
import { link, stages, title } from './data';
import type { Detail, Server, StepProps } from './data';
import { Busy, Button, Heading, Problem, Tabs, ThemeSelect } from './ui';
import { Discover } from './Discover';
import { Dashboard } from './Dashboard';
import { Upload } from './Upload';
import { Review, Code } from './Review';
import { Configure, Console } from './Run';
import { Settings } from './Settings';
import { History, ReportPage } from './Reports';

function Ingest({ingest,theme,item}: StepProps) {
  const [tab,setTab] = useState('Requirements');
  const brd = ingest.brd;
  return <section className="panel stack">
    <div className="between"><div><h2>Parsed documents</h2>
      <p>{ingest.source.brd.file} · {ingest.source.sheet.file}</p></div>
      <Button asChild><Link to={link(item.id,theme,'discover')}>Discover <ArrowRight/></Link></Button>
    </div>
    <div className="row">{Object.entries(ingest.stats).slice(0,4).map(([key,value])=><span className="tag" key={key}>{value} {key.replace(/[A-Z]/g,x=>' '+x.toLowerCase())}</span>)}</div>
    {ingest.warnings.length>0 && <details className="notice amber"><summary>{ingest.warnings.length} import warnings</summary>
      {ingest.warnings.map((w,i)=><p key={i}>{w}</p>)}</details>}
    <Tabs value={tab} onChange={setTab} options={['Requirements','Acceptance criteria','Test cases','Ingest JSON']}/>
    {tab==='Ingest JSON' ? <pre>{JSON.stringify(ingest,null,2)}</pre> : tab==='Test cases' ?
      ingest.testCases.map(tc=><details key={tc.id} className="line"><summary><code>{tc.id}</code> {tc.scenario ?? tc.description}</summary>
        <p>{tc.refs.join(', ')}</p><ol className="list-decimal pl-6">{tc.steps.map((s,i)=><li key={i}>{s}</li>)}</ol><b>Expected</b><p>{tc.expected}</p></details>) :
      (tab==='Requirements' ? [...brd.requirements,...brd.nonFunctional] : brd.acceptanceCriteria).map(r=><div key={r.id} className="line"><code>{r.id}</code> {r.text}</div>)}
  </section>;
}

const steps = ['ingest','discover','contract','code','run'];
function ItemPage() {
  const {id='',step='',theme} = useParams();
  const {server} = useStudio();
  const navigate = useNavigate();
  const {data,error} = useGet<Detail>('/items/'+id);
  if (!steps.includes(step) || (theme!=='classic' && theme!=='modern')) return <Navigate to="/items"/>;
  if (!data) return error ? <Problem error={error}/> : <Busy/>;
  const {item,ingest} = data;
  const ready = stages(item,theme);
  const complete = [true,ready.discovered,ready.approved,ready.generated,false];
  const props: StepProps = {item,ingest,theme};
  return <div className="stack roomy">
    <Heading title={title(item)} note={<>{id} · <a href={server.site+ingest.page.path+'?theme='+theme} target="_blank" rel="noreferrer">{ingest.page.path} ↗</a></>}>
      <ThemeSelect value={theme} onChange={t=>navigate(link(id,t,step))}/>
    </Heading>
    <nav className="steps" aria-label="Item pipeline">{steps.map((name,i)=><NavLink key={name} to={link(id,theme,name)}>
      <span className={complete[i]?'green':''}>{complete[i]?<Check/>:i+1}</span>{name}</NavLink>)}</nav>
    <div key={id+theme+step}>
      {step==='ingest' && <Ingest {...props}/>}
      {step==='discover' && <Discover {...props}/>}
      {step==='contract' && <Review {...props}/>}
      {step==='code' && <Code {...props}/>}
      {step==='run' && <Configure {...props}/>}
    </div>
  </div>;
}
const navigation = [
  {label:'Dashboard', path:'/', Icon:LayoutDashboard},
  {label:'Test items', path:'/items', Icon:FileStack},
  {label:'Run history', path:'/history', Icon:Clock3},
  {label:'Settings', path:'/settings', Icon:Settings2},
];
function Shell() {
  const {server} = useStudio();
  const [open,setOpen] = useState(false);
  const {pathname} = useLocation();
  const page = navigation.find(n=>n.path==='/'+pathname.split('/')[1])?.label ??
    (pathname==='/new' ? 'New item':pathname.startsWith('/runs/')?'Run console':'Report');
  useEffect(()=>{setOpen(false);window.scrollTo(0,0);document.title=page+' · QA Studio';},[pathname,page]);
  const health = useGet<{ok:boolean;jobs:number}>('/health',true,10000);
  return <>
    {open && <button className="scrim" aria-label="Dismiss navigation" onClick={()=>setOpen(false)}/>}
    <aside className={open?'open':''}>
      <Link className="brand" to="/"><img src="/mark.svg" alt=""/>QA Studio</Link>
      <button className="menu close" onClick={()=>setOpen(false)} aria-label="Close navigation"><X/></button>
      <div className="navlabel">Workspace</div>
      <nav>{navigation.map(({label,path,Icon})=>
        <NavLink key={path} to={path} end={path==='/'} onClick={()=>setOpen(false)}><Icon/>{label}</NavLink>)}</nav>
      <div className="connection"><div className="row"><i className={health.data?.ok && !health.error?'dot':'dot down'}/> {health.error?'API unavailable':'Local API'}</div>
        <small>{health.error?'Check your server':health.data?.jobs ? health.data.jobs+' active jobs' : 'Connected'}</small>
      </div>
    </aside>
    <div className="workspace">
      <header className="between"><div className="row"><button className="menu" onClick={()=>setOpen(true)} aria-label="Open navigation"><Menu/></button>
        <Workflow className="crumb"/> <span className="crumb">Workspace</span><ChevronRight className="crumb"/><b>{page}</b></div>
        <a href={server.site} className="row" target="_blank" rel="noreferrer">Nimbus demo <ArrowUpRight/></a></header>
      <main><Routes>
        <Route path="/" element={<Dashboard/>}/>
        <Route path="/items" element={<Dashboard itemsOnly/>}/>
        <Route path="/new" element={<Upload/>}/>
        <Route path="/settings" element={<Settings/>}/>
        <Route path="/history" element={<History/>}/>
        <Route path="/reports/:id" element={<ReportPage/>}/>
        <Route path="/runs/:id" element={<Console/>}/>
        <Route path="/items/:id/:theme/:step" element={<ItemPage/>}/>
        <Route path="*" element={<Navigate to="/" replace/>}/>
      </Routes></main>
    </div>
  </>;
}
function App() {
  const server = useGet<Server>('/settings',true);
  useEffect(()=>{
    if (server.data || !server.error) return;
    const timer = setTimeout(()=>void server.refetch(),2500);
    return ()=>clearTimeout(timer);
  },[server.data,server.error,server.errorUpdatedAt]);
  if (!server.data) return <main><Busy text="Connecting to QA Studio…"/><Problem error={server.error}/></main>;
  return <Studio server={server.data}><Shell/></Studio>;
}
const client = new QueryClient({defaultOptions:{queries:{refetchOnWindowFocus:false,staleTime:1000}}});
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><HashRouter><App/></HashRouter></QueryClientProvider>);
