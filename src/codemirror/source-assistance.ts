import {acceptCompletion,autocompletion,completionKeymap,completionStatus,pickedCompletion,type Completion,type CompletionResult,type CompletionSection,type CompletionSource} from '@codemirror/autocomplete';
import {isolateHistory} from '@codemirror/commands';
import {Prec,StateEffect,StateField,type EditorState,type StateEffectType} from '@codemirror/state';
import {activateHover,closeHoverTooltip,hoverTooltip,keymap,showTooltip,type EditorView,type Tooltip} from '@codemirror/view';
import {createLocalAuthoringLookup,type AuthorAnalysis,type AuthorSignatureHelp,type LocalCompileOptions,type LocalTagAuthoring} from '@rhemlet/engine/authoring';
import {localSignatureAt} from '../authoring/language-services';
import type {EditorLocale} from '../contracts/types';
import {AUTHORING_COPY} from '../localization/source-authoring-copy';
import {completionWorkerThreshold,createCompletionQuery} from './completion-query';
import {isSourceRange,type SourceCoordinates} from './source-coordinates';

interface AssistanceOptions {
  locale:EditorLocale;compileOptions?:LocalCompileOptions;createCompletionWorker?:()=>Worker;
  coordinates(state:EditorState):SourceCoordinates;analysis(source:string):AuthorAnalysis|undefined;
  analysisChanged:StateEffectType<null>;
}
interface QueryScope {aborted:boolean}

const mapAsync=<T,R>(value:T|Promise<T>,fn:(item:T)=>R|Promise<R>):R|Promise<R>=>value instanceof Promise?value.then(fn):fn(value);

export function createEl<K extends keyof HTMLElementTagNameMap>(doc:Document,tag:K,className?:string,text?:string):HTMLElementTagNameMap[K]{
  const node=doc.createElement(tag);
  if(className)node.className=className;
  if(text!==undefined)node.textContent=text;
  return node;
}

function applyText(text:string,suffix:string,current:(view:EditorView)=>boolean,cursorOffset?:number):Completion['apply']{
  return(view,completion,from,to)=>{
    if(view.state.readOnly||view.compositionStarted||!current(view))return;
    const end=view.state.sliceDoc(to,to+suffix.length)===suffix?to+suffix.length:to;
    const insert=text.replace(/\r\n|\r/g,'\n');
    view.dispatch({changes:{from,to:end,insert},selection:{anchor:from+(cursorOffset??insert.length)},annotations:[pickedCompletion.of(completion),isolateHistory.of('full')],userEvent:'input.complete',scrollIntoView:true});
  };
}

function signatureHelp(doc:Document,help:AuthorSignatureHelp,locale:EditorLocale):HTMLElement{
  const {declaration:fn,activeParameter}=help,copy=AUTHORING_COPY[locale];
  const dom=createEl(doc,'div','rhm-function-signature'),code=createEl(doc,'code');
  dom.setAttribute('role','status');
  code.append(`${fn.name}(`);
  fn.parameters.forEach((p,i)=>{if(i)code.append(', ');code.append(createEl(doc,i===activeParameter?'strong':'span',undefined,`${p.name}: ${p.kind}`));});
  code.append(`): ${fn.result}`);
  const notes=[`${copy.hostFunction} · v${fn.version}`,...(activeParameter!==null?[copy.parameter(activeParameter+1,fn.parameters.length)]:[]),...(fn.dependencies.length?[`${copy.captures}: ${fn.dependencies.join(', ')}`]:[])];
  dom.append(code,createEl(doc,'div',undefined,notes.join(' · ')));
  return dom;
}

// Skip a full authoring parse for ordinary prose during automatic completion.
function nearAuthoringSyntax(text:string):boolean{
  if(text.lastIndexOf('{{')>text.lastIndexOf('}}'))return true;
  const tag=text.lastIndexOf('<');if(tag<0)return false;
  let quote='';
  for(const ch of text.slice(tag+1)){
    if(quote){if(ch===quote)quote='';}
    else if(ch==='"'||ch==="'")quote=ch;
    else if(ch==='>')return false;
  }
  return true;
}

