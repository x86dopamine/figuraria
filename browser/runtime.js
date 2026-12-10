// Node dependencies call unref() on timer handles. Keep browser cancellation semantics.
for(const method of ['setTimeout','setInterval']) {
  const native=globalThis[method].bind(globalThis);
  globalThis[method]=(...args)=>{
    const handle=Object(native(...args));
    handle.unref=handle.ref=handle.refresh=()=>handle;
    handle.hasRef=()=>true;
    return handle;
  };
}
