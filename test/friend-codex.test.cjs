"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
const { wizard } = require("../scripts/friend-ai.cjs");
const { lookupCodex, registeredProgram, defaultFolder, obsoleteConfig, updatedLaunchFile } = require("../scripts/friend-codex.cjs");

const windows = { skip: process.platform!=="win32" || process.arch!=="x64" };
const full = "OpenAI.Codex_26.1209.5187.0_x64__2p2nqsd0c76g0";
const expected = { family:"OpenAI.Codex_2p2nqsd0c76g0",full,directory:"C:\\Program Files\\WindowsApps\\"+full,
  status:"Ok",signature:"Store",architecture:"X64",developer:false };
const fileName = expected.directory+"\\app\\resources\\codex.exe";
const missing = () => { throw Object.assign(Error(), {code:"ENOENT"}); };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),"tg-setup-test-"));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const file=path.join(root,"synthetic-registered-app.exe");
  fs.writeFileSync(file,"fixture only");
  const folder=seat=>defaultFolder(seat,root);
  const program={version:"26.1209.5199.0",file};
  async function simulate(input, changes={}, interactive=true) {
    const actions=[], output=[];
    const operations={
      lookupCodex(){actions.push("lookup");return program;},
      defaultFolder: folder,
      obsoleteConfig: f=>obsoleteConfig(f,missing),
      updatedLaunchFile(...args){actions.push("copy");return updatedLaunchFile(...args);},
      prepare(args){
        actions.push("prepare");
        const setup=args[args.indexOf("--directory")+1];
        fs.mkdirSync(setup);
        fs.writeFileSync(path.join(setup,"agent-launch.json"),"{}");
        return 0;
      },
      check(){actions.push("check");return 0;},
      run(){actions.push("run");return 0;},
      ...changes
    };
    const code=await wizard({interactive,operations,ask:async()=>input.shift(),say:s=>output.push(s),close:()=>actions.push("close")});
    return {code,actions,text:output.join("\n")};
  }
  return {root,folder,program,simulate};
}

test("备用定位只认唯一、正式、可用的 Windows x64 商店版，路径与登记逐字相符",()=>{
  assert.deepEqual(registeredProgram(expected),{file:fileName,version:"26.1209.5187.0"});
  for(const change of [
    {family:"not-openai"}, {signature:"Developer"}, {architecture:"Arm64"}, {developer:true},
    {developer:undefined}, {status:"Disabled"},{full:undefined},{full:full.replace("26.","99999.")},
    {full:"..\\"+full},{full:full+" "},{directory:"D:\\other"},{directory:expected.directory+"\\.."},
  ]) assert.equal(registeredProgram({...expected,...change}),null);
  for(const invalid of [null,"",{},[expected,expected]]) assert.equal(registeredProgram(invalid),null);
  assert.throws(()=>defaultFolder("../A","C:\\temp"));
});

