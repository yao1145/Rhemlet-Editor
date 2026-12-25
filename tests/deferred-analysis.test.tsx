/** @vitest-environment jsdom */
import {act,createRef} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {ReactiveMarkdownCodeEditor, type ReactiveMarkdownCodeEditorHandle} from '../src/codemirror';

const gate=vi.hoisted(()=>{
  let open!:()=>void;
  const wait=new Promise<void>(resolve=>{open=resolve;});
  const started=vi.fn(),schedule=vi.fn(),dispose=vi.fn();
  return {open,wait,started,schedule,dispose,create:vi.fn(()=>({schedule,dispose,cancel:vi.fn()}))};
});
vi.mock('../src/codemirror/analysis-loader',()=>({
  loadPrivateAnalysis:()=>{gate.started();return gate.wait.then(()=>({createPrivateAnalysis:gate.create}));},
}));
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
Range.prototype.getClientRects=()=>[] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect=()=>new DOMRect();

it('edits before analysis loads and dispatches only the live source for the surviving owner',async()=>{
  const host=document.createElement('div');
  document.body.append(host);
  const root=createRoot(host),ref=createRef<ReactiveMarkdownCodeEditorHandle>();
  let source='alpha';
  const render=(key:string,shared?:boolean)=>act(async()=>{
    root.render(<ReactiveMarkdownCodeEditor ref={ref} onChange={v=>{source=v;}} value={source}
      toolbar={false} documentKey={key} analysis={shared?null:undefined}/>);
  });
  try{
    await render('A',true);
    expect(gate.started).not.toHaveBeenCalled();
    await render('A');
    await vi.waitFor(()=>expect(gate.started).toHaveBeenCalledOnce());
    act(()=>{ref.current!.focus({start:5,end:5});ref.current!.insertText('!');});
    expect(source).toBe('alpha!');
    expect(ref.current!.getSelection()).toEqual({start:6,end:6});
    // Retire A while its import is pending. B must not inherit A's revision.
    await render('A',true);
    source='Beta';await render('B');
    act(()=>{ref.current!.focus({start:4,end:4});ref.current!.insertText('2');});
    expect(gate.create).not.toHaveBeenCalled();
    await act(async()=>{gate.open();await gate.wait;});
    await vi.waitFor(()=>expect(gate.schedule).toHaveBeenCalledTimes(1));
    expect(gate.create).toHaveBeenCalledOnce();
    expect(gate.schedule.mock.calls[0]).toEqual(['Beta2',undefined]);
    await render('B',true);
    expect(gate.dispose).toHaveBeenCalledOnce();
  }finally{gate.open();act(()=>root.unmount());host.remove();}
});
