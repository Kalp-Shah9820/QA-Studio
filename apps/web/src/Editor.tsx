import { useEffect, useRef } from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController.js';
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding.js';
import 'monaco-editor/esm/vs/editor/contrib/hover/browser/hoverContribution.js';
import 'monaco-editor/esm/vs/editor/contrib/gotoError/browser/gotoError.js';
import 'monaco-editor/esm/vs/editor/contrib/bracketMatching/browser/bracketMatching.js';
import 'monaco-editor/esm/vs/language/json/monaco.contribution.js';
import 'monaco-editor/esm/vs/basic-languages/typescript/typescript.contribution.js';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import schema from '../../../packages/engine/src/contract/contract.schema.json';

self.MonacoEnvironment = {
  getWorker: (_id, label) => label === 'json' ? new JsonWorker() : new EditorWorker(),
};
monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
  validate: true, enableSchemaRequest: false, allowComments: false,
  schemaValidation: 'error', schemas: [{uri: schema.$id, fileMatch:['*contract.json'], schema}],
});
export default function Editor({value,change,focus,language='json',issues}: {
  value:string; change?:(s:string)=>void; focus?:string; language?:'json'|'typescript'; issues?:(a:string[])=>void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor|null>(null);
  const syncing = useRef(false);
  const editable = !!change;
  useEffect(()=>{
    const uri = monaco.Uri.parse('inmemory://studio/'+(editable?'contract.json':'generated.'+(language==='json'?'json':'ts')));
    const model = monaco.editor.createModel(value,language,uri);
    const instance = monaco.editor.create(host.current!,{
      model,readOnly:!editable,automaticLayout:true,theme:'vs',minimap:{enabled:false},scrollBeyondLastLine:false,
      fontSize:13, lineNumbersMinChars:3, wordWrap:'on', tabSize:2, padding:{top:12}, ariaLabel:editable?'Contract JSON':'Generated code',
    });
    editor.current = instance;
    const edits = model.onDidChangeContent(()=>{ if (!syncing.current) change?.(model.getValue()); });
    const markers = monaco.editor.onDidChangeMarkers(()=>{
      issues?.(monaco.editor.getModelMarkers({resource:uri}).slice(0,8).map(m=>'Line '+m.startLineNumber+' · '+m.message));
    });
    return ()=>{edits.dispose();markers.dispose();instance.dispose();model.dispose();editor.current=null;};
  },[editable,language,change,issues]);
  useEffect(()=>{
    if (editor.current && editor.current.getValue()!==value) {
      syncing.current = true;
      try { editor.current.setValue(value); } finally { syncing.current = false; }
    }
  },[value]);
  useEffect(()=>{
    if (!focus) return;
    const instance = editor.current;
    const hit = instance?.getModel()?.findMatches('"tcId": '+JSON.stringify(focus),false,false,true,null,false)[0];
    if (instance && hit) {
      instance.revealRangeInCenter(hit.range);
      instance.setSelection(hit.range);
      instance.focus();
    }
  },[focus]);
  return <div className="editor" ref={host}/>;
}