test("查找只使用固定命令、有限等待与最少环境，超时、失败和复数结果不能被使用",windows,()=>{
  let command;
  const found=lookupCodex((exe,args,opts)=>{
    command={exe,args,opts};
    return {status:0,stdout:JSON.stringify(expected)};
  });
  assert.equal(found.file,fileName);
  assert.equal(command.exe,"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.ok(command.args.includes("-NoProfile")&&command.args.includes("-NonInteractive"));
  assert.match(command.args.at(-1),/Get-AppxPackage -Name OpenAI\.Codex/);
  assert.match(command.args.at(-1),/Count -ne 1/);
  assert.doesNotMatch(command.args.at(-1),/AllUsers|Invoke-|Start-Process|Get-ChildItem/);
  assert.ok(command.opts.windowsHide && !command.opts.shell && command.opts.timeout>0 && command.opts.timeout<=10000);
  assert.deepEqual(Object.keys(command.opts.env).sort(),["PATH","PSModulePath","ProgramFiles","SystemRoot","WINDIR"]);
  for (const res of [{status:1,stdout:JSON.stringify(expected)},{status:0,stdout:JSON.stringify([expected])},
    {status:0,stdout:JSON.stringify(expected),error:Error()},{status:0,stdout:"bad"}]) {
    assert.equal(lookupCodex(()=>res),null);
  }
  assert.equal(lookupCodex(()=>{throw Error();}),null);
});

test("本人选择 F 和 D 后分席准备，拒绝不会落盘，重用必须明确选择配置和确认启动",async t=>{
  const {folder,simulate,root}=fixture(t);
  for (const [choice,seat] of [["2","A"],["3","B"]]){
    const start=[choice,"f","D","1"];
    assert.deepEqual((await simulate(["1",seat])).actions,["close"]);
    assert.deepEqual((await simulate([...start,"Y","Y"],{},false)).actions,["close"]);
    assert.deepEqual((await simulate([...start,""])).actions,["lookup","close"]);
    assert.equal(fs.existsSync(folder(seat)),false);
    const prepared=await simulate([...start,"Y",""]);
    assert.equal(prepared.code,0);
    assert.deepEqual(prepared.actions,["lookup","prepare","check","close"]);
    assert.ok(!prepared.text.includes(root));
    assert.ok(fs.existsSync(path.join(folder(seat),"assistant","agent-launch.json")));
    const repeat=await simulate([...start,"Y","Y"]);
    assert.deepEqual(repeat.actions,["lookup","close"]);
    assert.equal(repeat.code,1);
    assert.match(repeat.text,/已存在，未覆盖/);
    assert.deepEqual((await simulate(["1",seat.toLowerCase(),"Y"])).actions,["check","close","run"]);
  }
  assert.notEqual(folder("A"),folder("B"));
  assert.deepEqual((await simulate(["4","F","D","Y"])).actions,["close"]);
});

test("未识别商店版仍能由本人选择程序，不会误用默认结果或泄漏路径",async t=>{
  const {simulate,program,root}=fixture(t);
  const r=await simulate(["2","F",program.file,"D","1","Y",""],{lookupCodex:()=>null});
  assert.equal(r.code,0);
  assert.deepEqual(r.actions,["prepare","check","close"]);
  assert.match(r.text,/未能确认商店版/);
  assert.equal(r.text.includes(root),false);
});

test("商店版升级须原程序明确缺失，另存只改路径，旧目录、档案、会话及启动文件不覆盖",windows,async t=>{
  const {simulate,program,root,folder}=fixture(t);
  const parent=path.join(folder("B"),"assistant");
  fs.mkdirSync(parent,{recursive:true});
  const file=path.join(parent,"agent-launch.json");
  const config={schema:"tokengold.agent.launch.v2",host:"codex",enable_driver:true,executable:fileName,
    cwd:root,managed_package:path.join(parent,"host"),config_cwd:root,instance:{port:7811,state_directory:path.join(parent,"state")}};
  const value=JSON.stringify(config);
  fs.writeFileSync(file,value);
  assert.equal(obsoleteConfig(file,()=>{}),null);
  assert.equal(obsoleteConfig(file,()=>{throw Object.assign(Error(),{code:"EACCES"});}),null);
  const obsolete=obsoleteConfig(file,missing);
  assert.ok(obsolete);
  assert.throws(()=>updatedLaunchFile(obsolete,program,root));
  const copy=path.join(parent,"desktop-"+program.version,"agent-launch.json");
  assert.deepEqual((await simulate(["1","B",""])).actions,["close"]);
  assert.deepEqual((await simulate(["1","B","F",""])).actions,["lookup","close"]);
  assert.equal(fs.existsSync(copy),false);
  assert.deepEqual((await simulate(["1","B","F","Y",""])).actions,["lookup","copy","check","close"]);
  assert.deepEqual(JSON.parse(fs.readFileSync(copy)),{...config,executable:program.file});
  const stat=fs.statSync(copy);
  assert.deepEqual((await simulate(["1","B","F","Y","Y"])).actions,["lookup","copy","check","close","run"]);
  assert.equal(fs.statSync(copy).mtimeMs,stat.mtimeMs);
  fs.writeFileSync(copy,"occupied");
  const blocked=await simulate(["1","B","F","Y","Y"]);
  assert.equal(blocked.code,1);
  assert.deepEqual(blocked.actions,["lookup","copy","close"]);
  assert.equal(fs.readFileSync(copy,"utf8"),"occupied");
  assert.equal(fs.readFileSync(file,"utf8"),value);
  fs.appendFileSync(file," ");
  const newer = {...program,version:"26.1209.5299.0"};
  assert.throws(()=>updatedLaunchFile(obsolete,newer,path.join(root,"private-package")));
  assert.equal(fs.existsSync(path.join(parent,"desktop-"+newer.version)),false);
  assert.equal(fs.existsSync(config.instance.state_directory),false);
});
