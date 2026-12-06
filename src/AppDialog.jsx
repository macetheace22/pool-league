import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

const AppDialogContext = createContext(null);
export function useAppDialog() {
  const context = useContext(AppDialogContext);
  if (!context) throw new Error("useAppDialog must be used inside AppDialogProvider");
  return context;
}

const styles = `
.app-dialog-backdrop{position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(0,0,0,.78);box-sizing:border-box}
.app-dialog{width:100%;max-width:420px;max-height:86dvh;overflow:auto;padding:19px;background:#1C1C1C;border:1.5px solid #343434;border-radius:14px;box-shadow:0 18px 60px rgba(0,0,0,.6);color:#FFF;font-family:'Archivo',sans-serif;box-sizing:border-box}
.app-dialog__title{font-family:'Archivo Black','Archivo',sans-serif;font-size:16px;line-height:1.3;margin:0 0 10px;color:#FFF}
.app-dialog__message{font-size:12.5px;line-height:1.55;color:#C4C4C4;white-space:pre-wrap;overflow-wrap:anywhere}
.app-dialog__field{display:block;width:100%;min-height:42px;margin-top:14px;padding:10px 11px;border:1.5px solid #454545;border-radius:9px;background:#111;color:#FFF;font:13px 'Archivo',sans-serif;box-sizing:border-box;resize:vertical}
.app-dialog__field:focus{outline:2px solid #5FCF9E;outline-offset:1px;border-color:#5FCF9E}
.app-dialog__actions{display:flex;justify-content:flex-end;gap:9px;margin-top:19px}
.app-dialog__button{min-height:40px;min-width:94px;padding:0 15px;border-radius:9px;font:700 13px 'Archivo',sans-serif;cursor:pointer}
.app-dialog__button--cancel{background:#202020;color:#E0E0E0;border:1.5px solid #454545}
.app-dialog__button--ok{background:#5FCF9E;color:#0B1F16;border:1px solid #5FCF9E}.app-dialog__button--destructive{background:#B94141;color:#FFF;border:1px solid #D65B5B}
.app-dialog__button:focus-visible{outline:2px solid #A7F3D0;outline-offset:2px}
`;

export function AppDialogProvider({ children }) {
  const [dialog,setDialog]=useState(null);
  const [value,setValue]=useState("");
  const queue=useRef([]);
  const resolver=useRef(null);
  const primary=useRef(null);
  const previousFocus=useRef(null);
  const open=useCallback(config=>new Promise(resolve=>{
    const request={config,resolve};
    if(resolver.current){queue.current.push(request);return;}
    resolver.current=resolve; setValue(config.defaultValue??""); setDialog(config);
  }),[]);
  const close=useCallback(result=>{
    const resolve=resolver.current; resolver.current=null; setDialog(null); resolve?.(result);
    const next=queue.current.shift();
    if(next){resolver.current=next.resolve;setValue(next.config.defaultValue??"");setDialog(next.config);}
  },[]);
  const showAlert=useCallback((message,options={})=>open({type:"alert",title:options.title??"Notice",message:String(message??""),confirmLabel:options.confirmLabel??"OK"}),[open]);
  const showConfirm=useCallback((message,options={})=>open({type:"confirm",title:options.title??"Please Confirm",message:String(message??""),confirmLabel:options.confirmLabel??"Confirm",cancelLabel:options.cancelLabel??"Cancel",destructive:!!options.destructive}),[open]);
  const showPrompt=useCallback((message,options={})=>open({type:"prompt",title:options.title??"Add a Note",message:String(message??""),defaultValue:options.defaultValue??"",placeholder:options.placeholder??"",multiline:!!options.multiline,confirmLabel:options.confirmLabel??"Save",cancelLabel:options.cancelLabel??"Cancel"}),[open]);
  useEffect(()=>{
    if(!dialog)return;
    previousFocus.current=document.activeElement;
    primary.current?.focus();
    const key=e=>{
      if(e.key==="Escape"){e.preventDefault();close(dialog.type==="alert"?undefined:dialog.type==="prompt"?null:false);return;}
      if(e.key==="Tab"){
        const panel=document.querySelector(".app-dialog");
        const focusable=panel?.querySelectorAll("button:not([disabled]),input:not([disabled]),textarea:not([disabled])");
        if(!focusable?.length)return;
        const first=focusable[0],last=focusable[focusable.length-1];
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
      }
    };
    document.addEventListener("keydown",key);
    return()=>{
      document.removeEventListener("keydown",key);
      if(previousFocus.current?.isConnected)previousFocus.current.focus();
    };
  },[dialog,close]);
  return <AppDialogContext.Provider value={{showAlert,showConfirm,showPrompt}}>
    {children}
    {dialog&&<><style>{styles}</style><div className="app-dialog-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)close(dialog.type==="alert"?undefined:dialog.type==="prompt"?null:false);}}>
      <section className="app-dialog" role={dialog.type==="alert"?"alertdialog":"dialog"} aria-modal="true" aria-labelledby="app-dialog-title" aria-describedby="app-dialog-message">
        <h2 className="app-dialog__title" id="app-dialog-title">{dialog.title}</h2>
        <div className="app-dialog__message" id="app-dialog-message">{dialog.message}</div>
        {dialog.type==="prompt"&&(dialog.multiline?<textarea ref={primary} className="app-dialog__field" rows={4} value={value} placeholder={dialog.placeholder} onChange={e=>setValue(e.target.value)}/>:<input ref={primary} className="app-dialog__field" value={value} placeholder={dialog.placeholder} onChange={e=>setValue(e.target.value)} onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();close(value);}}}/>)}
        <div className="app-dialog__actions">
          {dialog.type!=="alert"&&<button type="button" className="app-dialog__button app-dialog__button--cancel" onClick={()=>close(dialog.type==="prompt"?null:false)}>{dialog.cancelLabel}</button>}
          <button ref={dialog.type==="prompt"?undefined:primary} type="button" className={"app-dialog__button "+(dialog.destructive?"app-dialog__button--destructive":"app-dialog__button--ok")} onClick={()=>close(dialog.type==="prompt"?value:dialog.type==="confirm"?true:undefined)}>{dialog.confirmLabel}</button>
        </div>
      </section>
    </div></>}
  </AppDialogContext.Provider>;
}
