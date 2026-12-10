// Only one key-store transaction may be active in this single-account browser client.
// Baileys serializes signal transactions; keep their context until the promise settles.
export class AsyncLocalStorage {
  value=undefined;
  getStore(){return this.value;}
  run(value,callback,...args){
    const previous=this.value;
    this.value=value;
    const restore=()=>{if(this.value===value)this.value=previous;};
    try {
      const result=callback(...args);
      if(result?.then)return result.finally(restore);
      restore();return result;
    }catch(error){restore();throw error;}
  }
  enterWith(value){this.value=value;}
  disable(){this.value=undefined;}
}
