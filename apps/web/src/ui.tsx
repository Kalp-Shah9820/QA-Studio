import { Slot } from '@radix-ui/react-slot';
import { cva } from 'class-variance-authority';
import type { ComponentProps, ReactNode } from 'react';
import { AlertCircle, Check, LoaderCircle, Search } from 'lucide-react';
import type { Theme } from '@qa-studio/engine';
import { useStudio } from './api';

const button = cva('button', {
  variants: { variant: {primary:'primary', outline:'outline-button', ghost:'ghost', danger:'danger'} },
  defaultVariants: {variant:'primary'},
});
export function Button({asChild, variant, className, ...props}: ComponentProps<'button'> & {
  asChild?: boolean; variant?: 'primary'|'outline'|'ghost'|'danger';
}) {
  const Comp = asChild ? Slot : 'button';
  return <Comp className={button({variant,className})} {...props}/>;
}
export function Heading({title, note, children}: {title:string; note?:ReactNode; children?:ReactNode}) {
  return <div className="page-title between"><div><h1>{title}</h1>{note && <p>{note}</p>}</div><div className="row">{children}</div></div>;
}
export function Problem({error}: {error: unknown}) {
  if (!error) return null;
  return <div role="alert" className="notice red"><AlertCircle/>{error instanceof Error ? error.message : String(error)}</div>;
}
export function Busy({text = 'Loading…'}: {text?:string}) {
  return <div role="status" className="row muted py-4"><LoaderCircle className="animate-spin"/>{text}</div>;
}
export function Empty({children}: {children:ReactNode}) { return <div className="empty">{children}</div>; }
export function Badge({value}: {value: string}) {
  const good = ['pass','passed','approved','completed','automated','ready'].includes(value);
  const tone = good ? 'green' : ['error','failed','fail','timedOut','timedout'].includes(value) ? 'red' :
    ['unverified','interrupted','draft','queued'].includes(value) ? 'amber' : ['running','manual'].includes(value) ? 'violet' : 'neutral';
  return <span className={'badge '+tone}>{good ? <Check/> : <i/>}{value.replaceAll('-', ' ')}</span>;
}
export function ThemeSelect({value,onChange}: {value:Theme; onChange:(value:Theme)=>void}) {
  return <select aria-label="Theme" value={value} onChange={e=>onChange(e.target.value as Theme)}>
    <option value="classic">Classic</option><option value="modern">Modern</option>
  </select>;
}
export function Toggle({checked,label,onChange}: {checked:boolean;label:string;onChange:(checked:boolean)=>void}) {
  return <label className="row toggle"><input type="checkbox" checked={checked} onChange={e=>onChange(e.target.checked)}/>{label}</label>;
}
export function BrowserList({value,onChange}: {value:string[];onChange:(v:string[])=>void}) {
  const {server} = useStudio();
  return <div className="row">{server.browsers.map(b=><Toggle key={b} label={b === 'msedge' ? 'Edge' : b[0]!.toUpperCase()+b.slice(1)}
    checked={value.includes(b)} onChange={on=>onChange(on ? [...value,b] : value.filter(x=>x!==b))}/>)}</div>;
}
export function SearchBox({value,onChange,placeholder}: {value:string;onChange:(v:string)=>void;placeholder:string}) {
  return <label className="search"><Search/><input aria-label={placeholder} type="search" placeholder={placeholder} value={value} onChange={e=>onChange(e.target.value)}/></label>;
}
export function Tabs({options,value,onChange}: {options:string[];value:string;onChange:(v:string)=>void}) {
  return <div className="tabs">{options.map(o=><button key={o} type="button" aria-pressed={value===o} onClick={()=>onChange(o)}>{o}</button>)}</div>;
}
export function Progress({done,total}: {done:number;total:number}) {
  return <progress max={total || 1} value={Math.min(done,total)} aria-label="Progress"/>;
}