function componentHelp(doc:Document,tag:LocalTagAuthoring,locale:EditorLocale):HTMLElement{
  const copy=AUTHORING_COPY[locale],dom=createEl(doc,'div','rhm-component-hover'),header=createEl(doc,'header');
  const heading=createEl(doc,'div','rhm-component-hover-title');heading.append(createEl(doc,'code',undefined,`<${tag.name}>`));
  if(tag.title!==tag.name)heading.append(createEl(doc,'strong',undefined,tag.title));
  header.append(heading);if(tag.description)header.append(createEl(doc,'p',undefined,tag.description));dom.append(header);
  const props=Object.values(tag.props);
  for(const required of [true,false]){
    const entries=props.filter(p=>p.required===required);if(!entries.length)continue;
    const section=createEl(doc,'section',required?'rhm-required-attributes':undefined),list=createEl(doc,'dl');
    for(const prop of entries){
      const row=createEl(doc,'div','rhm-component-hover-attribute'),term=createEl(doc,'dt');term.append(createEl(doc,'code',undefined,prop.name));
      const parts=[prop.values?.join(' | ')||copy.typeNames[prop.kind]||prop.kind,
        ...(prop.defaultValue!==undefined?[copy.attributeDefault(JSON.stringify(prop.defaultValue))]:[]),
        ...(prop.dynamic?[copy.dynamicAttribute]:[])];
      const detail=createEl(doc,'dd',undefined,parts.join(' · '));
      if(prop.description)detail.append(createEl(doc,'div',undefined,prop.description));
      row.append(term,detail);list.append(row);
    }
    section.append(createEl(doc,'h4',undefined,required?copy.requiredAttributes:copy.optionalAttributes),list);
    dom.append(section);
  }
  return dom;
}

