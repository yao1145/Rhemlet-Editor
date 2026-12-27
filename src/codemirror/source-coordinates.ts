import {clamp} from '../authoring/source-selection';
export {isSourceRange} from '../authoring/source-selection';
export interface SourceChange {from:number;to:number;insert:string}

export function spliceText(text:string,edits:readonly SourceChange[]):string{
  const pieces:string[]=[];let cursor=0;
  for(const edit of edits){pieces.push(text.slice(cursor,edit.from),edit.insert);cursor=edit.to;}
  pieces.push(text.slice(cursor));
  return pieces.join('');
}

/** CM6 uses LF internally; public ranges always address untouched raw source. */
export class SourceCoordinates {
  readonly text:string;
  readonly preferredLineBreak:string;
  /** Native CodeMirror history preserves the exact raw bytes for this model. */
  readonly isCanonicalLF:boolean;
  private readonly rawEnds:number[]=[];
  private readonly viewEnds:number[]=[];
  constructor(readonly source:string,preferredLineBreak?:string){
    const firstCR=source.indexOf('\r');
    this.isCanonicalLF=firstCR<0&&(preferredLineBreak??'\n')==='\n';
    if(firstCR<0){this.text=source;this.preferredLineBreak=preferredLineBreak??'\n';return;}
    const firstLF=preferredLineBreak===undefined?source.indexOf('\n'):-1;
    const firstEnd=firstCR+(source[firstCR+1]==='\n'?2:1);
    this.preferredLineBreak=preferredLineBreak??(firstLF>=0&&firstLF<firstCR?'\n':source.slice(firstCR,firstEnd));
    // Only CR/CRLF positions require rewriting; native search skips intervening prose.
    const parts:string[]=[];let cursor=0;
    for(let at=firstCR;at>=0;at=source.indexOf('\r',cursor)){
      const end=at+(source[at+1]==='\n'?2:1);
      parts.push(source.slice(cursor,at),'\n');cursor=end;
      if(end-at===2){this.rawEnds.push(end);this.viewEnds.push(end-this.rawEnds.length);}
    }
    parts.push(source.slice(cursor));this.text=parts.join('');
  }
  private before(ends:readonly number[],at:number):number{
    let low=0,high=ends.length;
    while(low<high){const mid=(low+high)>>>1;if(ends[mid]<=at)low=mid+1;else high=mid;}
    return low;
  }
  toView(offset:number):number{
    const at=clamp(Number.isFinite(offset)?Math.floor(offset):0,0,this.source.length);
    const count=this.before(this.rawEnds,at);
    return this.rawEnds[count]===at+1?this.viewEnds[count]-1:at-count;
  }
  toSource(offset:number):number{
    const at=clamp(Number.isFinite(offset)?Math.floor(offset):0,0,this.text.length);
    return at+this.before(this.viewEnds,at);
  }
  toSourceChanges(changes:readonly SourceChange[]):SourceChange[]{
    const ordered=changes.map(c=>({...c})).sort((a,b)=>a.from-b.from||a.to-b.to);
    const raw:SourceChange[]=[];let previous=0;
    for(const c of ordered){
      if(!Number.isSafeInteger(c.from)||!Number.isSafeInteger(c.to)||c.from<previous||c.to<c.from||c.to>this.text.length||typeof c.insert!=='string')throw new RangeError('Invalid or overlapping source change');
      raw.push({from:this.toSource(c.from),to:this.toSource(c.to),insert:c.insert.replace(/\r\n|\r|\n/g,this.preferredLineBreak)});previous=c.to;
    }
    return raw;
  }
  apply(changes:readonly SourceChange[]):{source:string;changes:SourceChange[]}{
    const raw=this.toSourceChanges(changes);
    return{source:spliceText(this.source,raw),changes:raw};
  }
}
