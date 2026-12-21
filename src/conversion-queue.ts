// Keep one encoder active per process. Bot requests get a turn ahead of
// background previews, with a regular request after at most two bot requests.
export class ConversionQueue {
  private active=false
  private priorityStreak=0
  private waiting:Array<{priority:boolean,resolve:(release:()=>void)=>void}>=[]
  acquire(priority=false):Promise<()=>void>{
    return new Promise(resolve=>{
      this.waiting.push({priority,resolve})
      this.dispatch()
    })
  }
  private dispatch(){
    if(this.active||!this.waiting.length)return
    const high=this.waiting.findIndex(item=>item.priority)
    const normal=this.waiting.findIndex(item=>!item.priority)
    const takeHigh=high>=0&&(normal<0||this.priorityStreak<2)
    const [next]=this.waiting.splice(takeHigh?high:normal,1)
    this.priorityStreak=takeHigh?this.priorityStreak+1:0
    this.active=true
    let released=false
    next.resolve(()=>{
      if(released)return
      released=true
      this.active=false
      this.dispatch()
    })
  }
}
