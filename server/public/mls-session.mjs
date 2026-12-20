// Invisible MLS transport for the ORIGINAL PictoRust stage.
// Do not create or modify HTML, sprites, keyboard hitboxes or message cards here.
// All long-term private keys live in endpoint-owned OpenMLS WASM memory.
// Invitation secrets travel in URL fragments (not HTTP paths), and are wiped
// from the location bar immediately after opening the invitation.
const encoder=new TextEncoder();
const decoder=new TextDecoder("utf-8",{fatal:true});
const MAX_WIRE=16384;
const hex=b=>Array.from(b,v=>v.toString(16).padStart(2,"0")).join("");
const toBase64=b=>btoa(String.fromCharCode(...b));
const fromBase64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const fromHex=s=>Uint8Array.from(s.match(/../g),v=>parseInt(v,16));
const validHex=(s,n)=>typeof s==="string"&&new RegExp("^[0-9a-f]{"+n+"}$").test(s);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let wasmReady;
async function loadWasm(){
  if(!wasmReady)wasmReady=import("/mls/pkg/pictorust_mls_web.js").then(async m=>{
    await m.default();
    return m.BrowserMlsClient;
  });
  return wasmReady;
}
function decodeInvite(hash){
  const raw=String(hash||"").replace(/^#/,"");
  const params=new URLSearchParams(raw);
  if(params.get("pictorust")!=="mls1")return null;
  const invite={
    room:params.get("room"),secret:params.get("invite"),
    owner:params.get("owner"),letter:params.get("letter")
  };
  if(!validHex(invite.room,32)||!validHex(invite.secret,64)||
     !validHex(invite.owner,64)||! /^[A-E]$/.test(invite.letter||"")){
    throw Error("Ungültiger PictoRust-Einladungslink");
  }
  return invite;
}
export function consumeMlsLink(){
  const link=decodeInvite(location.hash);
  if(link)history.replaceState(null,"",location.pathname+location.search);
  return link;
}
// Both browsers derive the comparison code from the exact public package
// and invitation context. The guest reads it over a separate trusted channel.
async function comparisonCode(room,owner,id,keyPackage){
  const payload=encoder.encode(JSON.stringify(["PictoRust 1",room,owner,id,keyPackage]));
  const hash=await crypto.subtle.digest("SHA-256",payload);
  return String(new DataView(hash).getUint32(0)%100000000).padStart(8,"0");
}

// Each drawing point is three bytes: start flag, pen size and upper x
// bits in the first byte, followed by low x and y. Cap before allocation.
function packDrawing(data){
  if(!data.strokes.length)return data;
  const bytes=[];
  for(const [i,stroke] of data.strokes.entries()){
    const pen=[1,2.5,5].indexOf(data.widths[i]);
    for(const [j,[x,y]] of stroke.entries()){
      bytes.push((j===0?128:0)|(data.colors?.[i]?16:0)|(pen<<2)|(x>>8),x&255,y);
    }
  }
  const {strokes,widths,colors,...rest}=data;
  return {...rest,ink:toBase64(Uint8Array.from(bytes))};
}
function unpackDrawing(data){
  if(data.ink===undefined)return data;
  if(typeof data.ink!=="string"||data.ink.length>4800)throw Error("Ungültige Zeichnung");
  const bytes=fromBase64(data.ink);
  const strokes=[],widths=[],colors=[];
  if(bytes.length%3)throw Error("Unvollständige Zeichnung");
  for(let i=0;i<bytes.length;i+=3){
    const flags=bytes[i],pen=[1,2.5,5][(flags>>2)&3];
    if(flags&128){strokes.push([]);widths.push(pen);colors.push(!!(flags&16));}
    if((flags&96)||!pen||!strokes.length||pen!==widths.at(-1))throw Error("Ungültiger Stift");
    strokes.at(-1).push([((flags&3)<<8)|bytes[i+1],bytes[i+2]]);
  }
  return {...data,strokes,widths,colors};
}
export function createMlsSession({name,room,token,onMessage,onStatus,onDisconnect,onReady,onCode,onRequests,onMembers,onRecover}) {
  let client=null,ws=null,owner=false,joinSecret=null,ownerKey=null,
      pendingPoll=null,closed=false,receiveQueue=Promise.resolve(),
      joinInvite=null,memberToken=null,linkDeadline=0,rejoinAttempts=0,rejoining=false;
  const approved=new Map(),denied=new Set(),evictions=new Map();
  let pending=[];
  function refreshMembers(){
    if(!closed&&owner)onMembers(client.members().filter(m=>m.leaf!==0));
  }
  const sent=new Set(),processed=new Set();
  const status=s=>onStatus?.(s);
  const auth=()=>({Authorization:"Bearer "+token()});
  const post=async(url,payload,headers={})=>{
    const response=await fetch(url,{method:"POST",cache:"no-store",
      headers:{"Content-Type":"application/json",...headers},
      body:JSON.stringify(payload)});
    if(response.status===403&&url.startsWith("/mls/join/result/"))throw Error("Anfrage abgelehnt oder abgelaufen");
    if(response.status===403&&url.startsWith("/mls/join/request/"))
      throw Error("Beitritt abgelehnt. Bitte aktuellen Link anfordern.");
    if(!response.ok)throw Error("MLS Server "+response.status);
    return response;
  };
  function fail(text){
    if(closed)return;
    status(text);
    client?.mark_transport_interrupted();
    closed=true;
    if(pendingPoll)clearInterval(pendingPoll);
    ws?.close();
    client?.dispose();client=null;joinSecret=null;joinInvite=null;memberToken=null;
    onDisconnect?.();
    // Preserve the specific verified-transport failure instead of replacing it
    // immediately with a generic "disconnected" message.
    status(text);
  }
  async function connect(capability){
    if(ws)throw Error("Bereits verbunden");
    const id=room();
    if(!validHex(id,32)||!validHex(capability,64))throw Error("Raumzugang ungültig");
    await new Promise((resolve,reject)=>{
      const socket=new WebSocket((location.protocol==="https:"?"wss://":"ws://")+location.host+"/ws/"+id,
        ["picto.v1","auth."+capability]);
      ws=socket;socket.binaryType="arraybuffer";let opened=false;
      socket.onopen=()=>{opened=true;resolve();};
      socket.onerror=()=>{if(!opened)reject(Error("Verbindung verweigert"));};
      socket.onclose=()=>{
        if(!opened){reject(Error("Verbindung unterbrochen"));return;}
        if(closed)return;
        // Never reuse a potentially stale MLS epoch after a transport gap.
        // Only a guest with its previously issued member bearer may request a
        // bounded replacement, verified by the owner and the Rust relay.
        if(!owner && joinInvite && memberToken && !rejoining && rejoinAttempts<3){
          rejoinAttempts++;
          rejoining=true;
          client?.mark_transport_interrupted();
          onRecover();
          status("MLS-Verbindung verloren · neuer sicherer Gruppenbeitritt …");
          const previous=memberToken,invite=joinInvite;
          ws=null;
          client?.dispose();client=null;
          sent.clear();processed.clear();receiveQueue=Promise.resolve();
          (async()=>{
            await sleep(700*rejoinAttempts);
            if(closed)return;
            await joinWithInvite(invite,previous);
            if(closed)return;
            rejoining=false;
            status("MLS wiederverbunden · neue Schlüssel bestätigt");
          })().catch(e=>fail("Sichere Wiederverbindung fehlgeschlagen: "+(e?.message||String(e))));
          return;
        }
        fail("Verbindung beendet. Neue sichere Einladung erforderlich.");
      };
      socket.onmessage=event=>{
        if(!(event.data instanceof ArrayBuffer))return fail("Ungültige Transportdaten");
        receiveQueue=receiveQueue.then(()=>{
          if(closed||socket!==ws||!client||!client.synchronized())return;
          const bytes=new Uint8Array(event.data);
          if(bytes.length>MAX_WIRE||bytes.length<3||bytes[0]!==3||
             ![1,2].includes(bytes[1]))throw Error("Ungültiger MLS-Rahmen");
          const signature=toBase64(bytes);
          if(sent.delete(signature))return;
          if(processed.has(signature))throw Error("Wiederholter MLS-Rahmen");
          if(processed.size>1000)processed.clear();
          processed.add(signature);
          const message=client.process(bytes);
          if(message.kind==="application"){
            const data=unpackDrawing(JSON.parse(decoder.decode(message.payload)));
            onMessage?.(data);
          }else if(message.kind==="removed"){
            throw Error("Aus MLS-Gruppe entfernt");
          }
        }).catch(e=>fail("MLS-Sicherheitsprüfung fehlgeschlagen: "+(e?.message||String(e))));
      };
    });
    if(!closed)onReady?.();
  }
  function transmit(bytes){
    if(closed||ws?.readyState!==WebSocket.OPEN||!client?.synchronized())
      throw Error("MLS-Sitzung nicht verbunden");
    if(bytes.length<3||bytes.length>MAX_WIRE||bytes[0]!==3)
      throw Error("MLS-Nachricht ungültig");
    sent.add(toBase64(bytes));
    ws.send(bytes);
  }
  async function handlePending(){
    if(closed||!owner||!client?.synchronized()||!ws||pendingPoll===-1)return;
    // Serialize changes: a second owner Commit must never overtake the first.
    if(handlePending.busy)return;
    handlePending.busy=true;
    try{
      for(const [leaf,key] of evictions){
        evictions.delete(leaf);
        if(!client.members().some(m=>m.leaf===leaf&&m.signatureKeyHex===key))continue;
        await post("/mls/evict/"+room()+"/"+leaf,{},auth());
        if(closed)return;
        transmit(client.remove_member(leaf));
        refreshMembers();
        status("Gerät entfernt");
      }
      const response=await fetch("/mls/join/pending/"+room(),{
        cache:"no-store",headers:auth()});
      if(!response.ok)throw Error("Einladungsabfrage "+response.status);
      const requests=await response.json();
      if(closed)return;
      pending=requests.filter(r=>r.previous_leaf===null);
      for(const id of approved.keys())if(!pending.some(r=>r.id===id))approved.delete(id);
      for(const id of denied)if(!pending.some(r=>r.id===id))denied.delete(id);
      onRequests(pending.filter(r=>!approved.has(r.id)&&!denied.has(r.id)).length);
      for(const request of requests){
        if(closed)break;
        if(request.previous_leaf===null){
          if(denied.delete(request.id)){
            await post("/mls/join/deny/"+room()+"/"+request.id,{},auth());
            continue;
          }
          if(approved.get(request.id)!==request.key_package)continue;
          approved.delete(request.id);
        }
        // The relay verified possession of the old member-only bearer,
        // so only that member may ask to replace its previous leaf.
        if(request.previous_leaf!==null){
          const oldLeaf=request.previous_leaf;
          if(!Number.isInteger(oldLeaf)||oldLeaf<=0)
            throw Error("Ungültige vorherige MLS-Mitgliedschaft");
          const removal=client.remove_member(oldLeaf);
          transmit(removal);
          const revoke=await fetch("/mls/revoke/"+room()+"/"+oldLeaf,{
            method:"POST",cache:"no-store",headers:auth()
          });
          if(!revoke.ok)throw Error("Altgerät konnte nicht widerrufen werden: "+revoke.status);
        }
        const previous=new Set(client.members().map(m=>m.signatureKeyHex));
        const [commit,welcome,tree]=client.add_member(fromBase64(request.key_package));
        const member=client.members().find(m=>!previous.has(m.signatureKeyHex));
        if(!member)throw Error("MLS-Identität nicht eindeutig");
        const result=await post("/mls/invite/"+room()+"/"+member.leaf,{},auth());
        const admission=await result.json();
        if(!validHex(admission.token,64))throw Error("Mitglied-Zugang ungültig");
        transmit(commit);
        await post("/mls/join/complete/"+room()+"/"+request.id,{
          welcome:toBase64(welcome),tree:toBase64(tree),token:admission.token
        },auth());
        refreshMembers();
      }
    }catch(e){fail("MLS-Gruppenverwaltung unterbrochen: "+(e?.message||String(e)));}
    finally{handlePending.busy=false;}
  }
  async function joinWithInvite(invite,previousToken=null){
      if(client||closed)throw Error("MLS-Sitzung bereits gestartet");
      if(previousToken && !validHex(previousToken,64))throw Error("Vorheriger Gerätezugang ungültig");
      const C=await loadWasm();
      if(closed)return;
      client=new C(name());
      const publicPackage=client.key_package();
      const req=await post("/mls/join/request/"+invite.room,{
        secret:invite.secret,key_package:toBase64(publicPackage),
        previous_token:previousToken
      });
      const {id}=await req.json();
      if(!validHex(id,32))throw Error("Ungültige Beitrittsbestätigung");
      if(closed)return;
      if(!previousToken){
        const code=await comparisonCode(invite.room,invite.owner,id,toBase64(publicPackage));
        if(closed)return;
        onCode(code);
      }
      status("Sicherer Beitritt wird vorbereitet …");
      const until=Date.now()+100000;
      let joined=null;
      while(Date.now()<until&&!closed){
        await sleep(450);
        if(closed)return;
        const r=await post("/mls/join/result/"+invite.room+"/"+id,{secret:invite.secret});
        if(r.status===202)continue;
        joined=await r.json();break;
      }
      if(closed)return;
      if(!joined)throw Error("Einladung abgelaufen. Gruppeninhaber muss online sein");
      if(!validHex(joined.token,64))throw Error("Ungültiger Mitgliederzugang");
      client.accept_welcome(fromBase64(joined.welcome),fromBase64(joined.tree));
      if(!client.members().some(m=>m.signatureKeyHex===invite.owner))
        throw Error("Signatur des Gruppenerstellers weicht vom Einladungslink ab");
      client.pin_owner(fromHex(invite.owner));
      await connect(joined.token);
      memberToken=joined.token;
      joinInvite=invite;
      status("MLS verschlüsselt · Gruppenbeitritt erfolgreich");
  }

  return {
    async startOwner(){
      if(client||closed)throw Error("MLS-Sitzung bereits gestartet");
      const C=await loadWasm();
      if(closed)return;
      client=new C(name());client.start_group();
      ownerKey=client.members()[0].signatureKeyHex;
      owner=true;
      await connect(token());
      if(closed)return;
      await this.rotateLink();
      if(closed)return;
      pendingPoll=setInterval(handlePending,700);
      status("MLS verschlüsselt · Einladung kann kopiert werden");
    },
    async approve(code){
      if(!owner||closed||!/^\d{8}$/.test(code))return false;
      const matches=[];
      for(const r of pending){
        if(await comparisonCode(room(),ownerKey,r.id,r.key_package)===code)matches.push(r);
      }
      if(closed||matches.length!==1||denied.has(matches[0].id))return false;
      const r=matches[0];
      if(!pending.some(p=>p.id===r.id&&p.key_package===r.key_package))return false;
      approved.set(r.id,r.key_package);
      return true;
    },
    denyAll(){
      for(const r of pending)if(!approved.has(r.id))denied.add(r.id);
    },
    evict(leaf,key){
      if(owner&&!closed&&leaf>0)evictions.set(leaf,key);
    },
    async rotateLink(){
      if(!owner||closed||ws?.readyState!==WebSocket.OPEN)throw Error("Nur für den Rauminhaber");
      const secret=crypto.getRandomValues(new Uint8Array(32));
      const next=hex(secret);secret.fill(0);
      joinSecret=null;
      const started=Date.now();
      await post("/mls/join/register/"+room(),{secret:next},auth());
      if(closed)return;
      joinSecret=next;
      linkDeadline=started+15*60*1000;
    },
    invitationUrl(letter){
      if(owner&&Date.now()>=linkDeadline)throw Error("Einladung abgelaufen. Bitte Link erneuern.");
      if(!owner||!joinSecret||closed||!ownerKey)throw Error("Erst mit eigenem Raum verbinden");
      const fragment=new URLSearchParams({
        pictorust:"mls1",room:room(),invite:joinSecret,owner:ownerKey,letter
      });
      return location.origin+location.pathname+"#"+fragment;
    },
    async join(invite){return joinWithInvite(invite);},
    send(data){
      const bytes=encoder.encode(JSON.stringify(packDrawing(data)));
      if(bytes.length>8000)throw Error("Text oder Zeichnung zu groß");
      transmit(client.send(bytes));
      onMessage?.(data);
    },
    active(){return !closed&&!!client?.synchronized()&&ws?.readyState===WebSocket.OPEN;},
    close(){
      if(pendingPoll)clearInterval(pendingPoll);
      closed=true;ws?.close();client?.dispose();client=null;joinSecret=null;
      joinInvite=null;memberToken=null;
      sent.clear();processed.clear();
    },
  };
}
