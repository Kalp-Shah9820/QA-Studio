import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, FileSpreadsheet, FileText, UploadCloud } from 'lucide-react';
import { api, useAction, useStudio } from './api';
import { link } from './data';
import type { Detail } from './data';
import { Button, Heading, Problem } from './ui';

const samples = import.meta.glob<string>('../../../samples/*.{docx,xlsx}',{query:'?url',import:'default',eager:true});
const names = Object.keys(samples).filter(n=>n.endsWith('.docx')).map(n=>n.split('/').at(-1)!.split('.')[0]!);
export function Upload() {
  const [brd,setBrd] = useState<File>();
  const [sheet,setSheet] = useState<File>();
  const [id,setId] = useState('');
  const [error,setError] = useState('');
  const [hover,setHover] = useState(false);
  const {prefs} = useStudio();
  const navigate = useNavigate();
  const action = useAction();
  function add(files: File[]) {
    setError('');
    for (const f of files) {
      if (/\.docx$/i.test(f.name)) setBrd(f);
      else if (/\.xlsx$/i.test(f.name)) setSheet(f);
      else setError('Use .docx and .xlsx documents.');
    }
  }
  function sample(name:string) {
    if (!name) return;
    action.mutate(async ()=>{
      const files = await Promise.all(['.brd.docx','.testcases.xlsx'].map(async ext=>{
        const res = await fetch(samples['../../../samples/'+name+ext]!);
        if (!res.ok) throw new Error('Sample could not be loaded.');
        return new File([await res.blob()],name+ext);
      }));
      add(files);
      setId(name);
    });
  }
  return <div className="stack max-w-3xl mx-auto">
    <Heading title="New item" note="Pair a business requirements document with its test cases."/>
    <form className="panel stack roomy" onSubmit={e=>{
      e.preventDefault();
      if (!brd || !sheet) return;
      action.mutate(async ()=>{
        const data = new FormData();
        data.set('brd',brd); data.set('sheet',sheet);
        if (id.trim()) data.set('id',id.trim());
        const result = await api<Detail>('/items',data);
        navigate(link(result.item.id,prefs.theme));
      });
    }}>
      <div className="between"><h2>Input documents</h2>
        <select aria-label="Load sample" disabled={action.isPending} value="" onChange={e=>sample(e.target.value)}>
          <option value="">Load a sample…</option>{names.map(n=><option key={n}>{n}</option>)}
        </select>
      </div>
      <label className={'drop '+(hover?'over':'')} onDragOver={e=>{e.preventDefault();setHover(true);}}
        onDragLeave={()=>setHover(false)} onDrop={e=>{e.preventDefault();setHover(false);add([...e.dataTransfer.files]);}}>
        <input className="sr-only" type="file" multiple accept=".xlsx,.docx" aria-label="Select documents"
          onChange={e=>{add([...(e.target.files??[])]);e.target.value='';}}/>
        <UploadCloud size={34}/><b>Drop both files here or browse</b><small>One .docx and one .xlsx · 16 MB total</small>
      </label>
      <div>{[brd,sheet].map((f,i)=><div className="line between" key={i}><span className="row">{i ? <FileSpreadsheet/>:<FileText/>}{f?.name || (i?'Waiting for test sheet':'Waiting for BRD')}</span>
        {f && <Button type="button" variant="ghost" onClick={()=>i?setSheet(undefined):setBrd(undefined)}>Remove</Button>}</div>)}</div>
      <label className="field">Item ID<input value={id} placeholder="Defaults to the BRD file name" onChange={e=>setId(e.target.value)} maxLength={100} pattern="[A-Za-z0-9][A-Za-z0-9_\-]*"/>
        <small>Use letters, numbers, hyphens and underscores. Choose a new ID to keep a separate copy.</small></label>
      <Problem error={error || action.error}/>
      <Button className="self-end" disabled={action.isPending || !brd || !sheet || !!error}>Ingest documents <ArrowRight/></Button>
    </form>
  </div>;
}
