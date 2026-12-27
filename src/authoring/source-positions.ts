/** Index LF offsets on demand; labels use original-source UTF-16 units. */
export class SourcePositionIndex {
  private readonly starts=[0];
  private nextLF:number|undefined;
  constructor(private readonly source:string){}
  position(offset:number):{line:number;column:number}{
    const at=Math.max(0,Math.min(this.source.length,Number.isFinite(offset)?Math.floor(offset):0));
    // Most edits render no locations while fresh analysis is pending. Only index
    // as far as the furthest displayed location; cache the next LF for later calls.
    if(at>this.starts[this.starts.length-1]){
      let next=this.nextLF??this.source.indexOf('\n');
      while(next!==-1&&next<at){this.starts.push(next+1);next=this.source.indexOf('\n',next+1);}
      this.nextLF=next;
    }
    let low=0,high=this.starts.length;
    while(low+1<high){const middle=(low+high)>>>1;if(this.starts[middle]<=at)low=middle;else high=middle;}
    return{line:low+1,column:at-this.starts[low]+1};
  }
}
