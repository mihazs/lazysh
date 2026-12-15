type ReplyState='unobserved'|'pending'|'unavailable'|'refused'|'invalid';
type ReportSummary={rows:number;fixtureReport:'missing'|'duplicate'|'different-pane'|'different-server'|'matching';eligiblePaneMatches:number};
type BindingObservation={reports:ReplyState|ReportSummary;destination:ReplyState|'matching'|'different'|{refused:string};inFlight:{reports:boolean;destination:boolean}};
type WebFetch=(resource:RequestInfo|URL,init?:RequestInit)=>Promise<Response>;
type ObserverWindow=Omit<Window,'fetch'> & {fetch:WebFetch;ownedBindingObservation?:{result:BindingObservation;stop:()=>void}};

/** Runs inside the private WebView. Keeps counts and comparisons only, leaving the native promises untouched. */
export function watchNativeBinding(expectedSession:string,expectedPane:string,expectedAgent:string) {
  const host=window as ObserverWindow;
  const bridge=Reflect.get(host,'__TAURI_INTERNALS__');
  if(typeof bridge?.convertFileSrc!=='function')return false;
  const reportsUrl=bridge.convertFileSrc('agent_snapshot','ipc');
  const targetUrl=bridge.convertFileSrc('tmux_chat','ipc');
  const original=host.fetch;
  const result:BindingObservation={reports:'unobserved',destination:'unobserved',inFlight:{reports:false,destination:false}};
  const requests={reports:0,destination:0};
  host.ownedBindingObservation?.stop();

  function kindOf(resource:RequestInfo|URL,init?:RequestInit) {
    if(resource===reportsUrl)return 'reports';
    if(resource!==targetUrl || typeof init?.body!=='string' || init.body.length>1024)return;
    try {if(JSON.parse(init.body)?.action?.kind==='snapshot')return 'destination';}
    catch {/* Ignore an unreadable request without changing it. */}
  }

  const observe:WebFetch=(resource,init)=>{
    const pending=original.call(host,resource,init);
    const kind=kindOf(resource,init);
    if(!kind)return pending;
    const request=++requests[kind];
    if(result[kind]==='unobserved')result[kind]='pending';
    result.inFlight[kind]=true;
    const setState=(state:ReplyState)=>{
      if(request===requests[kind]) {
        result[kind]=state;
        result.inFlight[kind]=false;
      }
    };
    void pending.then(async response=>{
      if(request!==requests[kind])return;
      const outcome=response.headers.get('Tauri-Response');
      if(outcome==='error' && kind==='destination') {
        const error=await response.clone().json().catch(()=>null);
        if(request!==requests.destination)return;
        const known=['tmux_unavailable','tmux_protocol','tmux_stale','tmux_chat_stale','tmux_chat_invalid','tmux_chat_busy','tmux_pane_gone'];
        const refused=error==='App access is locked or this operation belongs to an earlier unlock'?'access-changed'
          : known.includes(error?.kind)?error.kind:'other';
        result.destination={refused};
        result.inFlight.destination=false;
        return;
      }
      if(outcome!=='ok')return setState(outcome==='error'?'refused':'invalid');
      const value=await response.clone().json();
      if(request!==requests[kind])return;
      result.inFlight[kind]=false;
      if(kind==='destination') {
        const pane=value?.destination?.paneId;
        result.destination=value?.kind==='destination' && typeof pane==='string' && /^%\d{1,31}$/.test(pane)
          ? pane===expectedPane?'matching':'different'
          : 'invalid';
        return;
      }
      if(value?.schemaVersion!==1 || !Array.isArray(value.sessions) || value.sessions.length>100)return setState('invalid');
      const rows=value.sessions as {agent?:unknown;sessionId?:unknown;paneId?:unknown;paneServer?:unknown}[];
      const fixtures=rows.filter(row=>row?.agent===expectedAgent && row.sessionId===expectedSession);
      const sameServer=(row:{paneServer?:unknown})=>row.paneServer===undefined || row.paneServer==='tmux:default';
      const fixture=fixtures[0];
      const fixtureReport=fixtures.length>1?'duplicate'
        : !fixture?'missing'
        : fixture.paneId!==expectedPane?'different-pane'
        : !sameServer(fixture)?'different-server':'matching';
      result.reports={
        rows:rows.length,
        fixtureReport,
        eligiblePaneMatches:rows.filter(row=>row?.paneId===expectedPane && sameServer(row)).length,
      };
    },()=>setState('unavailable')).catch(()=>setState('invalid'));
    return pending;
  };
  host.fetch=observe;
  host.ownedBindingObservation={result,stop:()=>{
    if(host.fetch===observe)host.fetch=original;
    requests.reports++;
    requests.destination++;
    delete host.ownedBindingObservation;
  }};
  return true;
}

/** Runs inside the private WebView. Restores fetch on both success and failure. */
export function finishNativeBinding() {
  const observer=(window as ObserverWindow).ownedBindingObservation;
  observer?.stop();
  return observer?.result;
}
