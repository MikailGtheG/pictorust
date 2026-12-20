import { importRoomKey, encryptPacket, decryptPacket, ReplayGuard } from "./crypto.mjs";
import { createSessionIdentity, signMessage, verifyMessage, parseTrustedFingerprints } from "./identity.mjs";
import { randomRoomId, sanitizeNickname, validateDraft } from "./session.mjs";
import { preparePictoRustPrint, chatLayout } from "./pictorust-export.mjs";
// @ts-ignore: The browser MLS adapter is served by Rust, not the TS build.
import { createMlsSession, consumeMlsLink } from "/mls/session.mjs";
"use strict";
const $=id=>document.getElementById(id);
const room=$("room"),token=$("token"),status=$("status"),messages=$("messages");
const localExportPages=document.getElementById("pixel-print");
const volatileMessages=[];
function clearLocalMessages(){messages.replaceChildren();localExportPages.replaceChildren();volatileMessages.length=0;lastReceivedData=null;}
const canvas=$("drawing"),ctx=canvas.getContext("2d"),encoder=new TextEncoder(),decoder=new TextDecoder("utf-8",{fatal:true});
let socket=null,strokes=[],current=null,roomKey=null,replayGuard=null,sessionIdentity=null,trustedPeers=null;
// Never offer the older experimental v2 transport on a public HTTPS origin.
// It remains available solely as an explicit localhost visual-regression mode.
const legacyMode=["localhost","127.0.0.1"].includes(location.hostname)
  && new URL(location.href).searchParams.get("legacy")==="1";
let mls=null;
const MAX_BYTES=16384,MAX_POINTS=1200;
let totalPoints=0;
let selectedPenWidth=2.5,erasing=false,rainbow=false,eraseFrom=null;
let noticeTimer,guestLink=null,starting=false;
const setStatus=t=>{
 status.textContent=t;
 if(legacyMode)return;
 clearTimeout(noticeTimer);
 $("notice").textContent=t;
 $("notice").hidden=false;
 noticeTimer=setTimeout(()=>$("notice").hidden=true,3600);
};
const stage=document.getElementById("picto");
const lobby=document.getElementById("lobby");
const screens=stage.querySelectorAll(".top-screen,.bottom-screen");
function showLobby(show){
 lobby.hidden=!show;
 for(const screen of screens)screen.inert=show;
}
showLobby(true);
const securityPanel=document.getElementById("security-panel");
document.body.classList.toggle("legacy",legacyMode);
securityPanel.hidden=!legacyMode;
securityPanel.open=legacyMode;
const board=document.getElementById("writing-board");
const layout=await chatLayout();
let lastDraft="";
function syncInkArea(){
 const text=$("text").value;
 if(text===lastDraft)return;
 lastDraft=text;
 board.style.setProperty("--text-rows",String(layout.rows(text)));
}
$("text").addEventListener("input",syncInkArea);
document.addEventListener("click",syncInkArea);
$("nickname").addEventListener("focus",()=>{if($("nickname").value==="Gast")$("nickname").select();});
let lastReceivedData=null;
let selectedRoomLetter="A";
for(const button of Array.from(document.querySelectorAll("[data-room-letter]"))){
 button.addEventListener("click",()=>{
  if(!legacyMode&&(starting||guestLink||mls))return;
  selectedRoomLetter=button.getAttribute("data-room-letter")||"A";
  document.getElementById("room-letter").setAttribute("src","/original/images/letter_room_"+selectedRoomLetter.toLowerCase()+".png");
  document.getElementById("room-letter").setAttribute("alt","Chat Room "+selectedRoomLetter);
  for(const item of Array.from(document.querySelectorAll("[data-room-letter]")))item.setAttribute("aria-pressed",String(item===button));
  if(!legacyMode)$("new-room").click();
 });
}
function setTool(which){
 erasing=which==="eraser";
 $("eraser-tool").setAttribute("aria-pressed",String(erasing));
 $("pen-tool").classList.toggle("rainbow",rainbow&&!erasing);
 board.classList.toggle("mode-text",which==="text");
 board.classList.toggle("mode-pen",which!=="text");
 document.getElementById("pen-tool").setAttribute("aria-pressed",String(which==="pen"));
 document.getElementById("text-tool").setAttribute("aria-pressed",String(which==="text"));
 $("text").inputMode=which==="text"?"text":"none";
 if(which==="text")$("text").focus({preventScroll:true});
 else $("text").blur();
}
$("pen-tool").addEventListener("click",()=>{
 rainbow=!legacyMode&&!erasing&&board.classList.contains("mode-pen")&&!rainbow;
 setTool("pen");
});
document.getElementById("text-tool").addEventListener("click",()=>setTool("text"));
$("eraser-tool").addEventListener("click",()=>{rainbow=false;setTool("eraser");});
document.getElementById("scroll-up").addEventListener("click",()=>messages.scrollBy({top:-96,behavior:"smooth"}));
document.getElementById("scroll-down").addEventListener("click",()=>messages.scrollBy({top:96,behavior:"smooth"}));
document.getElementById("copy-last").addEventListener("click",()=>{
 if(!lastReceivedData)return;
 $("text").value=lastReceivedData.text||"";
 strokes=lastReceivedData.strokes.map((x,i)=>Object.assign(x.map(p=>[...p]),{width:lastReceivedData.widths?.[i]??2.5,rainbow:lastReceivedData.colors?.[i]??false}));
 totalPoints=strokes.reduce((n,x)=>n+x.length,0);
 current=null;redraw();
});
document.getElementById("clear-chat").addEventListener("click",clearLocalMessages);
document.getElementById("leave-room").addEventListener("click",closeActive);
document.getElementById("exit-internal").addEventListener("click",closeActive);

