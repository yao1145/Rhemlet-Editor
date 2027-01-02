import {forwardRef,useEffect,useId,useImperativeHandle,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {localCompileOptionsKey} from '@rhemlet/engine/compiler/session';
import {emitLocalDiagnostic} from '@rhemlet/engine/observability';
import type {AuthorAnalysis,Diagnostic,LocalCompileScheduler} from '@rhemlet/engine';
import {AuthoringPanel} from '../authoring/source-authoring';
import {EditorToolbar} from '../components/editor-toolbar';
import {EditorViewBar} from '../components/editor-view-bar';
import type {EditorSurface} from '../contracts/surface';
import type {EditorEdit,EditorSelection,EditorViewMode} from '../contracts/types';
import {EDITOR_CHROME_COPY} from '../localization/editor-i18n';
import {EditorLocaleProvider} from '../localization/locale';
import {useCompactToolbarChrome} from '../mobile/compact-toolbar';
import {mobileBarAttributes} from '../mobile/mobile-bar-attributes';
import {useCompactView} from '../mobile/use-compact-view';
import {loadPrivateAnalysis} from './analysis-loader';
import {CodeEditorController,type ControllerOptions} from './controller';
import {spliceText,type SourceChange} from './source-coordinates';
import type {EditorAuthorAnalysis,ReactiveMarkdownCodeEditorHandle,ReactiveMarkdownCodeEditorProps} from './types';

const EMPTY:AuthorAnalysis={tokens:[],bindings:[],diagnostics:[]};
const cssSize=(size:number|string)=>typeof size==='number'?`${size}px`:size;

/** Viewport-rendered source editor. One mounted EditorView owns its DOM and history. */
export const ReactiveMarkdownCodeEditor=forwardRef<ReactiveMarkdownCodeEditorHandle,ReactiveMarkdownCodeEditorProps>(function ReactiveMarkdownCodeEditor(props,ref){
  const {value,locale='en',theme='auto',preview,viewMode,defaultViewMode='edit',height=560,minHeight=280,
    readOnly=false,disabled=false,toolbar=true,authoring=true,mobileBar=false}=props;
  const generatedId=useId(),id=props.id??`rhemlet-code-editor-${generatedId.replace(/:/g,'')}`;
  const copy=EDITOR_CHROME_COPY[locale];
  const frame=useRef<HTMLDivElement>(null),host=useRef<HTMLDivElement>(null),controller=useRef<CodeEditorController|null>(null);
  const latest=useRef(props);latest.current=props;
  // Returning to identical text (undo, ABA, doc switch) still retires the prior revision.
  const [snapshot,setSnapshot]=useState({source:value}),live=useRef(snapshot),{source}=snapshot;
  const updateSource=(next:string)=>{live.current={source:next};setSnapshot(live.current);};
  const [status,setStatus]=useState({undo:false,redo:false,composing:false}),statusRef=useRef(status);
  const [internalView,setInternalView]=useState<EditorViewMode>(defaultViewMode);
  const [workerAnalysis,setWorkerAnalysis]=useState<(EditorAuthorAnalysis & {owner:object;snapshot:typeof snapshot;diagnostics:readonly Diagnostic[]})|null>(null);
  const scheduler=useRef<LocalCompileScheduler|null>(null),scheduled=useRef<{snapshot:typeof snapshot;owner:object}|null>(null);
  const optionsKey=localCompileOptionsKey(props.compileOptions),keyRef=useRef(optionsKey);keyRef.current=optionsKey;
  const previous=useRef({value,documentKey:props.documentKey});
  // Pending acknowledgements retain inverse edits, not a full document per key.
  const acknowledgements=useRef<SourceChange[][]>([]),surfaceListeners=useRef(new Set<()=>void>());
  const surface=useMemo<EditorSurface>(()=>({
    read:()=>controller.current?.surface.read()??{value:live.current.source,selection:{start:0,end:0}},
    element:()=>controller.current?.surface.element()??null,
    subscribe:listener=>{surfaceListeners.current.add(listener);return()=>{surfaceListeners.current.delete(listener);};},
    listenKeyDown:listener=>controller.current?.surface.listenKeyDown(listener)??(()=>{}),
  }),[]);
  const config=():ControllerOptions=>{
    const p=latest.current,loc=p.locale??'en';
    return{
      value:p.value,readOnly:p.readOnly??false,disabled:p.disabled??false,label:p.ariaLabel??EDITOR_CHROME_COPY[loc].sourceLabel,locale:loc,
      placeholder:p.placeholder,id,authoring,compileOptions:p.compileOptions,authoringOptionsKey:optionsKey,
      createCompletionWorker:p.createCompletionWorker,documentKey:p.documentKey,sourceRevision:p.sourceRevision,
      onSelectionChange:selection=>latest.current.onSelectionChange?.(selection),onInsertImage:p.onInsertImage,
      onChange(next,transaction){
        updateSource(next);let delta=0;
        acknowledgements.current.push(transaction.changes.map(c=>{const from=c.from+delta;delta+=c.insert.length-(c.to-c.from);return{from,to:from+c.insert.length,insert:transaction.previousSource.slice(c.from,c.to)};}));
        if(acknowledgements.current.length>120)acknowledgements.current.shift();
        latest.current.onTransaction?.(transaction);latest.current.onChange(next);
      },
      onUpdate(){
        const view=controller.current;
        if(view){const prev=statusRef.current,next={undo:view.canUndo,redo:view.canRedo,composing:view.composing};
          if(prev.undo!==next.undo||prev.redo!==next.redo||prev.composing!==next.composing){statusRef.current=next;setStatus(next);}}
        for(const listener of surfaceListeners.current)listener();
      },
    };
  };
  const hasPreview=preview!==undefined&&preview!==null,requested=hasPreview?viewMode??internalView:'edit';
  // Measure frame before attaching CodeMirror to avoid post-mount layout thrash.
  const {view:currentView,allowSplit}=useCompactView(frame,requested);
  useLayoutEffect(()=>{
    if(!host.current)return;
    const view=new CodeEditorController(host.current,config());controller.current=view;
    return()=>{controller.current=null;view.destroy();};
  },[]);
  useLayoutEffect(()=>{controller.current?.setOptions(config());},[
    id,locale,readOnly,disabled,props.ariaLabel,props.placeholder,authoring,optionsKey,
    props.compileOptions,props.createCompletionWorker,props.documentKey,props.sourceRevision,props.onInsertImage,
  ]);
  useLayoutEffect(()=>{
    const before=previous.current;previous.current={value,documentKey:props.documentKey};
    const reset=before.documentKey!==props.documentKey;
    if(!reset&&before.value===value)return;
    if(!reset){
      let candidate=controller.current?.source??live.current.source;
      if(candidate===value){acknowledgements.current=[];return;}
      for(let i=acknowledgements.current.length-1;i>=0;i--){
        candidate=spliceText(candidate,acknowledgements.current[i]);
        if(candidate===value){acknowledgements.current.splice(0,i);return;}
      }
    }
    acknowledgements.current=[];controller.current?.setExternal(value,reset);updateSource(value);
  },[value,props.documentKey]);
  const privateAnalysis=authoring&&props.analysis===undefined;
  const workerOwner=useMemo(()=>({}),[privateAnalysis,props.createAnalysisWorker,props.analysisBackend,props.observer]);
  const analysisOwner=useMemo(()=>({}),[workerOwner,optionsKey,props.documentKey]);
  const analysisOwnerRef=useRef(analysisOwner);analysisOwnerRef.current=analysisOwner;
  const completionOwner=useMemo(()=>({}),[snapshot,props.sourceRevision,analysisOwner]);
  useLayoutEffect(()=>{
    if(!privateAnalysis)return;
    let active=true,worker:LocalCompileScheduler|undefined;
    void loadPrivateAnalysis().then(({createPrivateAnalysis})=>{
      if(!active)return;
      worker=createPrivateAnalysis({
        backend:props.analysisBackend,createWorker:latest.current.createAnalysisWorker,
        includeAuthorAnalysis:true,shareResults:true,delay:20,observer:latest.current.observer,
        onResult(outcome){
          const key=localCompileOptionsKey(outcome.options),owner=analysisOwnerRef.current;
          if(active&&scheduled.current?.snapshot===live.current&&scheduled.current?.owner===owner&&outcome.source===live.current.source&&key===keyRef.current){
            setWorkerAnalysis({owner,snapshot:live.current,source:outcome.source,optionsKey:key,analysis:outcome.analysis??EMPTY,diagnostics:outcome.result.diagnostics});
          }
        },
      });
      scheduler.current=worker;
      scheduled.current={snapshot:live.current,owner:analysisOwnerRef.current};
      worker.schedule(live.current.source,latest.current.compileOptions);
    },()=>{
      if(!active)return;
      const issue:Diagnostic={code:'host.editor.analysis.unavailable',phase:'resource',severity:'warning',message:'The private analysis module could not be loaded.',line:1,column:1,range:{start:0,end:0}};
      emitLocalDiagnostic(latest.current.observer,issue);
      setWorkerAnalysis({owner:analysisOwnerRef.current,snapshot:live.current,source:live.current.source,optionsKey:keyRef.current,analysis:EMPTY,diagnostics:[issue]});
    });
    return()=>{active=false;scheduler.current=scheduled.current=null;worker?.dispose();};
  },[privateAnalysis,workerOwner]);
  useLayoutEffect(()=>{
    const worker=scheduler.current;
    if(!worker||snapshot!==live.current)return;
    const prev=scheduled.current;
    if(prev&&prev.snapshot===snapshot&&prev.owner===analysisOwner)return;
    if(prev&&(prev.owner!==analysisOwner||prev.snapshot.source===source))worker.cancel();
    scheduled.current={snapshot,owner:analysisOwner};worker.schedule(source,latest.current.compileOptions);
  },[snapshot,analysisOwner,source]);
  const own=workerAnalysis?.owner===analysisOwner&&workerAnalysis.snapshot===snapshot?workerAnalysis:null;
  const envelope=props.analysis===undefined?own:props.analysis;
  const generationMatches=privateAnalysis||!!envelope&&(
    props.sourceRevision===undefined&&envelope.revision===undefined
      ?envelope.documentKey===undefined||envelope.documentKey===props.documentKey
      :Number.isSafeInteger(props.sourceRevision)&&props.sourceRevision===envelope.revision&&props.documentKey===envelope.documentKey
  );
  const analysisCurrent=Boolean(authoring&&generationMatches&&envelope?.source===source&&envelope.optionsKey===optionsKey);
  const analysis=analysisCurrent&&envelope?envelope.analysis:EMPTY;
  const diagnostics=props.diagnostics??own?.diagnostics??analysis.diagnostics;
  useEffect(()=>{
    const view=controller.current;
    if(!view||snapshot!==live.current||status.composing||(authoring&&!analysisCurrent))return;
    view.setAnalysis(analysis,source,diagnostics);
  },[analysis,analysisCurrent,snapshot,diagnostics,props.documentKey,props.sourceRevision,optionsKey,authoring,status.composing]);
  const current=()=>live.current===snapshot&&props.documentKey===latest.current.documentKey&&props.sourceRevision===latest.current.sourceRevision&&optionsKey===keyRef.current;
  const applyEdit=(edit:EditorEdit)=>{if(current())controller.current?.edit(edit);};
  const locate=(selection:EditorSelection)=>{if(current())controller.current?.focus(selection,true);};
  useImperativeHandle(ref,()=>({
    focus:sel=>controller.current?.focus(sel),selectRange:sel=>controller.current?.focus(sel),
    getSelection:()=>controller.current?.selection()??{start:0,end:0},getSource:()=>controller.current?.source??live.current.source,
    getEditorElement:()=>controller.current?.view.contentDOM??null,
    getVisibleRanges:()=>{const v=controller.current;return v?v.view.visibleRanges.map(r=>({start:v.model.toSource(r.from),end:v.model.toSource(r.to)})):[];},
    insertText:text=>controller.current?.insertText(text),
    undo:()=>controller.current?.undo(),redo:()=>controller.current?.redo(),
  }),[]);
  const compactToolbar=useCompactToolbarChrome(locale);
  useLayoutEffect(()=>{if(currentView!=='preview')controller.current?.view.requestMeasure();},[currentView]);
  const changeView=(mode:EditorViewMode)=>{if(viewMode===undefined)setInternalView(mode);props.onViewModeChange?.(mode);};
  const locked=readOnly||disabled;
  return <EditorLocaleProvider locale={locale}><div className={`rhemlet-editor rhm-cm6 reactive-md-editor rmd-cm6${props.className?` ${props.className}`:''}`}
    data-editor-theme={theme} {...mobileBarAttributes(mobileBar)} lang={locale==='zh'?'zh-CN':'en'} style={props.style} role="group" aria-label={copy.region} aria-disabled={locked||undefined} inert={disabled||undefined}>
    <div className="editor-frame" ref={frame} data-editor-view={currentView} style={{height:cssSize(height),minHeight:cssSize(minHeight)}}>
      {toolbar?<EditorToolbar editorSurface={surface} onEdit={applyEdit} onUndo={()=>controller.current?.undo()} onRedo={()=>controller.current?.redo()}
        canUndo={status.undo} canRedo={status.redo} onExport={props.onExport} onInsertImage={props.onInsertImage} showExport={typeof props.onExport==='function'} disabled={locked}
        compileOptions={props.compileOptions} leading={props.toolbarLeading} status={props.toolbarStatus} compact={compactToolbar}/>:null}
      <div className="editor-workspace" data-view={currentView}>
        <div id={`${id}-source`} hidden={currentView==='preview'} className={`editor-shell${status.composing?' is-composing':''}`}>
          <div className="rhm-cm6-host" ref={host}/>
        </div>
        {hasPreview?<div id={`${id}-preview`} className="editor-preview" role="region" aria-label={copy.previewRegion} hidden={currentView==='edit'}>{preview}</div>:null}
      </div>
      <EditorViewBar source={source} mode={currentView} onModeChange={changeView} sourceId={`${id}-source`} previewId={`${id}-preview`} hasPreview={hasPreview} allowSplit={allowSplit} toolbar={toolbar&&!locked}/>
    </div>
    {authoring?<div hidden={currentView==='preview'}><AuthoringPanel key={props.documentKey} source={source} analysis={analysis} completionOwner={completionOwner}
      diagnostics={analysisCurrent?diagnostics:undefined} bindingDocument={props.document?.source===source?props.document:null}
      compileOptions={props.compileOptions} editorSurface={surface} pageSize={50} onEdit={applyEdit} onLocate={locate} disabled={locked||status.composing}/></div>:null}
  </div></EditorLocaleProvider>;
});
