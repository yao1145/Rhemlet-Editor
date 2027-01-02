import {Annotation,Compartment,EditorSelection,EditorState,Prec,StateEffect,StateField,Transaction,type ChangeSet,type Extension} from '@codemirror/state';
import {Decoration,EditorView,ViewPlugin,keymap,lineNumbers,drawSelection,highlightActiveLine,highlightActiveLineGutter,placeholder,type DecorationSet,type ViewUpdate} from '@codemirror/view';
import {defaultKeymap,history,historyKeymap,invertedEffects,isolateHistory,undo,redo,undoDepth,redoDepth,indentWithTab} from '@codemirror/commands';
import {Language,LanguageSupport,foldKeymap,foldService,syntaxHighlighting} from '@codemirror/language';
import {markdownKeymap,markdownLanguage,pasteURLAsLink} from '@codemirror/lang-markdown';
import {parser as htmlParser} from '@lezer/html';
import {MarkdownParser,parseCode} from '@lezer/markdown';
import {searchKeymap} from '@codemirror/search';
import {diagnosticCount,lintGutter,setDiagnostics,setDiagnosticsEffect} from '@codemirror/lint';
import {closeCompletion} from '@codemirror/autocomplete';
import type {AuthorAnalysis,Diagnostic,LocalCompileOptions} from '@rhemlet/engine';
import {localQuickFixForDiagnostic} from '../authoring/language-services';
import {quickFixLabel,verifiedQuickFix} from '../authoring/quick-fixes';
import type {EditorSurface} from '../contracts/surface';
import type {EditorEdit,EditorImageInsertRequest,EditorLocale,EditorSelection as SourceSelection} from '../contracts/types';
import {AUTHORING_COPY} from '../localization/source-authoring-copy';
import {sourceHighlightStyle} from './highlighting';
import {createEl,createSourceAssistance} from './source-assistance';
import {isSourceRange,SourceCoordinates,type SourceChange} from './source-coordinates';
import type {EditorTransaction} from './types';

const rawSource=StateEffect.define<string>(),analysisChanged=StateEffect.define<null>(),programmatic=Annotation.define<boolean>();
const editorTheme=EditorView.theme({
  '&':{height:'100%',backgroundColor:'var(--code-bg)',color:'var(--code-ink)'},
  '.cm-scroller':{fontFamily:'var(--font-mono, ui-monospace, monospace)',lineHeight:'var(--leading-normal, 1.6)',overflow:'auto'},
  '.cm-content':{padding:'12px 0',minHeight:'100%'},
  '.cm-line':{padding:'0 14px'},'.cm-gutters':{backgroundColor:'var(--code-bg-deep)',color:'var(--code-muted)',border:'none'},
  '.cm-lineNumbers .cm-gutterElement':{padding:'0 1px 0 2px',minWidth:'14px'},
  '.cm-activeLine':{backgroundColor:'var(--surface-hover)'},'.cm-activeLineGutter':{backgroundColor:'var(--surface-active)'},
  '&[data-selection-active=true] .cm-activeLine':{backgroundColor:'transparent'},
  '.cm-cursor':{borderLeftColor:'var(--ink)'},'&.cm-focused':{outline:'none'},
  '.cm-panels, .cm-tooltip':{backgroundColor:'var(--surface)',color:'var(--ink)',borderColor:'var(--line)'},
  '.cm-textfield, .cm-button':{background:'var(--surface)',color:'var(--ink)',borderColor:'var(--line)'},
});

export interface ControllerOptions {
  value:string;readOnly:boolean;disabled:boolean;label:string;locale:EditorLocale;placeholder?:string;id?:string;
  authoring?:boolean;compileOptions?:LocalCompileOptions;authoringOptionsKey?:string;
  createCompletionWorker?:()=>Worker;documentKey?:string|number;sourceRevision?:number;
  onChange(value:string,transaction:EditorTransaction):void;
  onSelectionChange?(selection:SourceSelection):void;
  onInsertImage?(request:EditorImageInsertRequest):void;
  onUpdate():void;
}