function resetLobby(){
 rainbow=false;eraseFrom=null;capsEnabled=false;switchKeys("normal");setTool("pen");
 starting=false;guestLink=null;token.value="";room.value="";
 $("text").value="";strokes=[];current=null;totalPoints=0;redraw();clearLocalMessages();
 $("guest-code").textContent="";$("hint").textContent="Wähle einen privaten Raum";
 $("verification").value="";$("feedback").textContent="";
 $("people").replaceChildren();
 for(const id of ["guest-join","cancel-join","access","quick","renew-invite","people"])$(id).hidden=true;
 document.querySelector(".room-buttons").hidden=false;
 $("nickname").disabled=false;
 enabled(false);securityPanel.hidden=true;
}
function closeActive(){
 $("renew-invite").hidden=true;
 if(!legacyMode){mls?.close();mls=null;resetLobby();setStatus("Raum verlassen");}
 else socket?.close();
}
function createMlsHooks(){
 return createMlsSession({
   name:()=>sanitizeNickname($("nickname").value),
   room:()=>room.value.trim(),token:()=>token.value.trim(),
   onStatus:setStatus,
   onMessage:(data)=>{if(valid(data))render(data,data.nickname+" · MLS");},
   onCode:code=>{
     $("guest-code").textContent=code;
     $("hint").textContent="Lies dem Gastgeber diesen Code vor";
   },
   onRequests:n=>{
     $("access").hidden=!n;
     $("waiting").textContent=n===1?"Ein Gast wartet":n+" Gäste warten";
     if(!n){$("verification").value="";$("feedback").textContent="";}
   },
   onMembers:members=>{
     $("people").replaceChildren();
     for(const m of members){
       const row=document.createElement("div"),kick=document.createElement("button");
       const bytes=Uint8Array.from(m.credentialHex.match(/../g)||[],v=>parseInt(v,16));
       row.textContent=sanitizeNickname(new TextDecoder().decode(bytes))+" · Gerät "+m.leaf;
       kick.textContent="Entfernen";kick.type="button";
       kick.onclick=()=>{kick.disabled=true;mls?.evict(m.leaf,m.signatureKeyHex);};
       row.append(kick);$("people").append(row);
     }
   },
   onRecover:()=>{$("send").disabled=true;},
   onReady:()=>{
     enabled(true);starting=false;securityPanel.hidden=false;
     $("invite-tools").hidden=!!guestLink;$("people").hidden=!!guestLink;
     $("guest-code").textContent="";
     setStatus("Verbunden · OpenMLS Ende-zu-Ende");
   },
   onDisconnect:()=>{mls=null;resetLobby();}
 });
}
room.value=randomRoomId();
$("new-room").addEventListener("click",async()=>{
 if(socket||(!legacyMode&&(starting||mls)))return;
 if(!legacyMode){$("nickname").value=sanitizeNickname($("nickname").value);syncDraftNickname();starting=true;$("hint").textContent="Raum wird erstellt …";$("nickname").disabled=true;}
 $("new-room").disabled=true;
 try{
  const response=await fetch("/new-room",{method:"POST",cache:"no-store"});
  if(!response.ok)throw new Error("room issue failed");
  const invitation=await response.json();
  if(!/^[0-9a-f]{32}$/.test(invitation.roomId)||!/^[0-9a-f]{64}$/.test(invitation.token))throw new Error("invalid invitation");
  room.value=invitation.roomId;token.value=invitation.token;
  clearLocalMessages();
  if(!legacyMode){$("connect").click();return;}
  setStatus("Temporärer Raum erstellt (6 Stunden gültig). Einladung nur über einen sicheren Kanal teilen.");
 }catch{if(!legacyMode)resetLobby();setStatus("Raumerstellung fehlgeschlagen. Läuft der lokale Rust-Server?");}
 finally{$("new-room").disabled=!!mls&&!legacyMode;}
});
$("renew-invite").addEventListener("click",async()=>{
 const session=mls,button=$("renew-invite");
 if(!session?.active()||button.disabled)return;
 button.disabled=true;
 try{
  await session.rotateLink();
  if(session===mls)setStatus("Alter Link gesperrt. Neue Einladung jetzt kopieren (15 Minuten gültig).");
 }catch(e){if(session===mls)setStatus("Erneuern fehlgeschlagen. Bitte erneut versuchen.");}
 finally{button.disabled=false;}
});
$("copy-invite").addEventListener("click",async()=>{
 if(!legacyMode){
  try{
   if(!mls?.active())throw Error("Zuerst einen Raum erstellen und verbinden");
   await navigator.clipboard.writeText(mls.invitationUrl(selectedRoomLetter));
   setStatus("Link kopiert. Gültig für 15 Minuten ab Erstellung, höchstens bis zum Raumende.");
  }catch(e){setStatus(e.message);}
  return;
 }
 if(!/^[0-9a-f]{32}$/.test(room.value)||!/^[0-9a-f]{64}$/.test(token.value)){
  setStatus("Zuerst Raum und Zugangstoken erstellen");return;
 }
 try{
  await navigator.clipboard.writeText(room.value+" "+token.value);
  setStatus("Einladung kopiert: Raum-ID und Zugangstoken sicher teilen, niemals öffentlich posten.");
 }catch{setStatus("Einladung konnte nicht kopiert werden");}
});
$("nickname").value="Gast";
function syncDraftNickname(){
 const label=document.getElementById("draft-name");
 label.textContent=sanitizeNickname($("nickname").value);
 label.title=label.textContent;
}
$("nickname").addEventListener("input",syncDraftNickname);
syncDraftNickname();
$("copy-room").addEventListener("click",async()=>{
 try{
  await navigator.clipboard.writeText(room.value.trim());
  setStatus("Temporäre Raum-ID kopiert. Für Zugang weiterhin separates Token erforderlich.");
 }catch{setStatus("Zwischenablage nicht verfügbar; Raum-ID bitte manuell kopieren.");}
});
// Exact key hitbox coordinates from the ORIGINAL main-fork
// generateStageButtons() in src/main/resources/www/main.js.
// Coordinates are 256x384 logical PIXI pixels; the lower screen starts y=192.
const originalKeyHitboxes=[];
for(let i=0;i<12;i++) originalKeyHitboxes.push([26+16*i,297,15,14]);
for(let i=0;i<10;i++) originalKeyHitboxes.push([35+16*i,312,15,15]);
originalKeyHitboxes.push([195,312,25,15]);
for(let i=0;i<10;i++) originalKeyHitboxes.push([26+16*i,328,15,15]);
originalKeyHitboxes.push([186,328,34,15]);
originalKeyHitboxes.push([24,344,25,15]);
for(let i=0;i<10;i++) originalKeyHitboxes.push([50+16*i,344,15,15]);
originalKeyHitboxes.push([58,360,15,14],[74,360,15,14],[90,360,79,14],[170,360,15,14],[186,360,15,14]);
const normalKeys=Array.from(document.querySelectorAll("#touch-keys button[data-char]"));
if(normalKeys.length!==originalKeyHitboxes.length)throw new Error("Original 50-key geometry mismatch");
function alignKey(button,rect){
 const [x,y,w,h]=rect;
 button.style.left=(x/256*100)+"%";
 button.style.top=((y-192)/192*100)+"%";
 button.style.width=(w/256*100)+"%";
 button.style.height=(h/192*100)+"%";
 button.dataset.originalHitbox=[x,y,w,h].join(",");
}
normalKeys.forEach((button,i)=>alignKey(button,originalKeyHitboxes[i]));
// The international extension has its own labelled overlay, separate from
// the untouched original QWERTY raster underneath.
const intlKeys=Array.from(document.querySelectorAll("#international-keys button[data-char]"));
intlKeys.forEach((button,i)=>{
 const row=Math.floor(i/10),col=i%10;
 alignKey(button,[24+col*19.6,296+row*20,19,19]);
});
// Key order and rectangles follow the original PIXI keyboard sprites.
const keymaps={"shift":["!","@","#","$","%","^","&","*","(",")","_","+","Q","W","E","R","T","Y","U","I","O","P","BACKSPACE","CAPS","A","S","D","F","G","H","J","K","L","ENTER","SHIFT","Z","X","C","V","B","N","M","<",">","?",":","~"," ","{","}"],
"japanese":[" ","ENTER","BACKSPACE","","","","","","あ","か","さ","た","な","は","ま","や","ら","わ","い","き","し","ち","に","ひ","み","ゆ","り","を","う","く","す","つ","ぬ","ふ","む","よ","る","ん","え","け","せ","て","ね","へ","め","！","れ","、","お","こ","そ","と","の","ほ","も","？","ろ","。","－"],
"japanese2":[" ","ENTER","BACKSPACE","","","","","","ア","カ","サ","タ","ナ","ハ","マ","ヤ","ラ","ワ","イ","キ","シ","チ","ニ","ヒ","ミ","ユ","リ","ヲ","ウ","ク","ス","ツ","ヌ","フ","ム","ヨ","ル","ン","エ","ケ","セ","テ","ネ","ヘ","メ","！","レ","、","オ","コ","ソ","ト","ノ","ホ","モ","？","ロ","。","－"],
"symbols":[" ","ENTER","BACKSPACE","!","+","「","%","^","?","&","″","'","⁓",":",";","@","~","_","-","*","/","×","÷","=","→","←","↑","↓","」","“","”","(",")","<",">","{","}","•","♨","〒","#","♭","♪","±","$","¢","£","\\","°","|","／","＼","∞","∴","…","™","©","®"],
"emojis":[" ","ENTER","BACKSPACE","1","☸","☰","☶","➔","2","3","4","5","6","7","8","9","0","=","☹","☺","☻","☼","☁","☂","☃","✉","☎","☄","☱","☲","☳","☴","☵","✜","♠","♦","♥","♣","☷","+","-","✫","✲","◇","□","△","▽","◎","➕","➖","➗","✬","✱","◆","■","▲","▼","✕"]};
let capsEnabled=false,shiftOnce=false,mode="normal";
const extra=$("special-keys"),letters=$("touch-keys"),intl=$("international-keys");
const originalChars=normalKeys.map(b=>b.dataset.char);
function refreshCase(){
 letters.dataset.mode=shiftOnce?"shift":capsEnabled?"caps":"normal";
 normalKeys.forEach((b,i)=>{
   const key=originalChars[i];
   b.dataset.char=shiftOnce?keymaps.shift[i]:capsEnabled?key.toUpperCase():key;
   if(key.length===1&&key!==" ")b.setAttribute("aria-label",b.dataset.char);
 });
}
function switchKeys(next){
 mode=next;
 intl.classList.toggle("visible",mode==="mode");
 letters.style.visibility=mode==="normal"?"visible":"hidden";
 extra.hidden=mode==="normal"||mode==="mode";
 extra.replaceChildren();
 shiftOnce=false;refreshCase();
 for(const button of document.querySelectorAll('#tool-rail [id^="keyboard-"]')){
   button.setAttribute("aria-pressed",String(button.id==="keyboard-"+mode.replace("japanese2","japanese")));
 }
 if(extra.hidden)return;
 extra.style.backgroundImage='url("/original/images/'+mode+'.png")';
 keymaps[mode].forEach((ch,i)=>{
   if(!ch&&i!==3&&i!==4)return;
   const b=document.createElement("button");
   b.type="button";b.dataset.char=ch;
   b.setAttribute("aria-label",ch===" "?"Leertaste":ch||(i===3?"Hiragana":"Katakana"));
   const j=i-8;
   alignKey(b,i<3?[[202,360,18,15],[202,328,18,31],[202,312,18,15]][i]:
     i<8?[24,296+16*(i-3),17,15]:i===58?[202,296,18,15]:
     [42+16*(j%10),296+16*Math.floor(j/10),15,15]);
   b.onclick=()=>ch?insertKey(ch):switchKeys(i===3?"japanese":"japanese2");
   extra.append(b);
 });
}
for(const button of document.querySelectorAll('#tool-rail [id^="keyboard-"]')){
 button.onclick=()=>{
   const next=button.id.slice(9);
   switchKeys(next==="japanese"&&mode==="japanese"?"japanese2":mode===next?"normal":next);
   if(next==="normal"&&board.classList.contains("mode-text"))$("text").inputMode="none";
 };
}
switchKeys("normal");
document.getElementById("big-pen-tool").addEventListener("click",()=>{
 selectedPenWidth=5;redraw();
});
document.getElementById("small-pen-tool").addEventListener("click",()=>{
 selectedPenWidth=1;redraw();
});
document.getElementById("undo-outside").addEventListener("click",()=>document.getElementById("undo").click());
document.querySelectorAll("#touch-keys [data-char], #international-keys [data-char]").forEach(button=>{
 button.addEventListener("click",()=>insertKey(button.dataset.char));
});
const segments=new Intl.Segmenter("und",{granularity:"grapheme"});
function insertKey(ch){
  const field=$("text");
  field.inputMode="none";
  if(!ch)return;
  const start=field.selectionStart,end=field.selectionEnd;
  if(ch==="BACKSPACE"){
   if(start===end && start>0){
    const prev=segments.segment(field.value.slice(0,start)).containing(start-1)?.segment||"";
    field.value=field.value.slice(0,start-prev.length)+field.value.slice(end);
    field.focus({preventScroll:true});field.setSelectionRange(start-prev.length,start-prev.length);
   }else{field.value=field.value.slice(0,start)+field.value.slice(end);field.focus({preventScroll:true});field.setSelectionRange(start,start);}
   return;
  }
  if(ch==="CAPS"){
   capsEnabled=!capsEnabled;refreshCase();return;
  }
  if(ch==="SHIFT"){
   shiftOnce=!shiftOnce;refreshCase();return;
  }
  const insert=ch==="ENTER"?"\n":ch;
  shiftOnce=false;refreshCase();
  const next=field.value.slice(0,start)+insert+field.value.slice(end);
  if(Array.from(next).length>2000)return;
  field.value=next;field.focus({preventScroll:true});field.setSelectionRange(start+insert.length,start+insert.length);
}
async function renewIdentity(){
 if(!legacyMode){$("connect").disabled=false;return;}
 if(socket)return;
 $("connect").disabled=true;
 $("own-fingerprint").textContent="Wird erzeugt …";
 try{
  sessionIdentity=await createSessionIdentity();
  $("own-fingerprint").textContent=sessionIdentity.fingerprint;
  setStatus("Eigene Sitzungsidentität erzeugt – Fingerprints außerhalb des Chats austauschen");
 }catch{setStatus("Sitzungsidentität konnte nicht erzeugt werden");}
 finally{$("connect").disabled=!!socket||!sessionIdentity;}
}
$("new-identity").addEventListener("click",renewIdentity);
renewIdentity();
$("generate-key").addEventListener("click",()=>{
 const bytes=globalThis.crypto.getRandomValues(new Uint8Array(32));
 $("e2ee-key").value=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
 setStatus("Neuen Chat-Schlüssel erzeugt; vor dem Verbinden sicher separat an andere Teilnehmer weitergeben");
});
$("show-key").addEventListener("click",()=>{
 const field=$("e2ee-key");field.type=field.type==="password"?"text":"password";
});
const enabled=on=>{$("send").disabled=!on;$("disconnect").disabled=!on;$("connect").disabled=on||(legacyMode&&!sessionIdentity);room.disabled=on;token.disabled=on;$("new-identity").disabled=on;$("new-room").disabled=on;$("trusted-fingerprints").disabled=on;showLobby(!on);if(on)securityPanel.removeAttribute("open");else securityPanel.setAttribute("open","");};
function xy(e){
 const b=canvas.getBoundingClientRect();
 return [Math.max(0,Math.min(512,Math.round((e.clientX-b.left)*512/b.width))),
         Math.max(0,Math.min(170,Math.round((e.clientY-b.top)*170/b.height)))];
}
function line(points,context,colorful=false){
 context.strokeStyle="#111";
 if(colorful){
   for(let i=0;i<points.length;i++){
     const [x,y]=points[i],end=points[i+1]||[x+.1,y];
     context.strokeStyle="hsl("+((i*9)%360)+" 90% 42%)";
     context.beginPath();context.moveTo(x,y);context.lineTo(...end);context.stroke();
   }
   return;
 }
 if(!points.length)return;
 context.beginPath();context.moveTo(points[0][0],points[0][1]);
 for(const p of points.slice(1))context.lineTo(p[0],p[1]);
 if(points.length===1){context.lineTo(points[0][0]+.1,points[0][1]+.1);}
 context.stroke();
}
function redraw(){
 syncInkArea();
 ctx.clearRect(0,0,512,170);ctx.lineWidth=selectedPenWidth;ctx.strokeStyle="#111";ctx.lineJoin="round";ctx.lineCap="round";
 for(const stroke of strokes){ctx.lineWidth=Math.max(2,stroke.width??2.5);line(stroke,ctx,stroke.rainbow);}
}
// Clip local geometry so an erased line cannot be reconstructed from a sent draft.
function eraseAt([x,y]){
 const radius=selectedPenWidth+5,kept=[];
 for(const stroke of strokes){
   let part=null;
   const add=pt=>{
     if(!part){
       part=Object.assign([],{width:stroke.width,rainbow:stroke.rainbow});
       kept.push(part);
     }
     if(!part.length||part.at(-1)[0]!==pt[0]||part.at(-1)[1]!==pt[1])part.push(pt);
   };
   const outside=([a,b])=>(a-x)**2+(b-y)**2>radius**2;
   if(outside(stroke[0]))add(stroke[0]);
   for(let i=1;i<stroke.length;i++){
     const [a,b]=stroke[i-1],[u,v]=stroke[i],dx=u-a,dy=v-b;
     const len=dx*dx+dy*dy;
     if(!len)continue;
     const t=((x-a)*dx+(y-b)*dy)/len;
     const range=(radius**2-(a+dx*t-x)**2-(b+dy*t-y)**2)/len;
     if(range>0&&t+Math.sqrt(range)>=0&&t-Math.sqrt(range)<=1){
       const cut=q=>[Math.round(a+dx*q),Math.round(b+dy*q)];
       if(t-Math.sqrt(range)>0)add(cut(t-Math.sqrt(range)));
       part=null;
       if(t+Math.sqrt(range)<1)add(cut(t+Math.sqrt(range)));
     }
     if(outside(stroke[i]))add(stroke[i]);
   }
 }
 const count=kept.reduce((n,s)=>n+s.length,0);
 if(count<=MAX_POINTS){strokes=kept;totalPoints=count;}
 else setStatus("Zeichnung voll. Letzten Strich rückgängig machen.");
}
canvas.addEventListener("pointerdown",e=>{
 if(!e.isPrimary)return;
 if(erasing){eraseFrom=xy(e);canvas.setPointerCapture(e.pointerId);eraseAt(eraseFrom);redraw();return;}
 if(totalPoints>=MAX_POINTS)return;current=[xy(e)];current.width=selectedPenWidth;current.rainbow=rainbow;strokes.push(current);totalPoints++;canvas.setPointerCapture(e.pointerId);redraw();});
