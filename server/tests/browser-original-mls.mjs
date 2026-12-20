// Regression: real OpenMLS is the invisible backend of the unchanged
// ORIGINAL Nintendo DS UI. Do not add or replace HTML controls for this test.
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {mkdir} from "node:fs/promises";
const origin=process.env.PICTORUST_E2E_ORIGIN||"http://127.0.0.1:8787";
await mkdir("screenshots/mls", {recursive:true});
const browser=await chromium.launch({headless:true,args:["--no-sandbox"]});
try{
 const ctx=await browser.newContext({ignoreHTTPSErrors:true,permissions:["clipboard-read","clipboard-write"],
   viewport:{width:1200,height:1000}});
 ctx.setDefaultTimeout(15000);
 const alice=await ctx.newPage(), bob=await ctx.newPage();
 await bob.addInitScript(()=>{
   const Native=window.WebSocket;
   window.__probeSocket=Native;
   window.__pictorustTestSockets=[];
   window.__pictorustTestProtocols=[];
   window.WebSocket=class extends Native {
     constructor(url,protocols){
       super(url,protocols);
       window.__pictorustTestSockets.push(this);
       window.__pictorustTestProtocols.push([...protocols]);
     }
   };
 });
 const failures=[];
 for(const p of [alice,bob])p.on("pageerror",e=>failures.push(e.message));
 await alice.goto(origin,{waitUntil:"networkidle"});
 await alice.waitForFunction(()=>document.querySelectorAll("#touch-keys button[data-original-hitbox]").length===50);
 await alice.locator("#nickname").fill("Alice");
 await alice.locator("#picto").screenshot({path:"screenshots/mls/lobby-v1.png"});
 const mobile=await browser.newPage({viewport:{width:375,height:720},hasTouch:true,isMobile:true,ignoreHTTPSErrors:true});
 mobile.setDefaultTimeout(15000);
 await mobile.goto(origin,{waitUntil:"networkidle"});
 assert.equal(await mobile.locator("#security-panel").isVisible(),false);
 assert.equal(await mobile.locator("#text-tool").isVisible(),false);
 for(const letter of "ABCDE"){
   const button=mobile.locator('[data-room-letter="'+letter+'"]');
   const rect=await button.boundingBox();
   assert.ok(rect&&rect.y>=0&&rect.y+rect.height<=720&&rect.width>160);
   assert.ok(await button.evaluate(el=>{
     const b=el.getBoundingClientRect();
     return document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)===el;
   }));
 }
 await mobile.screenshot({path:"screenshots/mls/mobile-v1.png"});
 await mobile.locator("#nickname").fill("Çağrı");
 await mobile.locator('[data-room-letter="E"]').tap();
 await mobile.locator("#quick").waitFor();
 await mobile.locator("#text").fill("Mobil");
 await mobile.locator("#send").tap();
 await mobile.locator("#messages").getByText("Mobil",{exact:true}).waitFor();
 await mobile.evaluate(async()=>{
   const frame=document.querySelector("#messages .entry");
   const style=getComputedStyle(frame);
   if(!style.backgroundImage.includes("box_bg2.png"))throw Error("Mobile frame missing");
   for(const name of ["box_bg2","box_outline2","box_lines2"]){
     const img=new Image();
     img.src="/original/images/"+name+".png";
     await img.decode();
     if(!img.naturalWidth)throw Error("Missing frame sprite "+name);
   }
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
 });
 await mobile.screenshot({path:"screenshots/mls/mobile-room-v1.png"});
 await mobile.setViewportSize({width:412,height:650});
 await mobile.locator("#text").fill("Ğğ Şş İı ÄÖÜ ß");
 await mobile.locator("#send").tap();
 await mobile.locator("#messages").getByText("Ğğ Şş İı ÄÖÜ ß",{exact:true}).waitFor();
 assert.ok(await mobile.locator("#notice").evaluate(el=>el.hidden||el.getBoundingClientRect().bottom<=innerHeight),"status fits compact viewport");
 await mobile.screenshot({path:"screenshots/mls/compact-ui.png"});
 const tap=selector=>mobile.locator(selector).tap();
 await tap("#text-tool");
 assert.equal(await mobile.locator("#text").evaluate(el=>document.activeElement===el&&el.inputMode==="text"),true);
 await tap("#pen-tool");
 await tap('#touch-keys [data-char="SHIFT"]');
 await tap('#touch-keys [data-char="!"]');
 await tap('#touch-keys [data-char="ENTER"]');
 await tap("#keyboard-japanese");
 await tap('#special-keys [data-char="あ"]');
 await tap("#keyboard-symbols");
 await tap('#special-keys [data-char="@"]');
 await tap("#keyboard-emojis");
 await tap('#special-keys [data-char="♥"]');
 await tap("#keyboard-mode");
 await tap('#international-keys [data-char="ğ"]');
 assert.equal(await mobile.locator("#text").inputValue(),"!\nあ@♥ğ");
 await mobile.locator("#picto").screenshot({path:"screenshots/mls/international.png"});
 await tap("#keyboard-normal");
 await mobile.locator("#text").fill("👩🏽‍💻");
 await mobile.locator('#text').evaluate(el=>el.setSelectionRange(el.value.length,el.value.length));
 await tap('#touch-keys [data-char="BACKSPACE"]');
 assert.equal(await mobile.locator("#text").inputValue(),"");
 const many=["Zeile eins","Zeile zwei","Zeile drei","Zeile vier","Zeile fünf","Ende"];
 await mobile.locator("#text").fill(many.join("\n"));
 await tap("#send");
 await mobile.locator("#messages").getByText("Ende",{exact:false}).waitFor();
 const parts=await mobile.locator("#messages .entry .body").allTextContents();
 assert.deepEqual(parts.slice(-2).join("\n").split("\n"),many);
 await mobile.close();
 await alice.locator('[data-room-letter="B"]').click();
 await alice.waitForFunction(()=>document.querySelector("#token").value.length===64);

 await alice.waitForFunction(()=>document.querySelector("#status").textContent.includes("MLS verschlüsselt"));
 await alice.locator("#quick").click();
 const invite=await alice.evaluate(()=>navigator.clipboard.readText());
 assert.match(invite,/#pictorust=mls1&room=/);
 assert.ok(!invite.includes("auth."),"never expose owner auth token");
 const ownerRoom=await alice.locator("#room").inputValue();
 async function admit(page,link,deny=false){
   await page.goto(link,{waitUntil:"domcontentloaded"});
   if(deny)await page.locator("#picto").screenshot({path:"screenshots/mls/guest-lobby.png"});
   await page.locator("#guest-join").click();
   await page.waitForFunction(()=>document.querySelector("#guest-code").textContent.length===8);
   const code=await page.locator("#guest-code").textContent();
   await alice.locator("#access").waitFor();
   if(deny){
     await alice.locator("#verification").fill(code==="00000000"?"11111111":"00000000");
     await alice.locator("#approve").click();
     await alice.locator("#feedback").getByText("Code stimmt nicht überein").waitFor();
     await alice.locator("#deny").click();
     await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("abgelehnt"));
     return;
   }
   await alice.locator("#verification").fill(code);
   await alice.locator("#approve").click();
 }
 const outsider=await ctx.newPage();
 await admit(outsider,invite,true);
 await outsider.close();
 await admit(bob,invite);
 await bob.waitForFunction(()=>document.querySelector("#status").textContent.includes("Gruppenbeitritt erfolgreich"),null,{timeout:30000});
 assert.equal(await bob.locator("#room").inputValue(),ownerRoom);
 assert.equal(await bob.locator("#lobby").isHidden(),true);
 assert.equal(await alice.locator("#lobby").isHidden(),true);
 assert.equal(await bob.evaluate(()=>location.hash),"","invitation secret removed from address bar");

 for(const p of [alice,bob]){
   const geometry=await p.evaluate(()=>{
     const stage=document.querySelector("#picto").getBoundingClientRect();
     return {
       ratio:stage.width/stage.height,
       keys:document.querySelectorAll("#touch-keys button[data-original-hitbox]").length,
       rooms:Array.from(document.querySelectorAll("[data-room-letter]")).map(x=>x.dataset.roomLetter).join(""),
       hasOriginalScreens:!!document.querySelector("#picto > .top-screen")&&
          !!document.querySelector("#picto > .bottom-screen"),
       hasFakeStage:!!document.querySelector("#ds-stage")
     };
   });
   assert.ok(Math.abs(geometry.ratio-256/384)<0.01);
   assert.equal(geometry.keys,50);assert.equal(geometry.rooms,"ABCDE");
   assert.equal(geometry.hasOriginalScreens,true);assert.equal(geometry.hasFakeStage,false);
 }
 await alice.locator("#text").fill("OpenMLS Original ÄÖÜ ğışç 😊");
 await alice.locator("#send").click();
 await bob.locator("#messages").getByText("OpenMLS Original ÄÖÜ ğışç 😊").waitFor({timeout:12000});
 // Use the same original touch keyboard and original drawing canvas.
 // Independently prove the MLS reverse direction before testing drawn payloads.
 await bob.locator("#text").fill("MLS Rückkanal Bob nach Alice");
 await bob.locator("#send").click();
 await alice.locator("#messages").getByText("MLS Rückkanal Bob nach Alice").waitFor({timeout:12000});
 await bob.locator("#keyboard-mode").click();
 await bob.locator('#international-keys button[data-char="ğ"]').click();
 await bob.locator("#text").fill("Antwort ");
 await bob.locator('#international-keys button[data-char="ğ"]').click();
 await bob.locator("#pen-tool").click();
 await bob.locator("#big-pen-tool").click();
 const rect=await bob.locator("#drawing").boundingBox();
 assert.ok(rect);
 await bob.mouse.move(rect.x+20,rect.y+10);
 await bob.mouse.down();
 await bob.mouse.move(rect.x+100,rect.y+55,{steps:10});
 await bob.mouse.up();
 await bob.locator("#small-pen-tool").click();
 await bob.mouse.move(rect.x+20,rect.y+60);
 await bob.mouse.down();
 await bob.mouse.move(rect.x+100,rect.y+60,{steps:10});
 await bob.mouse.up();
 const draftText=await bob.locator("#text").inputValue();
 assert.equal(draftText,"Antwort ğ","original multilingual touch key must input into the real drawing draft");
 await bob.locator("#send").click();
 try{
   await alice.locator("#messages .entry img").first().waitFor({timeout:12000});
 }catch(e){
   console.error("MLS drawing diagnostic",JSON.stringify({
     bobStatus:await bob.locator("#status").textContent(),
     aliceStatus:await alice.locator("#status").textContent(),
     aliceMessages:await alice.locator("#messages").textContent(),
     bobText:await bob.locator("#text").inputValue()
   }));
   throw e;
 }
 assert.ok((await alice.locator("#messages").textContent()).includes("Antwort ğ"));
 const mixed=await alice.locator("#messages .entry").last().evaluate(el=>{
   const body=el.querySelector(".body").getBoundingClientRect();
   const ink=el.querySelector("img").getBoundingClientRect();
   return {bottom:body.top+parseFloat(getComputedStyle(el.querySelector(".body")).lineHeight),top:ink.top};
 });
 assert.ok(mixed.top>=mixed.bottom-1,"mixed message must reserve a text row");
 await alice.locator("#copy-last").click();
 assert.equal(await alice.locator("#text").inputValue(),"Antwort ğ");
 assert.equal(await alice.locator("#drawing").evaluate(c=>c.getContext("2d").lineWidth),2);
 const draftCanvas=alice.locator("#drawing");
 const draftRect=await draftCanvas.boundingBox();
 const beforeInk=await draftCanvas.evaluate(c=>c.toDataURL());
 await alice.locator("#eraser-tool").click();
 await alice.mouse.click(draftRect.x+60,draftRect.y+60);
 assert.notEqual(await draftCanvas.evaluate(c=>c.toDataURL()),beforeInk);
 const history=await alice.locator("#messages .entry").count();
 await alice.locator("#erase").click();
 assert.equal(await alice.locator("#text").inputValue(),"");
 assert.equal(await alice.locator("#messages .entry").count(),history);
 const nickname=await alice.locator("#messages .entry").last().locator(".who").textContent();
 assert.equal(nickname,"Gast"); // Bob intentionally kept the default nickname
 // Print must keep original raster exporter, not new HTML cards.
 await alice.evaluate(()=>{window.print=()=>{};});
 await alice.locator("#security-panel summary").click();
 await alice.locator("#pdf").click();
 await alice.waitForFunction(()=>document.querySelectorAll("#pixel-print .pixel-page").length>=1);
 await alice.locator("#picto").screenshot({path:"screenshots/mls/mls-original-ui-authenticated.png",
   animations:"disabled"});
 // Simulate a genuine lost transport while the owner remains online.
 // Rejoin MUST rotate the guest's MLS identity, remove its old leaf,
 // revoke its old WebSocket bearer and verify the owner again.
 for(let attempt=1;attempt<=3;attempt++){
 const oldBearer=await bob.evaluate(()=>window.__pictorustTestProtocols.at(-1)[1]);
 assert.match(oldBearer,/^auth\.[0-9a-f]{64}$/);
 await bob.evaluate(old=>{window.__oldBearer=old;window.__pictorustTestSockets.at(-1).close(4001,"transport-interruption");},oldBearer);
 await bob.waitForFunction(()=>document.querySelector("#status").textContent.includes("MLS wiederverbunden") && window.__pictorustTestProtocols.at(-1)[1]!==window.__oldBearer,
   null,{timeout:45000});
 const newBearer=await bob.evaluate(()=>window.__pictorustTestProtocols.at(-1)[1]);
 assert.match(newBearer,/^auth\.[0-9a-f]{64}$/);
 assert.notEqual(newBearer,oldBearer,"a rejoin must receive a fresh relay bearer");
 const revokedRejected=await bob.evaluate(({room,oldBearer})=>new Promise(resolve=>{
   const url=(location.protocol==="https:"?"wss://":"ws://")+location.host+"/ws/"+room;
   const socket=new window.__probeSocket(url,["picto.v1",oldBearer]);
   const timeout=setTimeout(()=>{socket.close();resolve(false);},5000);
   socket.onerror=()=>{clearTimeout(timeout);resolve(true);};
   socket.onopen=()=>{clearTimeout(timeout);socket.close();resolve(false);};
 }),{room:ownerRoom,oldBearer});
 assert.equal(revokedRejected,true,"old member token must be revoked during rejoin");
 await alice.locator("#text").fill("Neue MLS-Epoche "+attempt);
 await alice.locator("#send").click();
 await bob.locator("#messages").getByText("Neue MLS-Epoche "+attempt)
   .waitFor({timeout:12000});
 await bob.locator("#text").fill("Antwort nach Wiederverbindung "+attempt);
 await bob.locator("#send").click();
 await alice.locator("#messages").getByText("Antwort nach Wiederverbindung "+attempt)
   .waitFor({timeout:12000});
 }
 await alice.locator("#security-panel").evaluate(el=>el.open=true);
 await alice.locator("#renew-invite").click();
 await alice.waitForFunction(()=>document.querySelector("#status").textContent.includes("Alter Link gesperrt"));
 await alice.locator("#quick").click();
 const fresh=await alice.evaluate(()=>navigator.clipboard.readText());
 assert.notEqual(fresh,invite);
 const denied=await alice.evaluate(async url=>{
   const args=new URL(url).hash.slice(1);
   const p=new URLSearchParams(args);
   return (await fetch("/mls/join/request/"+p.get("room"),{method:"POST",
     headers:{"Content-Type":"application/json"},
     body:JSON.stringify({secret:p.get("invite"),key_package:"AQID"})})).status;
 },invite);
 assert.equal(denied,403);
 await bob.locator("#text").fill("Nach Linkwechsel");
 await bob.locator("#send").click();
 await alice.locator("#messages").getByText("Nach Linkwechsel").waitFor({timeout:12000});
 const third=await ctx.newPage();
 third.on("pageerror",e=>failures.push(e.message));
 await admit(third,fresh);
 await third.waitForFunction(()=>document.querySelector("#status").textContent.includes("Gruppenbeitritt erfolgreich"),null,{timeout:30000});
 await third.locator("#text").fill("Neuer Link aktiv");
 await third.locator("#send").click();
 await bob.locator("#messages").getByText("Neuer Link aktiv").waitFor({timeout:12000});
 await bob.evaluate(()=>window.__pictorustTestSockets.at(-1).close(4001,"limit"));
 await bob.waitForFunction(()=>document.querySelector("#status").textContent.includes("Neue sichere Einladung erforderlich"));
 assert.equal(await bob.evaluate(()=>window.__pictorustTestSockets.length),4);
 await alice.locator("#people button").last().click();
 await third.waitForFunction(()=>!document.querySelector("#lobby").hidden,null,{timeout:15000});
 assert.equal(await third.locator("#messages .entry").count(),0);
 await alice.locator("#text").fill("Nicht behalten");
 await alice.locator("#exit-internal").click();
 assert.equal(await alice.locator("#text").inputValue(),"");
 assert.equal(await alice.locator("#messages .entry").count(),0);
 assert.equal(await alice.locator("#token").inputValue(),"");
 assert.deepEqual(failures,[]);
 console.log("OpenMLS private rooms with original DS controls: invitation, text, drawings, PDF and authenticated fresh-key recovery passed");
}finally{await browser.close();}