const collectChanges=(changeSet:ChangeSet):SourceChange[]=>{
  const changes:SourceChange[]=[];
  changeSet.iterChanges((from,to,_a,_b,insert)=>changes.push({from,to,insert:insert.toString()}));
  return changes;
};
function difference(before:string,after:string):SourceChange[]{
  let from=0,to=before.length,end=after.length;
  while(from<to&&from<end&&before[from]===after[from])from++;
  while(to>from&&end>from&&before[to-1]===after[end-1]){to--;end--;}
  return from===to&&from===end?[]:[{from,to,insert:after.slice(from,end)}];
}
// A single splice is an edit unless it replaces most of both documents.
const related=(before:string,after:string,c:SourceChange)=>c.to-c.from<=before.length/2||c.insert.length<=after.length/2;
const htmlOnlyParser=htmlParser.configure({dialect:'noMatch'});
// Use GFM markdown + bare @lezer/html so @codemirror/lang-html's JS/CSS parsers stay out of the bundle.
const markdownWithHtml=new LanguageSupport(
  new Language(markdownLanguage.data,(markdownLanguage.parser as MarkdownParser).configure(parseCode({htmlParser:htmlOnlyParser})),[],'markdown'),
  [pasteURLAsLink,Prec.high(keymap.of(markdownKeymap))],
);
const isVisibleToolbarButton=(button:HTMLButtonElement)=>{
  if(button.hidden||button.getAttribute('aria-hidden')==='true')return false;
  const win=button.ownerDocument.defaultView;
  for(let el:HTMLElement|null=button;el;el=el.parentElement){
    if(el.hidden)return false;
    if(win){
      const style=win.getComputedStyle(el);
      if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse')return false;
    }
    if(el.classList.contains('editor-toolbar'))break;
  }
  return true;
};
const toolbarTarget=(view:EditorView)=>{
  const toolbar=view.dom.closest('.rhemlet-editor')?.querySelector('.editor-toolbar');
  if(!toolbar)return null;
  for(const button of toolbar.querySelectorAll<HTMLButtonElement>('[data-toolbar-item="true"]:not(:disabled)')){
    if(isVisibleToolbarButton(button))return button;
  }
  return null;
};

// Keep prior marks only away from edited ranges while newer analysis is pending.
function retainUnchanged(decorations:DecorationSet,update:ViewUpdate):DecorationSet{
  const changed:{from:number;to:number}[]=[];
  update.changes.iterChangedRanges((from,to)=>changed.push({from,to}));
  return changed.length?decorations.update({filter:(from,to)=>!changed.some(r=>r.from===r.to?from<r.from&&r.from<to:from<r.to&&r.from<to)}).map(update.changes):decorations;
}

function renderDiagnosticMessage(view:EditorView,model:SourceCoordinates,locale:EditorLocale,diagnostic:Diagnostic):DocumentFragment{
  const doc=view.dom.ownerDocument,content=doc.createDocumentFragment();
  content.append(
    createEl(doc,'span','rhm-diagnostic-severity',AUTHORING_COPY[locale].diagnosticSeverity[diagnostic.severity]),
    createEl(doc,'span',undefined,diagnostic.message),
  );
  if(diagnostic.relatedRanges?.length){
    const list=createEl(doc,'ul');
    for(const item of diagnostic.relatedRanges){
      const pos=model.toView(item.range.start),{number,from}=view.state.doc.lineAt(pos);
      const label=item.role==='definition'?(locale==='zh'?'宏定义':'Macro definition'):(locale==='zh'?'宏调用':'Macro call');
      list.append(createEl(doc,'li',undefined,`${label} · ${number}:${pos-from+1}`));
    }
    content.append(list);
  }
  return content;
}

/** Owns one EditorView. React configures it; CodeMirror owns its content DOM. */
export class CodeEditorController {
  readonly view:EditorView;
  readonly surface:EditorSurface;
  private options:ControllerOptions;
  private seed:SourceCoordinates;
  private revision=0;
  private optionsRevision=0;
  private disposed=false;
  private suppressed=false;
  private composingSession=false;
  private escapeTab=false;
  private revealTarget:number|null=null;
  private pendingExternal:{value:string;reset:boolean}|null=null;
  private analysis:{model:SourceCoordinates;value:AuthorAnalysis}|null=null;
  private pendingAnalysis:{value:AuthorAnalysis|null;model:SourceCoordinates;diagnostics:readonly Diagnostic[]}|null=null;
  private analysisTimer:ReturnType<typeof setTimeout>|null=null;
  private listeners=new Set<()=>void>();
  private readonly configuration=new Compartment();
  private readonly coordinates:StateField<SourceCoordinates>;
  private assistance:ReturnType<typeof createSourceAssistance>|null;
  private lastSelection:SourceSelection;
  private extensions:Extension[];