canvas.addEventListener("pointermove",e=>{
 if(!e.isPrimary)return;
 if(eraseFrom){
   const [x,y]=eraseFrom,[a,b]=xy(e),steps=Math.ceil(Math.hypot(a-x,b-y)/4);
   for(let i=1;i<=steps;i++)eraseAt([x+(a-x)*i/steps,y+(b-y)*i/steps]);
   eraseFrom=[a,b];redraw();return;
 }
 if(!current||totalPoints>=MAX_POINTS)return;
 const p=xy(e),last=current[current.length-1];
 if(p[0]!==last[0]||p[1]!==last[1]){current.push(p);totalPoints++;redraw();}
});
for(const event of ["pointerup","pointercancel","lostpointercapture"])canvas.addEventListener(event,()=>{current=null;eraseFrom=null;});
$("clear").addEventListener("click",()=>{strokes=[];current=null;totalPoints=0;redraw();});
$("undo").addEventListener("click",()=>{
 const deleted=strokes.pop();if(deleted)totalPoints-=deleted.length;
 current=null;redraw();
});
function render(data,who){
 volatileMessages.push({colors:data.colors,widths:data.widths,nickname:sanitizeNickname(data.nickname),text:data.text,strokes:data.strokes.map(stroke=>stroke.map(point=>[...point]))});
 lastReceivedData={colors:data.colors,widths:data.widths,text:data.text||"",strokes:data.strokes.map(x=>x.map(p=>[...p]))};
 for(const part of layout.split(data))renderFrame(part,who);
 messages.scrollTop=messages.scrollHeight;
}
function renderFrame(data,who){
 const div=document.createElement("article");
 const visualLines=data.size;
 div.style.setProperty("--text-rows",String(data.lines.length));
 div.className="entry lines-"+visualLines;
 div.style.setProperty("--frame-color","#05058a");
 div.style.setProperty("--line-color","#b9b9e4");
 const lines=document.createElement("span");lines.className="rule-lines";lines.setAttribute("aria-hidden","true");div.append(lines);
 const name=document.createElement("div");name.className="who";name.textContent=sanitizeNickname(data.nickname);name.title=name.textContent+" · "+who;
 div.append(name);
 if(data.lines.length){const p=document.createElement("div");p.className="body";p.textContent=data.lines.join("\n");div.append(p);}
 if(Array.isArray(data.strokes)&&data.strokes.length){
   const painting=document.createElement("canvas");painting.width=512;painting.height=170;
   const context=painting.getContext("2d");context.strokeStyle="#111";context.lineWidth=2.5;context.lineJoin="round";context.lineCap="round";
   for(const [i,stroke] of data.strokes.entries()){context.lineWidth=Math.max(2,data.widths?.[i]??2.5);line(stroke,context,data.colors?.[i]);}
   const image=document.createElement("img");image.alt="Gezeichnete Nachricht";image.src=painting.toDataURL("image/png");div.append(image);
 }
 messages.append(div);
}
function valid(data){
 return validateDraft(data) &&
  (data.colors===undefined||(Array.isArray(data.colors)&&data.colors.length===data.strokes.length&&data.colors.every(c=>typeof c==="boolean"))) &&
  (data.widths===undefined||(Array.isArray(data.widths)&&data.widths.length===data.strokes.length&&data.widths.every(w=>[1,2.5,5].includes(w)))) && typeof data.nickname==="string" &&
  sanitizeNickname(data.nickname)===data.nickname;
}
$("connect").addEventListener("click",async()=>{
 if(!legacyMode){
  if(mls?.active())return;
  if(!/^[0-9a-f]{32}$/.test(room.value.trim())||!/^[0-9a-f]{64}$/.test(token.value.trim())){
   setStatus("Zuerst mit 'Raum + Einladung erstellen' einen privaten Raum anlegen");
   return;
  }
  const session=mls=createMlsHooks();
  $("connect").disabled=true;setStatus("OpenMLS wird gestartet …");
  try{await session.startOwner();if(mls===session&&session.active()){$("renew-invite").hidden=false;$("quick").hidden=false;}}
  catch(e){if(mls!==session)return;session.close();mls=null;resetLobby();setStatus("MLS-Start fehlgeschlagen: "+e.message);}
  return;
 }
 const id=room.value.trim(),cap=token.value.trim(),secret=$("e2ee-key").value.trim();
 if(!/^[0-9a-f]{32}$/.test(id)||!/^[0-9a-f]{64}$/.test(cap)){setStatus("Ungültige Raum-ID oder Zugangstoken");return;}
 if(socket||!sessionIdentity)return;
 try{
  trustedPeers=parseTrustedFingerprints($("trusted-fingerprints").value);
  trustedPeers.add(sessionIdentity.fingerprint);
  roomKey=await importRoomKey(secret);
 }catch{setStatus("Chat-Schlüssel oder geprüfte Fingerprints fehlen/ungültig");return;}
 $("e2ee-key").value="";
 $("e2ee-key").type="password";
 replayGuard=new ReplayGuard();
 const ws=new WebSocket("ws://"+location.host+"/ws/"+id,["picto.v1","auth."+cap]);
 ws.binaryType="arraybuffer";socket=ws;setStatus("Verbinde …");$("connect").disabled=true;
 ws.onopen=()=>{if(socket===ws){enabled(true);setStatus("Verbunden (experimentell verschlüsselt)");}};
 ws.onmessage=async e=>{
  if(!(e.data instanceof ArrayBuffer)||e.data.byteLength>MAX_BYTES||!roomKey)return;
  try{
    const plain=await decryptPacket(roomKey,id,e.data,replayGuard);
    if(socket!==ws)return;
    const signed=JSON.parse(decoder.decode(plain));
    const verified=await verifyMessage(signed,id,trustedPeers);
    if(socket!==ws)return;
    if(valid(verified.body))render(verified.body,verified.body.nickname+" · "+verified.fingerprint.slice(0,10));
  }catch{setStatus("Ungültige, manipulierte oder wiederholte Nachricht verworfen");}
 };
 ws.onerror=()=>setStatus("Verbindungsfehler oder Raumzugang abgelehnt");
 ws.onclose=()=>{if(socket===ws){socket=null;roomKey=null;replayGuard=null;trustedPeers=null;sessionIdentity=null;lastReceivedData=null;
  clearLocalMessages();strokes=[];current=null;totalPoints=0;redraw();
  token.value="";$("e2ee-key").value="";$("trusted-fingerprints").value="";
  enabled(false);setStatus("Sitzung beendet – lokale Nachrichten und Schlüssel verworfen");renewIdentity();}};
});
$("disconnect").addEventListener("click",closeActive);
$("send").addEventListener("click",async()=>{
 if(!legacyMode){
  if(!mls?.active())return;
  const draft={v:1,text:$("text").value,
   nickname:sanitizeNickname($("nickname").value),
   colors:strokes.map(s=>!!s.rainbow),widths:strokes.map(s=>s.width??2.5),strokes:strokes.map(s=>s.map(p=>[...p]))};
  if(!draft.text.trim()&&!draft.strokes.length)return;
  try{
   if(!valid(draft))throw Error("Zeichnung oder Text ungültig");
   mls.send(draft);
   $("text").value="";strokes=[];current=null;totalPoints=0;redraw();
  }catch(e){setStatus("MLS-Senden fehlgeschlagen: "+e.message);}
  return;
 }
 if(!socket||socket.readyState!==WebSocket.OPEN||!roomKey)return;
 const active=socket,key=roomKey,identity=sessionIdentity;
 const data={v:1,text:$("text").value,nickname:sanitizeNickname($("nickname").value),strokes:strokes.map(s=>s.map(p=>[...p]))};
 if(!data.text.trim()&&!data.strokes.length)return;
 try {
  const signed=await signMessage(identity,room.value.trim(),data);
  const encrypted=await encryptPacket(key,room.value.trim(),encoder.encode(JSON.stringify(signed)));
  if(socket!==active||socket.readyState!==WebSocket.OPEN)return;
  socket.send(encrypted);$("text").value="";strokes=[];current=null;totalPoints=0;redraw();
 }catch{setStatus("Nachricht zu groß oder Verschlüsselung fehlgeschlagen");}
});
$("pdf").addEventListener("click",async()=>{
 const control=$("pdf");
 if(!volatileMessages.length){setStatus("Keine Nachrichten für den Pixel-Export vorhanden");return;}
 control.disabled=true;
 try{
  const pages=await preparePictoRustPrint(volatileMessages,selectedRoomLetter,localExportPages);
  if(!pages.length)throw new Error("No export pages");
  window.print();
 }catch(e){setStatus("PictoRust-Pixelexport fehlgeschlagen");}
 finally{control.disabled=false;}
});
$("erase").addEventListener("click",()=>{$("text").value="";$("clear").click();});
window.addEventListener("beforeunload",closeActive);
if(!legacyMode){
  securityPanel.querySelector("summary").textContent="Raum · Teilnehmer · PDF";
  $("quick").onclick=()=>$("copy-invite").click();
  $("access").onsubmit=async e=>{
    e.preventDefault();
    const session=mls;
    const ok=await session?.approve($("verification").value);
    if(mls!==session)return;
    $("feedback").textContent=ok?"Freigegeben":"Code stimmt nicht überein";
    if(ok){$("verification").value="";$("access").hidden=true;}
  };
  $("deny").onclick=()=>{mls?.denyAll();$("access").hidden=true;};
  $("cancel-join").onclick=closeActive;
  $("guest-join").onclick=async()=>{
    if(!guestLink||mls)return;
    $("guest-join").hidden=true;$("nickname").disabled=true;
    const session=mls=createMlsHooks();
    try{await session.join(guestLink);}
    catch(e){if(mls===session){closeActive();setStatus("Beitritt fehlgeschlagen: "+e.message);}}
  };
  $("text").addEventListener("keydown",e=>{
    if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();$("send").click();}
  });
  // Legacy warnings describe a transport that this page no longer uses.
  for(const note of Array.from(document.querySelectorAll(".warning"))){
    if(note.textContent.includes("KLASSISCHER MODUS") ||
       note.textContent.includes("Zum neuen OpenMLS-WASM"))note.setAttribute("hidden","");
  }
  for(const id of ["e2ee-key","own-fingerprint","trusted-fingerprints"]){
    const node=$(id);if(node)node.closest(".settings > div")?.setAttribute("hidden","");
  }
  for(const id of ["generate-key","show-key","new-identity"]){
    const node=$(id);if(node)node.hidden=true;
  }
  try{
    const invite=consumeMlsLink();
    if(invite){
      guestLink=invite;room.value=invite.room;selectedRoomLetter=invite.letter;
      $("room-letter").src="/original/images/letter_room_"+invite.letter.toLowerCase()+".png";
      $("room-letter").alt="Chat Room "+invite.letter;
      document.querySelector(".room-buttons").hidden=true;
      $("hint").textContent="Einladung zu Raum "+invite.letter+" · Namen wählen";
      $("guest-join").hidden=false;$("cancel-join").hidden=false;
    }
  }catch(e){setStatus("Einladungslink ungültig: "+e.message);}
}
