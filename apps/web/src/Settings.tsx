import { useState } from 'react';
import type { LlmHealth } from '@qa-studio/engine';
import { useGet, useStudio } from './api';
import { defaults } from './data';
import type { Preferences } from './data';
import { BrowserList, Button, Heading, Problem, ThemeSelect, Toggle } from './ui';

export function Settings() {
  const {prefs,server,save} = useStudio();
  const [draft,setDraft] = useState(prefs);
  const [saved,setSaved] = useState(false);
  const health = useGet<LlmHealth>('/llm/health',false);
  const update = (p: Partial<Preferences>)=>{setDraft({...draft,...p});setSaved(false);};
  const models = [...new Set([server.model,draft.model,...(health.data?.models ?? [])])].filter(m=>!m.toLowerCase().includes('embed'));
  return <form className="stack roomy" onSubmit={e=>{e.preventDefault();save(draft);setSaved(true);}}>
    <Heading title="Settings" note="Defaults are saved in this browser.">
      {saved && <span role="status" className="notice green">Settings saved</span>}
      <Button type="button" variant="outline" onClick={()=>update(defaults(server))}>Reset defaults</Button>
      <Button disabled={!draft.browsers.length || !draft.reviewer.trim()}>Save settings</Button>
    </Heading>
    <div className="split settings">
      <section className="panel stack roomy">
        <h2>Workspace</h2>
        <label className="field">Nimbus environment<select value={draft.site} onChange={e=>update({site:e.target.value})}>{server.sites.map(s=><option key={s}>{s}</option>)}</select>
          <small>Configure additional local demo ports in the root .env file.</small></label>
        <label className="field">Default theme<ThemeSelect value={draft.theme} onChange={theme=>update({theme})}/></label>
        <label className="field">Reviewer name<input value={draft.reviewer} maxLength={100} onChange={e=>update({reviewer:e.target.value})}/></label>
        <Toggle label="Show browser during MCP discovery" checked={draft.showDiscovery} onChange={showDiscovery=>update({showDiscovery})}/>
        <Toggle label="Show browser during test runs" checked={draft.headed} onChange={headed=>update({headed})}/>
        <b>Default browsers</b><BrowserList value={draft.browsers} onChange={browsers=>update({browsers})}/>
        <small>Choose at least one installed browser.</small>
      </section>
      <section className="panel stack roomy">
        <div><h2>LM Studio</h2><p>{server.baseUrl}</p></div>
        <Toggle label="Use local AI when available" checked={draft.useLlm} onChange={useLlm=>update({useLlm})}/>
        <Button type="button" variant="outline" disabled={health.isFetching} onClick={()=>void health.refetch()}>{health.isFetching?'Connecting…':'Test connection'}</Button>
        <Problem error={health.error}/>
        {health.data && <div role="status" className={'notice '+(health.data.modelAvailable?'green':'amber')}>{health.data.modelAvailable ?
          'Connected · '+health.data.models.length+' model(s) · '+health.data.ms+' ms' :
          'No chat model available. '+health.data.error+' Discovery will use rules only.'}</div>}
        <label className="field">Model<select value={draft.model} onChange={e=>update({model:e.target.value})}>
          {models.map(m=><option key={m}>{m}</option>)}</select><small>Test the connection to refresh the model list.</small></label>
        <label className="field">Temperature · {draft.temperature}<input type="range" min="0" max="2" step="0.1" value={draft.temperature} onChange={e=>update({temperature:Number(e.target.value)})}/></label>
      </section>
    </div>
  </form>;
}