  constructor(parent:HTMLElement,options:ControllerOptions){
    this.options=options;this.seed=new SourceCoordinates(options.value);
    this.coordinates=StateField.define<SourceCoordinates>({
      create:()=>this.seed,
      update:(previous,tr)=>{
        const replacements=tr.effects.filter(e=>e.is(rawSource));
        if(replacements.length){
          const text=tr.newDoc.toString();
          for(let i=replacements.length-1;i>=0;i--){
            const candidate=new SourceCoordinates(replacements[i].value as string,previous.preferredLineBreak);
            if(candidate.text===text)return candidate;
          }
        }
        return tr.docChanged?new SourceCoordinates(previous.apply(collectChanges(tr.changes)).source,previous.preferredLineBreak):previous;
      },
    });
    this.assistance=this.createAssistance();
    const controller=this;
    const visibleAnalysis=ViewPlugin.fromClass(class{
      decorations:DecorationSet;
      constructor(view:EditorView){this.decorations=controller.decorations(view)??Decoration.none;}
      update(update:ViewUpdate){
        if(!update.docChanged&&!update.viewportChanged&&!update.transactions.some(tr=>tr.effects.some(e=>e.is(analysisChanged))))return;
        const next=controller.decorations(update.view);
        if(next)this.decorations=next;else if(update.docChanged)this.decorations=retainUnchanged(this.decorations,update);
      }
    },{decorations:value=>value.decorations});
    this.extensions=[
      this.coordinates,lineNumbers(),drawSelection(),highlightActiveLine(),highlightActiveLineGutter(),
      EditorView.editorAttributes.of(view=>({'data-selection-active':String(view.state.selection.ranges.some(r=>!r.empty))})),
      EditorView.scrollHandler.of((_view,range)=>{if(this.revealTarget===null)return false;const t=this.revealTarget;this.revealTarget=null;return range.head===t;}),
      history({minDepth:120,newGroupDelay:700}),
      invertedEffects.of(tr=>{
        if(!tr.docChanged&&!tr.effects.some(e=>e.is(rawSource)))return [];
        const previous=tr.startState.field(this.coordinates),next=tr.state.field(this.coordinates);
        // Native LF undo is exact. Avoid rebuilding and comparing a whole document per keystroke.
        if(previous.isCanonicalLF&&next.isCanonicalLF)return [];
        // Retain a raw snapshot only when undo would lose a noncanonical line ending.
        return next.apply(collectChanges(tr.changes.invert(tr.startState.doc))).source===previous.source?[]:[rawSource.of(previous.source)];
      }),
      EditorState.transactionExtender.of(tr=>tr.docChanged?{effects:setDiagnosticsEffect.of([])}:null),
      keymap.of([
        {key:'Mod-Shift-z',run:redo,preventDefault:true},
        {key:'Mod-k Mod-i',run:view=>this.assistance?.showHelp(view)??false},
        {key:'Escape',run:view=>{
          if(this.assistance?.dismissHelp(view))return true;
          if(view.dom.querySelector('.cm-search')||!toolbarTarget(view))return false;
          this.escapeTab=true;return true;
        }},
        {key:'Tab',run:view=>{
          if(!this.escapeTab)return !this.composing&&(this.assistance?.accept(view)??false);
          this.escapeTab=false;view.setTabFocusMode(false);
          const target=toolbarTarget(view);if(!target)return false;
          target.focus({preventScroll:true});return true;
        }},
        indentWithTab,...defaultKeymap,...historyKeymap,...searchKeymap,...foldKeymap,
      ]),
      markdownWithHtml,syntaxHighlighting(sourceHighlightStyle),EditorView.lineWrapping,lintGutter(),visibleAnalysis,
      foldService.of((state,start,end)=>{
        const model=state.field(this.coordinates);
        if(!this.options.authoring||this.analysis?.model!==model)return null;
        for(const item of this.analysis.value.macros??[]){
          const from=model.toView(item.bodyRange.start);
          if(from>=start&&from<=end){
            const to=model.toView(item.bodyRange.end);
            return state.doc.lineAt(from).number<state.doc.lineAt(to).number?{from,to}:null;
          }
        }
        return null;
      }),
      EditorView.updateListener.of(update=>this.updated(update)),
      EditorView.domEventHandlers({
        keydown:e=>{if(e.key!=='Escape'&&e.key!=='Tab')this.escapeTab=false;return false;},
        focus:()=>{this.emit();return false;},
        blur:()=>{this.escapeTab=false;this.emit();return false;},
        compositionstart:()=>{this.composingSession=true;this.escapeTab=false;this.assistance?.cancel();this.emit();return false;},
        compositionend:()=>{
          this.composingSession=false;queueMicrotask(()=>this.settleComposition());
          this.clearAnalysisTimer();
          this.analysisTimer=setTimeout(()=>{
            this.analysisTimer=null;if(this.disposed)return;
            const pending=this.pendingAnalysis;this.pendingAnalysis=null;
            if(pending&&pending.model===this.model)this.setAnalysis(pending.value,pending.model.source,pending.diagnostics);
          },0);
          return false;
        },
        paste:event=>{
          const files=event.clipboardData?.files;
          if(this.options.readOnly||this.options.disabled||!this.options.onInsertImage||!files?.length)return false;
          event.preventDefault();this.options.onInsertImage({source:'paste',files:Array.from(files)});return true;
        },
      }),
      editorTheme,
    ];
    // Mount once after building the subtree off the live grid; keep the host's root.
    const tree=parent.getRootNode(),root=tree.nodeType===11&&'host' in tree?tree as ShadowRoot:parent.ownerDocument;
    this.view=new EditorView({root,state:this.createState()});
    this.lastSelection=this.selection();
    parent.appendChild(this.view.dom);
    this.surface={
      read:()=>({value:this.model.source,selection:this.selection()}),
      element:()=>this.disposed?null:this.view.contentDOM,
      subscribe:listener=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};},
      listenKeyDown:listener=>{this.view.contentDOM.addEventListener('keydown',listener,true);return()=>this.view.contentDOM.removeEventListener('keydown',listener,true);},
    };
  }

  private clearAnalysisTimer(){if(this.analysisTimer!==null){clearTimeout(this.analysisTimer);this.analysisTimer=null;}}
  private createState(){return EditorState.create({doc:this.seed.text,extensions:[this.configuration.of(this.config()),this.extensions]});}
  private config():Extension[]{
    const {readOnly,disabled,placeholder:text,id,label,locale}=this.options;
    return[
      EditorState.readOnly.of(readOnly||disabled),EditorView.editable.of(!readOnly&&!disabled),
      placeholder(text??''),this.assistance?.extension??[],
      EditorView.contentAttributes.of({id:id??'','aria-label':label,'aria-multiline':'true','aria-readonly':String(readOnly),'aria-disabled':String(disabled),role:'textbox',tabindex:disabled?'-1':'0',lang:locale==='zh'?'zh-CN':'en',spellcheck:'false'}),
    ];
  }
  private createAssistance(){
    return this.options.authoring===false?null:createSourceAssistance({
      analysisChanged,locale:this.options.locale,compileOptions:this.options.compileOptions,
      createCompletionWorker:this.options.createCompletionWorker,
      coordinates:state=>state.field(this.coordinates),
      analysis:source=>this.analysis?.model===this.model&&this.source===source?this.analysis.value:undefined,
    });
  }
  get model(){return this.view.state.field(this.coordinates);}
  get source(){return this.model.source;}
  get canUndo(){return undoDepth(this.view.state)>0;}
  get canRedo(){return redoDepth(this.view.state)>0;}
  get composing(){return this.composingSession||this.view.compositionStarted;}
  private emit(){
    for(const listener of this.listeners)listener();
    this.options.onUpdate();
    if(this.disposed)return;
    const next=this.selection();
    if(next.start!==this.lastSelection.start||next.end!==this.lastSelection.end){this.lastSelection=next;this.options.onSelectionChange?.(next);}
  }
  private updated(update:ViewUpdate){
    if(this.disposed||this.suppressed)return;
    const previous=update.startState.field(this.coordinates),next=update.state.field(this.coordinates);
    if(previous.source!==next.source){
      this.pendingAnalysis=null;
      // Do not emit an outgoing document's IME commit under the newly selected key.
      if(this.pendingExternal?.reset)return;
      const baseRevision=this.revision++;
      const changes=update.transactions.some(tr=>tr.effects.some(e=>e.is(rawSource)))
        ?difference(previous.source,next.source):previous.toSourceChanges(collectChanges(update.changes));
      this.options.onChange(next.source,{previousSource:previous.source,baseRevision,revision:this.revision,source:next.source,changes,selection:this.selection(update.state),composing:update.view.compositionStarted});
    }
    if(update.docChanged||update.selectionSet||update.focusChanged)this.emit();
  }
  selection(state=this.view.state):SourceSelection{
    const model=state.field(this.coordinates),{from,to}=state.selection.main;
    return{start:model.toSource(from),end:model.toSource(to)};
  }
  setOptions(options:ControllerOptions){
    const prev=this.options,diff=<K extends keyof ControllerOptions>(...keys:K[])=>keys.some(k=>prev[k]!==options[k]);
    const authoringChanged=diff('authoring','authoringOptionsKey')||(options.authoringOptionsKey===undefined&&prev.compileOptions!==options.compileOptions);
    const generationChanged=diff('documentKey','sourceRevision'),revisionOnly=generationChanged&&this.optionsRevision===this.revision;
    this.optionsRevision=this.revision;
    const assistanceChanged=authoringChanged||diff('locale','createCompletionWorker');
    const changed=assistanceChanged||diff('readOnly','disabled','label','placeholder','id');
    this.options=options;if(this.disposed)return;
    if(authoringChanged||generationChanged){
      this.pendingAnalysis=this.analysis=null;
      if(revisionOnly){this.assistance?.cancel();if(!this.composing){closeCompletion(this.view);this.assistance?.dismissHelp(this.view);}}
      if(!this.composing&&diagnosticCount(this.view.state))this.view.dispatch(setDiagnostics(this.view.state,[]));
    }
    if(!changed)return;
    if(assistanceChanged||options.readOnly||options.disabled)closeCompletion(this.view);
    if(assistanceChanged){this.assistance?.dismissHelp(this.view);this.assistance?.destroy();this.assistance=this.createAssistance();}
    this.view.dispatch({effects:[this.configuration.reconfigure(this.config()),...(authoringChanged?[analysisChanged.of(null)]:[])]});
  }
  setExternal(value:string,reset=false){
    if(this.disposed)return;
    if(reset){this.assistance?.reset();this.pendingAnalysis=null;}
    if(this.composing){this.pendingExternal={value,reset:reset||this.pendingExternal?.reset===true};return;}
    if(!reset&&value===this.source)return;
    this.pendingExternal=null;this.applyExternal(value,reset);
  }
  private applyExternal(value:string,reset:boolean){
    this.analysis=this.pendingAnalysis=null;
    const previous=this.model,next=new SourceCoordinates(value,previous.preferredLineBreak);
    const [change]=reset?[]:difference(previous.text,next.text);
    this.suppressed=true;
    try{
      // Apply a related snapshot in place so selection, history, and scroll survive.
      if(!reset&&(!change||related(previous.text,next.text,change))){
        this.seed=next;
        this.view.dispatch({changes:change,effects:rawSource.of(value),annotations:Transaction.addToHistory.of(false)});
      }else{
        this.seed=new SourceCoordinates(value);
        this.view.setState(this.createState());
        this.view.scrollDOM.scrollTop=0;
      }
    }finally{this.suppressed=false;}
    this.emit();
  }
  private settleComposition(attempt=0){
    if(this.disposed)return;
    if(this.composing){if(attempt<40)setTimeout(()=>this.settleComposition(attempt+1),0);return;}
    const pending=this.pendingExternal;
    if(pending&&(pending.value!==this.source||pending.reset)){this.pendingExternal=null;this.applyExternal(pending.value,pending.reset);}
    else this.emit();
  }
  edit(edit:EditorEdit){
    if(this.options.disabled||this.options.readOnly||this.disposed||this.composing||this.pendingExternal?.reset)return;
    const next=new SourceCoordinates(edit.value),changes=difference(this.model.text,next.text);
    this.view.dispatch({changes:changes.length?changes:undefined,effects:rawSource.of(edit.value),selection:EditorSelection.single(next.toView(edit.selection.start),next.toView(edit.selection.end)),annotations:[programmatic.of(true),isolateHistory.of('full')]});
    this.view.focus();
  }
  insertText(text:string){
    if(this.options.disabled||this.options.readOnly||this.disposed||this.composing||this.pendingExternal?.reset)return;
    if(this.model.isCanonicalLF&&!text.includes('\r')){
      const {from,to}=this.view.state.selection.main,at=from+text.length;
      this.view.dispatch({changes:{from,to,insert:text},selection:EditorSelection.single(at,at),annotations:[programmatic.of(true),isolateHistory.of('full')]});
      this.view.focus();
      return;
    }
    const sel=this.selection(),at=sel.start+text.length;
    this.edit({value:this.source.slice(0,sel.start)+text+this.source.slice(sel.end),selection:{start:at,end:at}});
  }
  focus(selection?:SourceSelection,revealPanelTarget=false){
    if(this.disposed||this.options.disabled||this.pendingExternal?.reset||this.composing)return;
    if(selection){
      if(!isSourceRange(this.source,selection))return;
      const model=this.model,{documentKey,sourceRevision}=this.options;
      const current=()=>!this.disposed&&this.model===model&&this.options.documentKey===documentKey&&this.options.sourceRevision===sourceRevision&&!this.pendingExternal?.reset;
      const start=model.toView(selection.start),end=model.toView(selection.end);
      this.revealTarget=start;
      this.view.dispatch({selection:EditorSelection.single(start,end),effects:EditorView.scrollIntoView(start,{y:'center'})});
      this.view.requestMeasure({
        key:this,
        read:view=>{
          if(!current())return null;
          const range=view.state.selection.main;if(range.anchor!==start||range.head!==end)return null;
          const caret=view.coordsAtPos(start),scroller=view.scrollDOM;if(!caret)return null;
          const bounds=scroller.getBoundingClientRect();
          return scroller.scrollTop+((caret.top+caret.bottom)/2-(bounds.top+scroller.clientTop+scroller.clientHeight/2));
        },
        write:(top,view)=>{if(top!==null&&current())view.scrollDOM.scrollTop=top;},
      });
    }
    this.view.focus();
    if(revealPanelTarget&&selection)this.view.dom.scrollIntoView?.({block:'nearest',inline:'nearest'});
  }
  undo(){if(!this.options.disabled&&!this.options.readOnly)undo(this.view);}
  redo(){if(!this.options.disabled&&!this.options.readOnly)redo(this.view);}
  setAnalysis(value:AuthorAnalysis|null,source:string,diagnostics:readonly Diagnostic[]=[]){
    if(this.disposed||source!==this.source||this.pendingExternal?.reset)return;
    if(this.composing||this.analysisTimer!==null){this.pendingAnalysis={value,model:this.model,diagnostics};return;}
    this.pendingAnalysis=null;
    const model=this.model;this.analysis=value?{model,value}:null;const owner=this.analysis;
    const lint=diagnostics.filter(d=>isSourceRange(source,d.range)).map(diagnostic=>{
      const fix=value&&this.assistance&&!this.view.state.readOnly?localQuickFixForDiagnostic(source,value,diagnostic):undefined;
      const actions=fix&&isSourceRange(source,fix.range)?[{
        name:quickFixLabel(this.options.locale,fix),
        apply:()=>{
          if(this.disposed||this.composing||this.view.state.readOnly||this.model!==model||this.analysis!==owner)return;
          const edit=verifiedQuickFix(source,this.options.compileOptions,diagnostic,fix);
          if(edit&&this.model===model&&this.analysis===owner)this.edit(edit);
        },
      }]:undefined;
      return{actions,from:model.toView(diagnostic.range.start),to:model.toView(diagnostic.range.end),severity:diagnostic.severity,message:diagnostic.message,renderMessage:(view:EditorView)=>renderDiagnosticMessage(view,model,this.options.locale,diagnostic)};
    });
    const refresh={effects:analysisChanged.of(null)};
    if(lint.length||diagnosticCount(this.view.state))this.view.dispatch(refresh,setDiagnostics(this.view.state,lint));
    else this.view.dispatch(refresh);
  }
  private decorations(view:EditorView):DecorationSet|null{
    const model=view.state.field(this.coordinates),analysis=this.analysis;
    if(!analysis||analysis.model!==model)return null;
    const tokens=analysis.value.tokens,ranges=[];
    for(const visible of view.visibleRanges){
      const from=model.toSource(visible.from),to=model.toSource(visible.to);let low=0,high=tokens.length;
      while(low<high){const mid=(low+high)>>>1;if(tokens[mid].range.end<=from)low=mid+1;else high=mid;}
      for(let i=low;i<tokens.length&&tokens[i].range.start<to;i++){
        const token=tokens[i],start=model.toView(Math.max(from,token.range.start)),end=model.toView(Math.min(to,token.range.end));
        if(end>start)ranges.push(Decoration.mark({class:'author-token author-token-'+token.kind.replace(/[^a-z0-9_-]/gi,'').slice(0,40)}).range(start,end));
      }
    }
    return Decoration.set(ranges,true);
  }
  destroy(){if(this.disposed)return;this.disposed=true;this.clearAnalysisTimer();this.pendingAnalysis=this.pendingExternal=null;this.composingSession=false;this.listeners.clear();this.view.destroy();this.assistance?.destroy();}
}
