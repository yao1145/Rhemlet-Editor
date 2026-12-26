import {useCallback,useEffect,useId,useMemo,useRef,useState,type ButtonHTMLAttributes,type KeyboardEvent as ReactKeyboardEvent} from 'react';
import {completeLocalSource,formatLocalSource,renameLocalBinding,type Diagnostic} from '@rhemlet/engine/authoring';
import type {LocalCompileOptions,LocalDocument,SourceRange} from '@rhemlet/engine';
import type {AuthorAnalysis,AuthorCompletion} from '../contracts/authoring';
import type {EditorSurface} from '../contracts/surface';
import type {EditorEdit} from '../contracts/types';
import {useEditorLocale} from '../localization/locale';
import {AUTHORING_COPY} from '../localization/source-authoring-copy';
import {localQuickFixForDiagnostic,localSignatureAt} from './language-services';
import {quickFixLabel,verifiedQuickFix} from './quick-fixes';
import {SourcePositionIndex} from './source-positions';
import {bindingAtOffset,clamp,isSourceRange,mapOffsetAcrossSources,mapOffsetThroughEdits} from './source-selection';

export type {AuthorAnalysis,AuthorBinding,AuthorCompletion,AuthorToken} from '../contracts/authoring';

const keepEditorFocus=(e:{preventDefault():void})=>e.preventDefault();
const isComposingEvent=(e:{isComposing?:boolean;keyCode?:number})=>e.isComposing===true||e.keyCode===229;
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);
const ActionButton=({className='authoring-button',...props}:ButtonHTMLAttributes<HTMLButtonElement>)=>(
  <button type="button" className={className} onMouseDown={keepEditorFocus} {...props}/>
);

export interface AuthoringPanelProps {
  source:string;
  /** Changes even when an undo or a new host generation restores the same text. */
  completionOwner:object;
  analysis:AuthorAnalysis;
  diagnostics?:readonly Diagnostic[];
  /** Latest successful document, used for binding value types. */
  bindingDocument:LocalDocument|null;
  /** Same compile options as the preview; analysis, completion, rename and format follow them. */
  compileOptions?:LocalCompileOptions;
  editorSurface:EditorSurface;
  /** Bound large binding/reference lists; omitted renders the full list. */
  pageSize?:number;
  onEdit(edit:EditorEdit):void;
  onLocate(range:SourceRange):void;
  /** Read-only and disabled editors block every authoring action. */
  disabled?:boolean;
}