export function createSourceAssistance(options:AssistanceOptions){
  const {compileOptions,locale,coordinates,analysis}=options,copy=AUTHORING_COPY[locale];
  const requiredAttributes:CompletionSection={name:copy.requiredAttributes,rank:0},optionalAttributes:CompletionSection={name:copy.optionalAttributes,rank:1};
  let lookup:ReturnType<typeof createLocalAuthoringLookup>|undefined,currentTheme:string|undefined,generation=0;
  const query=createCompletionQuery(options.createCompletionWorker);
  const cancel=()=>{generation++;query.cancel();},reset=()=>{generation++;query.destroy();};
  const components=(theme?:string)=>!lookup||theme!==currentTheme?(currentTheme=theme,lookup=createLocalAuthoringLookup(compileOptions,locale,theme)):lookup;

  function suggestions(state:EditorState,pos:number,explicit:boolean,scope?:QueryScope):CompletionResult|null|Promise<CompletionResult|null>{
    if(state.readOnly||state.selection.ranges.length!==1||!state.selection.main.empty)return null;
    const model=coordinates(state),requestGeneration=generation,offset=model.toSource(pos),{source}=model;
    const current=(view:EditorView)=>generation===requestGeneration&&coordinates(view.state)===model;
    const stale=()=>generation!==requestGeneration||scope?.aborted;
    const line=state.doc.lineAt(pos),shorthand=pos===line.to&&/^([ \t]*)([a-z][a-z0-9-]{1,})$/.exec(line.text);
    const regular=():CompletionResult|null|Promise<CompletionResult|null>=>{
      if(!explicit&&!nearAuthoringSyntax(source.slice(Math.max(0,offset-512),offset)))return null;
      return mapAsync(query.run(source,offset,compileOptions,scope),all=>{
        if(stale())return null;
        const items=all.filter(i=>isSourceRange(source,i.range)&&i.range.start<=offset&&i.range.end>=offset&&i.insertText!==source.slice(i.range.start,offset));
        if(!items.length)return null;
        return{from:model.toView(items[0].range.start),options:items.map(item=>{
          const c:Completion={label:item.label,detail:item.kind==='function'?item.detail:copy.kinds[item.kind],apply:applyText(item.insertText,model.text.slice(pos,model.toView(item.range.end)),current,item.cursorOffset)};
          if(item.kind==='attribute'){
            // Macro parameters and output bindings have no schema kind.
            if(item.detail==='required'||item.detail==='optional output')c.section=item.detail==='required'?requiredAttributes:optionalAttributes;
            else{const m=/^([a-z-]+)(, required)?$/.exec(item.detail??'');if(m){c.section=m[2]?requiredAttributes:optionalAttributes;c.detail=copy.typeNames[m[1]]??m[1];}}
          }
          return c;
        })};
      });
    };
    if(shorthand){
      const [,indent,prefix]=shorthand,tags=components().tags.filter(tag=>tag.insertText&&tag.name.startsWith(prefix));
      if(tags.length){
        const from=line.from+indent.length,rawFrom=model.toSource(from);
        // Probe with '<' so the engine enforces code/comment/math/raw exclusions.
        return mapAsync(query.run(source.slice(0,rawFrom)+'<'+source.slice(rawFrom),offset+1,compileOptions,scope),items=>{
          if(stale())return null;
          const names=new Set(items.filter(i=>i.kind==='tag').map(i=>i.label));
          const completions=tags.filter(t=>names.has(t.name)).map(t=>({label:t.name,detail:t.title===t.name?undefined:t.title,apply:applyText(t.insertText.replace(/\n/g,`\n${indent}`),'',current)}));
          return completions.length?{from,options:completions}:regular();
        });
      }
    }
    return regular();
  }

  const source:CompletionSource=context=>{
    if(context.view?.compositionStarted)return null;
    const result=suggestions(context.state,context.pos,context.explicit,context);
    if(result instanceof Promise)context.addEventListener('abort',()=>query.cancel(context),{onDocChange:true});
    return result;
  };
  const completion=autocompletion({override:[source],filterStrict:true,icons:false,interactionDelay:0,defaultKeymap:false,tooltipClass:()=>'rhm-source-completions'});
  const completionKeys=Prec.highest(keymap.of(completionKeymap.filter(b=>b.key!=='Enter')));
  const dismissSignature=StateEffect.define<null>();

  // Reuse the Worker index; caret moves must not recompile or re-parse.
  const signature=StateField.define<Tooltip|null>({
    create:()=>null,
    update(previous,tr){
      if(tr.docChanged||tr.effects.some(e=>e.is(dismissSignature)))return null;
      if(!tr.selection&&!tr.effects.some(e=>e.is(options.analysisChanged)))return previous;
      if(tr.newSelection.ranges.length!==1||!tr.newSelection.main.empty)return null;
      const model=coordinates(tr.startState),current=analysis(model.source);if(!current?.functions)return null;
      const pos=tr.newSelection.main.head,help=localSignatureAt(current,model.toSource(pos));
      return help?{pos,above:true,create:view=>({dom:signatureHelp(view.dom.ownerDocument,help,locale)})}:null;
    },
    provide:field=>showTooltip.from(field),
  });

  function tagAt(state:EditorState,pos:number,side:-1|1){
    const model=coordinates(state),offset=model.toSource(pos),current=analysis(model.source);
    const token=current?.tokens.find(({kind,range})=>kind==='tag'&&(range.start<offset||(range.start===offset&&side>0))&&(offset<range.end||(offset===range.end&&side<0)));
    const tag=token&&components(current?.theme).tag(model.source.slice(token.range.start,token.range.end).toLowerCase());
    return tag&&token?{tag,pos:model.toView(token.range.start),end:model.toView(token.range.end)}:null;
  }

  const hover=hoverTooltip((view,pos,side)=>{
    const target=tagAt(view.state,pos,side);
    return target?{pos:target.pos,end:target.end,above:true,create:()=>({dom:componentHelp(view.dom.ownerDocument,target.tag,locale)})}:null;
  },{hideOnChange:true});

  return{
    extension:[completion,completionKeys,hover,signature],cancel,reset,destroy:reset,
    accept(view:EditorView){
      if(view.compositionStarted||view.state.readOnly)return false;
      if(acceptCompletion(view))return true;
      if(completionStatus(view.state)!=='pending'||coordinates(view.state).source.length>=completionWorkerThreshold-1)return false;
      // Accept an unambiguous match even if Tab arrives before the popup draws.
      const pos=view.state.selection.main.head,result=suggestions(view.state,pos,false);
      if(!result||result instanceof Promise||result.options.length!==1)return false;
      const [match]=result.options;if(typeof match.apply!=='function')return false;
      match.apply(view,match,result.from,pos);return true;
    },
    showHelp(view:EditorView){
      const pos=view.state.selection.main.head,side=tagAt(view.state,pos,1)?1:tagAt(view.state,pos,-1)?-1:null;
      if(side===null)return false;
      activateHover(view,pos,side,{tooltip:hover,until:tr=>tr.docChanged||!!tr.selection});return true;
    },
    dismissHelp(view:EditorView){
      if(view.state.field(signature,false)){view.dispatch({effects:dismissSignature.of(null)});return true;}
      if(!view.state.field(hover.active,false)?.length)return false;
      view.dispatch({effects:closeHoverTooltip(hover)});return true;
    },
  };
}
