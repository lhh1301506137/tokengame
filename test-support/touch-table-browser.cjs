"use strict";
// 浏览器触摸输入和可视区域缩小，不能代替实体设备的输入法、刘海或系统工具栏。
const assert=require("node:assert/strict");
const path=require("node:path");
const frames=p=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
async function geometry(p, selectors) {
  return p.evaluate(selectors=>{
    const v=visualViewport;
    const viewport=[v.offsetLeft,v.offsetTop,v.width,v.height];
    const field=document.querySelector(".play-field"), box=field.getBoundingClientRect();
    function inspect(n){
      const b=n.getBoundingClientRect();
      const hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);
      const inside=(x,y,w,h)=>b.width>0 && b.height>0 && b.left>=x-1 && b.top>=y-1 && b.right<=x+w+1 && b.bottom<=y+h+1;
      const shown=inside(...viewport)&&n.contains(hit)&&(!field.contains(n) ||
        getComputedStyle(field).overflowY==="visible" || inside(box.x,box.y,box.width,box.height));
      return {shown,box:[b.x,b.y,b.width,b.height].map(Math.round)};
    }
    const items=Object.fromEntries(Object.entries(selectors).map(([k,s])=>[k,Array.from(document.querySelectorAll(s),inspect)]));
    return {width:innerWidth,height:innerHeight,viewport,focus:document.activeElement.id,
      overflow:document.documentElement.scrollWidth>innerWidth+1,items};
  },selectors);
}
async function testTouch({pages,first,views,dir,report,row,game,move,state,handReady}) {
  const p=pages[first], total=pages.length;
  const input=p.locator("#say-text"), draft="这是只编辑不发送的草稿";
  const editor=p.locator("#raise-amount");
  const checks=row.touch=[];
  const actions=row.submissions=[];
  row.chatSubmissions=0;
  pages.forEach((page,index)=>page.on("request",r=>{
    if(new URL(r.url()).pathname!=="/api/action")return;
    const {command,params}=r.postDataJSON();
    if(command==="chat.say")row.chatSubmissions++;
    if(command==="hand.act")actions.push({index,action:params.action,amount:params.amount});
  }));
  const issue=(key,reason)=>report.issues.push([row.key,key,reason]);
  async function resize(width,height){
    await p.setViewportSize({width,height});await frames(p);
  }
  async function measure(label,selectors,photo=true){
    row.phase=label;
    await frames(p);
    const info=await geometry(p,selectors);
    checks.push({label,...info});
    const errors=Object.entries(info.items).filter(([,ns])=>!ns.length||ns.some(n=>!n.shown)).map(([k])=>k);
    if(info.overflow)errors.push("overflow");
    if(errors.length)issue(label,errors);
    if(photo && (total===4 || errors.length || label.endsWith("568"))){
      const file=row.key+"-"+label+".png";
      await p.screenshot({path:path.join(dir,file),animations:"disabled",maskColor:"#32483d",
        mask:[p.locator("#invite-code:visible,#join-code:visible,#player-id:visible,.seat-hole [data-rank]")]});
      report.pictures.push(file);
    }
    return info;
  }
  const controls={board:".board-area",hand:'.seat[data-viewer="true"] .seat-hole',
    clock:"#action-deadline",actions:"#action-buttons button"};
  const landscape={...controls,opponents:'.seat:not([data-viewer="true"]) .seat-player',
    names:".seat-name",stacks:".seat-chips > :first-child",...(game==="holdem"?{wagers:".seat-wager:not([hidden])"}:{})};
  const chat={text:"#say-text",send:"#say-submit",back:"#return-to-action"};
  const size={amount:"#raise-amount",slider:"#raise-slider",confirm:"#raise-submit",presets:"#raise-presets button"};
  const menus=p.locator("#seats .seat-chat-menu");
  assert.equal(await menus.count(),total-1);
  await resize(1280,980);
  for(let i=0;i<total-1;i++){
    const menu=menus.nth(i);
    await menu.locator("summary").tap();
    await menu.locator("button").first().waitFor();
    await measure("desktop-menu-"+i,{menu:".seat-chat-menu[open] button",title:".seat-chat-menu[open] .seat-hide-title"});
    await p.keyboard.press("Escape");
    assert.equal(await menu.evaluate(n=>n.open),false);
  }
  await resize(320,640);
  for(let i=0;i<total-1;i++){
    const menu=menus.nth(i);
    await menu.locator("summary").tap();
    await menu.locator("button").first().waitFor();
    await measure("menu-"+i,{...controls,menu:".seat-chat-menu[open] button",title:".seat-chat-menu[open] .seat-hide-title"});
    const owner=await menu.evaluate(n=>n.closest(".seat").querySelector(".seat-name").textContent);
    if(!(await menu.locator(".seat-hide-title").innerText()).includes(owner))issue(row.phase,"caption");
    await p.locator(".game-heading").tap({position:{x:3,y:3}});
    if(await menu.evaluate(n=>n.open)){issue(row.phase,"outside");await menu.locator("summary").tap();}
  }
  await p.locator(".play-options summary").tap();
  await p.locator("#table-focus").tap();
  const summary=menus.first().locator("summary");
  await summary.tap();
  await summary.press("Escape");
  if(!await p.locator(".playing-focus").count() || !await summary.evaluate(n=>n===document.activeElement && !n.parentElement.open))issue("escape","nested");
  if(await p.locator(".playing-focus").count()){
    await p.locator(".play-options summary").tap();await p.locator("#table-focus").tap();
  }
  row.phase="menu-identity";
  await summary.tap();
  const menu=menus.first(), seatButton=menu.locator('[data-hide-target="seat"]');
  const originalLabel=await menu.locator(".seat-hide-title").innerText();
  assert.match(originalLabel,/长昵称的测试牌友/);
  await seatButton.tap();
  await menu.locator('[data-hide-target="seat"][aria-pressed="true"]').waitFor();
  const hiddenLabel=await menu.locator(".seat-hide-title").innerText();
  assert.match(hiddenLabel,/^第 \d 席$/);
  assert.ok(!(await summary.getAttribute("aria-label")).includes("长昵称"));
  await resize(667,375);
  await measure("hidden-667",{menu:".seat-chat-menu[open] button",title:".seat-chat-menu[open] .seat-hide-title"});
  await seatButton.tap();
  await menu.locator('[data-hide-target="seat"][aria-pressed="false"]').waitFor();
  assert.equal(await menu.locator(".seat-hide-title").innerText(),originalLabel);
  await summary.tap();
  row.menuPrivacy=true;
  await resize(390,844);
  await p.locator("#open-table-chat").tap();
  await input.tap();
  await p.keyboard.insertText(draft);
  await p.keyboard.press("ArrowLeft");
  await p.keyboard.press("Shift+ArrowLeft");
  const selection=()=>input.evaluate(n=>[document.activeElement===n,n.value,n.selectionStart,n.selectionEnd,n.selectionDirection]);
  const original=await selection();
  assert.ok(original[0] && original[1]===draft && original[2]!==original[3]);
  for(const [w,h] of [[390,415],[844,390],[568,320],[320,360]]) {
    await resize(w,h);
    const name="typing-"+w;
    await measure(name,chat);
    if(JSON.stringify(original)!==JSON.stringify(await selection()))issue(name,"selection");
  }
  for(const [w,h] of [[844,390],[667,375],[568,320],[390,460]]){
    await resize(w,h);
    await p.locator("#return-to-action").tap();
    const label="back-"+w;
    const info=await measure(label,w>=540?landscape:controls);
    if(info.focus!=="actions" || await input.inputValue()!==draft)issue(label,"focus");
    if(w!==390)await p.locator("#open-table-chat").tap();
  }
  if(game==="holdem"){
    await p.locator('#action-buttons [data-action="raise"]').tap();
    await editor.tap();await editor.fill("9");
    for(const [w,h] of [[390,410],[844,390],[667,375],[568,320],[320,384],[390,844]]){
      await resize(w,h);
      const label="editing-"+w+"-"+h;
      const info=await measure(label,{...(w>=540?landscape:controls),...size});
      if(info.focus!=="raise-amount" || await editor.inputValue()!=="9")issue(label,"draft");
    }
  }
  row.phase="confirm";
  const after=await state(p);
  assert.ok(after.hand.hand_id===views[first].hand.hand_id && after.hand.revision===views[first].hand.revision);
  assert.equal(actions.length,0);
  assert.equal(row.chatSubmissions,0);
  const opening=game==="holdem"?"raise":"raise_stake";
  await move(first,opening);
  assert.equal(actions.length,1);
  assert.equal(actions[0].index,first);
  assert.equal(actions[0].action,opening);
  if(game==="holdem")assert.equal(actions[0].amount,9);
  await Promise.all(pages.map(page=>page.tap("#sitout-toggle")));
  for(let i=1;i<total;i++){
    const next=(first+i)%total;
    await pages[next].waitForFunction(()=>JSON.parse(window.render_game_to_text()).action_panel.is_actor);
    await move(next,"fold");
  }
  await Promise.all(pages.map(page=>handReady(page,"complete")));
  const done=await Promise.all(pages.map(state)), stack=v=>v.seats.map(s=>s.stack);
  assert.ok(done.every(v=>v.hand.hand_id===after.hand.hand_id && stack(v).reduce((s,n)=>s+n,0)===200*total &&
    stack(v).join()===stack(done[0]).join()));
  assert.equal(await input.inputValue(),draft);
  assert.equal(row.chatSubmissions,0);
  assert.equal(actions.length,total);
  for(let i=1;i<total;i++){
    assert.equal(actions[i].index,(first+i)%total);
    assert.equal(actions[i].action,"fold");
  }
  row.confirmed=actions.filter(a=>a.index===first).length;
}
module.exports={testTouch};