/** Authoring aids layered on the source editor via `EditorSurface` and `EditorEdit`. */
export function AuthoringPanel({
  source,completionOwner,analysis,diagnostics=analysis.diagnostics,bindingDocument,
  compileOptions,editorSurface,pageSize,onEdit,onLocate,disabled=false,
}:AuthoringPanelProps){
  const locale=useEditorLocale(),copy=AUTHORING_COPY[locale];
  const renameInputId=useId(),completionListId=useId();
  const panelRef=useRef<HTMLElement>(null),completionListRef=useRef<HTMLDivElement>(null);
  const [offset,setOffset]=useState(0);
  const [selectedName,setSelectedName]=useState<string|null>(null);
  const [bindingPage,setBindingPage]=useState(0),[locationPage,setLocationPage]=useState(0),[functionPage,setFunctionPage]=useState(0);
  const [selectedFunction,setSelectedFunction]=useState<string>();
  const size=pageSize===undefined?Infinity:Math.max(1,Math.floor(pageSize)||50);
  const [renameValue,setRenameValue]=useState(''),[renameError,setRenameError]=useState<string|null>(null),[status,setStatus]=useState<string|null>(null);
  const [openedFor,setOpenedFor]=useState<object|null>(null);
  const completionOpen=!disabled&&openedFor===completionOwner;
  const [completionItems,setCompletionItems]=useState<AuthorCompletion[]>([]),[completionIndex,setCompletionIndex]=useState(0);

  // Refs keep fast key sequences from seeing stale completion state.
  const completionRef=useRef({open:completionOpen,items:completionItems,index:completionIndex});
  completionRef.current={open:completionOpen,items:completionItems,index:completionIndex};
  const sourcePositions=useMemo(()=>new SourcePositionIndex(source),[source]);

  useEffect(()=>{
    const update=()=>setOffset(editorSurface.read().selection.start);
    update();return editorSurface.subscribe(update);
  },[editorSurface]);
  useEffect(()=>{if(openedFor&&!completionOpen)setOpenedFor(null);},[openedFor,completionOpen]);
  useEffect(()=>{setStatus(null);setRenameError(null);},[locale]);

  const caret=useMemo(()=>bindingAtOffset(analysis.bindings,offset),[analysis.bindings,offset]);
  const signature=useMemo(()=>localSignatureAt(analysis,offset),[analysis,offset]);
  useEffect(()=>{
    if(!signature)return;
    setSelectedFunction(signature.declaration.name);
    setFunctionPage(Math.floor(signature.declaration.calls.indexOf(signature.call)/size));
  },[signature?.call,size]);
  useEffect(()=>{if(caret)setSelectedName(caret.binding.name);},[caret]);

  const activeFunction=analysis.functions?.find(fn=>fn.name===selectedFunction)??analysis.functions?.[0];
  const issues=useMemo(()=>diagnostics.flatMap(diagnostic=>{
    if(!isSourceRange(source,diagnostic.range))return[];
    const fix=localQuickFixForDiagnostic(source,analysis,diagnostic);
    return fix||localSignatureAt(analysis,diagnostic.range.start)?[{diagnostic,fix}]:[];
  }),[analysis,diagnostics,source]);
  const activeBinding=useMemo(()=>(selectedName?analysis.bindings.find(b=>b.name===selectedName):undefined)??analysis.bindings[0]??null,[analysis.bindings,selectedName]);
  useEffect(()=>{setRenameValue('');setRenameError(null);},[activeBinding?.name]);

  const openCompletions=useCallback(()=>{
    if(disabled)return;
    const live=editorSurface.read();if(live.value!==source)return;
    let items:AuthorCompletion[]=[];
    try{items=completeLocalSource(source,clamp(live.selection.start,0,source.length),compileOptions,{includeFunctions:true})??[];}
    catch{items=[];}
    setCompletionItems(items.filter(item=>isSourceRange(source,item.range)));
    setCompletionIndex(0);setOpenedFor(completionOwner);setStatus(null);
  },[compileOptions,completionOwner,disabled,editorSurface,source]);

  const applyCompletion=useCallback((item:AuthorCompletion)=>{
    if(!completionOpen||editorSurface.read().value!==source||!isSourceRange(source,item.range))return;
    const {start,end}=item.range,caretOffset=start+(item.cursorOffset??item.insertText.length);
    setOpenedFor(null);
    onEdit({value:source.slice(0,start)+item.insertText+source.slice(end),selection:{start:caretOffset,end:caretOffset}});
  },[completionOpen,editorSurface,onEdit,source]);

  useEffect(()=>editorSurface.listenKeyDown(event=>{
    if(isComposingEvent(event))return;
    const state=completionRef.current;
    if(disabled){if(state.open)setOpenedFor(null);return;}
    if(!state.open)return;
    const {key}=event;
    if(key!=='ArrowDown'&&key!=='ArrowUp'&&key!=='Enter'&&key!=='Escape')return;
    event.preventDefault();event.stopPropagation();
    if(key==='ArrowDown'||key==='ArrowUp'){
      const len=state.items.length,delta=key==='ArrowDown'?1:-1;
      setCompletionIndex(current=>len===0?0:(current+delta+len)%len);
    }else if(key==='Enter'){
      const item=state.items[state.index];
      if(item)applyCompletion(item);else setOpenedFor(null);
    }else setOpenedFor(null);
  }),[applyCompletion,disabled,editorSurface]);

  useEffect(()=>{
    if(!completionOpen)return;
    const closeOutside=(e:PointerEvent)=>{if(!panelRef.current?.contains(e.target as Node))setOpenedFor(null);};
    const closeOnEscape=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!isComposingEvent(e))setOpenedFor(null);};
    document.addEventListener('pointerdown',closeOutside,true);
    document.addEventListener('keydown',closeOnEscape,true);
    return()=>{document.removeEventListener('pointerdown',closeOutside,true);document.removeEventListener('keydown',closeOnEscape,true);};
  },[completionOpen]);
  useEffect(()=>{
    if(completionOpen)completionListRef.current?.querySelector<HTMLElement>(`[data-completion-index="${completionIndex}"]`)?.scrollIntoView({block:'nearest'});
  },[completionIndex,completionOpen]);

  const editWithSelection=(value:string,map:(at:number)=>number)=>{
    const {start,end}=editorSurface.read().selection;
    onEdit({value,selection:{start:map(start),end:map(end)}});
  };
  const handleFormat=()=>{
    if(disabled)return;
    try{
      const formatted=formatLocalSource(source,compileOptions);
      if(formatted===source)return setStatus(copy.formatUnchanged);
      editWithSelection(formatted,at=>mapOffsetAcrossSources(source,formatted,at));
      setStatus(copy.formatApplied);
    }catch(error){setStatus(copy.formatFailed(errorText(error)));}
  };
  const handleRename=()=>{
    if(disabled||!activeBinding)return;
    const nextName=renameValue.trim();
    if(!nextName)return setRenameError(copy.renameEmpty);
    if(nextName===activeBinding.name)return setRenameError(copy.renameSame);
    try{
      const result=renameLocalBinding(source,activeBinding.name,nextName,compileOptions);
      editWithSelection(result.source,at=>mapOffsetThroughEdits(at,result.edits));
      setSelectedName(nextName);setRenameValue('');setRenameError(null);setStatus(copy.renameDone(activeBinding.name,nextName));
    }catch(error){setRenameError(copy.renameFailed(errorText(error)));}
  };

  const paginate=<T,>(items:readonly T[],page:number,change:(page:number)=>void)=>{
    const pages=Math.max(1,Math.ceil(items.length/size)),current=Math.min(page,pages-1);
    const slice=Number.isFinite(size)?items.slice(current*size,(current+1)*size):items;
    const pager=pages>1?<div className="authoring-pagination">
      <button type="button" disabled={current===0} onClick={()=>change(current-1)} aria-label={locale==='zh'?'上一页':'Previous page'}>←</button>
      <span aria-live="polite">{current+1} / {pages}</span>
      <button type="button" disabled={current+1===pages} onClick={()=>change(current+1)} aria-label={locale==='zh'?'下一页':'Next page'}>→</button>
    </div>:null;
    return {slice,pager};
  };

  const kindLabel=(kind:AuthorCompletion['kind'])=>copy.kinds[kind]??kind;
  const typeOf=(name:string)=>{
    const type=bindingDocument?.bindings[name]?.type??bindingDocument?.computations?.[name]?.type;
    return type?(copy.typeNames[type]??type):copy.unknownType;
  };
  const posLabel=(at:number)=>{const {line,column}=sourcePositions.position(at);return copy.position(line,column);};
  const activeCompletion=completionItems[completionIndex];
  const locations=activeBinding?[
    ...activeBinding.declarations.map((range,index)=>({range,role:'declaration' as const,index})),
    ...activeBinding.references.map((range,index)=>({range,role:'reference' as const,index})),
  ]:[];
  const bindingView=paginate(analysis.bindings,bindingPage,setBindingPage);
  const locationView=paginate(locations,locationPage,setLocationPage);
  const functionView=paginate(activeFunction?.calls??[],functionPage,setFunctionPage);

  return <section className="source-authoring" aria-label={copy.region} ref={panelRef}>
    <div className="authoring-bar">
      <span className="authoring-title">{copy.title}</span>
      <div className="authoring-actions">
        <ActionButton data-authoring-action="format" title={copy.formatTitle} disabled={disabled} onClick={handleFormat}>{copy.format}</ActionButton>
        <ActionButton data-authoring-action="suggest" title={copy.suggestionsTitle} aria-expanded={completionOpen} aria-controls={completionListId} disabled={disabled} onClick={openCompletions}>{copy.suggestions}</ActionButton>
      </div>
    </div>

    {completionOpen?<div className="authoring-completion" aria-label={copy.completionLabel}>
      <div className="authoring-completion-head">
        <span>{copy.completionLabel}</span>
        <span className="authoring-completion-count">{copy.completionCount(completionItems.length)}</span>
      </div>
      <div id={completionListId} className="authoring-completion-list" role="listbox" aria-label={copy.completionLabel} ref={completionListRef}>
        {completionItems.length===0?<p className="authoring-empty">{copy.completionEmpty}</p>:completionItems.map((item,index)=>(
          <ActionButton key={`${item.kind}-${item.range.start}-${item.range.end}-${index}`} role="option" data-completion-index={index}
            aria-selected={index===completionIndex} className={`authoring-completion-item${index===completionIndex?' is-active':''}`}
            onMouseEnter={()=>setCompletionIndex(index)} onClick={()=>applyCompletion(item)}>
            <span className={`authoring-kind is-${item.kind}`}>{kindLabel(item.kind)}</span>
            <span className="authoring-completion-label">{item.label}</span>
            {item.detail?<span className="authoring-completion-detail">{item.detail}</span>:null}
          </ActionButton>
        ))}
      </div>
      <p className="rhemlet-editor-sr-only" aria-live="polite">{activeCompletion?`${kindLabel(activeCompletion.kind)} ${activeCompletion.label}`:''}</p>
    </div>:null}

    <div className="authoring-body">
      {activeFunction?<div className="authoring-row" data-function={activeFunction.name}>
        <span className="authoring-label">{copy.hostFunction} · v{activeFunction.version} · {activeFunction.protocol}</span>
        {analysis.functions!.length>1?<div className="authoring-binding-list">
          {analysis.functions!.map(fn=><button key={fn.name} type="button" className="authoring-binding-chip"
            aria-pressed={fn===activeFunction} onClick={()=>{setSelectedFunction(fn.name);setFunctionPage(0);}}>{fn.name}</button>)}
        </div>:null}
        <code className="authoring-signature">{activeFunction.signature}</code>
        {activeFunction.dependencies.length>0?<span>{copy.captures}: {activeFunction.dependencies.join(', ')}</span>:null}
        <div className="authoring-locations">
          {functionView.slice.map(({nameRange:range})=><button key={range.start} type="button" className="authoring-location is-reference"
            data-function-location={range.start} title={copy.locateTitle} disabled={disabled} onClick={()=>onLocate(range)}>
            {copy.reference} {posLabel(range.start)}
          </button>)}
        </div>
        {functionView.pager}
      </div>:null}

      {issues.slice(0,size).map(({diagnostic,fix},i)=>(
        <div className="authoring-row" key={i} data-authoring-diagnostic={diagnostic.code}>
          <span>{diagnostic.message}</span>
          <div className="authoring-locations">
            <button type="button" className="authoring-location" title={copy.locateTitle} disabled={disabled} onClick={()=>onLocate(diagnostic.range)}>{posLabel(diagnostic.range.start)}</button>
            {fix?<button type="button" className="authoring-button" data-authoring-fix={fix.kind} disabled={disabled} onClick={()=>{
              if(disabled||editorSurface.read().value!==source)return;
              const edit=verifiedQuickFix(source,compileOptions,diagnostic,fix);
              if(edit)onEdit(edit);
            }}>{quickFixLabel(locale,fix)}</button>:null}
          </div>
        </div>
      ))}

      <p className="authoring-caret" data-binding-caret={caret?.binding.name??''}>
        <span className="authoring-label">{copy.caretLabel}</span>
        {caret?<span className="authoring-caret-value">
          <strong>{caret.binding.name}</strong>
          <span className="authoring-type">{copy.typeLabel}: {typeOf(caret.binding.name)}</span>
          <span>{copy.declarationCount(caret.binding.declarations.length)}</span>
          <span>{copy.referenceCount(caret.binding.references.length)}</span>
        </span>:<span className="authoring-muted">{copy.noBindingAtCaret}</span>}
      </p>

      <div className="authoring-row">
        <span className="authoring-label">{copy.bindingsLabel}</span>
        <div className="authoring-binding-list">
          {analysis.bindings.length===0?<span className="authoring-muted">{copy.noBindings}</span>:bindingView.slice.map(binding=>(
            <button key={binding.name} type="button" data-binding-name={binding.name} className="authoring-binding-chip"
              aria-pressed={binding.name===activeBinding?.name}
              title={`${copy.declarationCount(binding.declarations.length)} · ${copy.referenceCount(binding.references.length)}`}
              onClick={()=>{setSelectedName(binding.name);setLocationPage(0);setStatus(null);}}>
              <span>{binding.name}</span>
              <span className="authoring-binding-count">{binding.declarations.length}/{binding.references.length}</span>
            </button>
          ))}
        </div>
        {bindingView.pager}
      </div>

      {activeBinding?<div className="authoring-row">
        <span className="authoring-label">{activeBinding.name} · {copy.typeLabel}: {typeOf(activeBinding.name)}</span>
        <div className="authoring-locations">
          {locationView.slice.map(({range,role,index})=>(
            <button key={`${role}-${index}`} type="button" className={`authoring-location is-${role}`}
              data-binding-location={role} data-start={range.start} data-end={range.end} title={copy.locateTitle}
              onClick={()=>{setSelectedName(activeBinding.name);onLocate(range);}}>
              <span>{role==='declaration'?copy.declaration:copy.reference} {index+1}</span>
              <span className="authoring-location-position">{posLabel(range.start)}</span>
            </button>
          ))}
        </div>
        {locationView.pager}
      </div>:null}

      <div className="authoring-rename">
        <label className="authoring-label" htmlFor={renameInputId}>{copy.renameLabel}</label>
        <div className="authoring-rename-row">
          <input id={renameInputId} type="text" className="authoring-rename-input" data-authoring-action="rename-input"
            value={renameValue} placeholder={copy.renamePlaceholder} autoComplete="off" spellCheck={false} disabled={disabled||!activeBinding}
            onChange={e=>{setRenameValue(e.target.value);setRenameError(null);}}
            onKeyDown={(e:ReactKeyboardEvent<HTMLInputElement>)=>{if(e.key==='Enter'&&isComposingEvent(e.nativeEvent))e.preventDefault();}}/>
          <ActionButton className="authoring-button authoring-primary" data-authoring-action="rename" disabled={disabled||!activeBinding} onClick={handleRename} title={copy.renameTitle}>{copy.renameAction}</ActionButton>
        </div>
        {renameError?<p className="authoring-error" role="alert">{renameError}</p>:null}
        <p className="authoring-hint">{copy.renameHint}</p>
      </div>

      {status?<p className="authoring-status" data-authoring-status="true" role="status">{status}</p>:null}
    </div>
  </section>;
}
