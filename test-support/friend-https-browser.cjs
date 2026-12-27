"use strict";

// Rehearse the Windows friend's package over HTTPS without creating any
// public endpoint. No host trust settings, browser profiles or model accounts.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash, X509Certificate } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const http = require("node:http");
const https = require("node:https");
const { run } = require("./friend-session-browser.cjs");

async function rehearse(out, work, mode) {
  const certPath = path.join(work, "certificate.pem");
  assert.equal(process.env.NODE_EXTRA_CA_CERTS, certPath);
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, "0");
  const cert = fs.readFileSync(certPath);
  const x509 = new X509Certificate(cert);
  assert.equal(x509.checkIP("127.0.0.1"), "127.0.0.1");
  const spki = createHash("sha256").update(x509.publicKey.export({type:"spki", format:"der"})).digest("base64");
  let table, origin, pages = 0, actions = 0, wrong = 0;
  const agents = new Map();
  const proxy = https.createServer({cert, key:fs.readFileSync(path.join(work,"key.pem"))}, (req,res)=>{
    if (!table || !req.socket.encrypted || req.headers.host !== new URL(origin).host ||
        req.socket.remoteAddress !== "127.0.0.1" || !/^\/(?!\/)/.test(req.url)) {
      wrong++;
      res.writeHead(403).end();
      return;
    }
    const url = req.url.split("?")[0];
    if (url === "/") pages++;
    if (req.method==="POST" && !url.startsWith("/api/model/")) {
      actions++;
      if (req.headers.origin!==origin) wrong++;
    }
    // Only counts survive. Never pass through arbitrary hosts or log credentials.
    const token = req.headers["x-tokengame-model-token"];
    let agent, command;
    if (token && (url==="/api/model/check" || url==="/api/model/command")) {
      if (!agents.has(token)) agents.set(token,{checks:0,claims:0,starts:0,resolves:0});
      agent=agents.get(token);
      if (url==="/api/model/check") command="checks";
      else {
        let buffer="", size=0;
        req.on("data", chunk=>{size+=chunk.length;if(size<=4096) buffer+=chunk;});
        req.once("end",()=>{
          try {
            const name=size<=4096 && JSON.parse(buffer).command;
            command={"ai.take_intents":"claims","ai.start":"starts","ai.resolve":"resolves"}[name];
            if(!command) wrong++;
          } catch { wrong++; }
          buffer="";
        });
      }
    }
    const upstream = http.request({hostname:"127.0.0.1",port:table.port,path:req.url,method:req.method,
      headers:{...req.headers,host:table.host,connection:"close"}}, result=>{
      if (agent && command && result.statusCode === 200) agent[command]++;
      res.writeHead(result.statusCode,result.headers);
      result.pipe(res);
    });
    upstream.on("error",()=>{if(!res.headersSent) res.writeHead(502);res.end();});
    upstream.setTimeout(8000,()=>upstream.destroy());
    req.once("aborted",()=>upstream.destroy());
    req.pipe(upstream);
  });
  await new Promise((resolve,reject)=>{
    proxy.once("error",reject);
    proxy.listen(0,"127.0.0.1",resolve);
  });
  origin="https://127.0.0.1:"+proxy.address().port;
  try {
    await run(out, mode, {
      origin, spki,
      forwardTo(address) {
        assert.match(address,/^http:\/\/127\.0\.0\.1:\d+$/);
        table=new URL(address);
      },
      evidence() {
        const per_agent=[...agents.values()];
        const turns=mode==="--natural" ? 3 : mode==="--series" ? 10 : 1;
        return {pages,actions,connections:per_agent.length,per_agent,
          checks:per_agent.reduce((n,a)=>n+a.checks,0),
          commands:per_agent.reduce((n,a)=>n+a.starts+a.resolves,0),
          origins_verified:actions>0 && !wrong && per_agent.every(a=>a.checks>0 &&
            a.starts===turns && a.resolves===turns && a.claims>=a.starts)};
      }
    });
  } finally {
    agents.clear();
    await new Promise(resolve=>{proxy.close(resolve);proxy.closeAllConnections();});
    assert.equal(proxy.listening,false);
  }
}

function main(out, openssl, mode) {
  assert.ok(out && !fs.existsSync(out));
  assert.ok(!mode || ["--series","--follow","--natural"].includes(mode));
  assert.ok(path.isAbsolute(openssl) && fs.statSync(openssl).isFile());
  const root=fs.realpathSync(os.tmpdir());
  const work=fs.mkdtempSync(path.join(root,"tg-pair-tls-"));
  try {
    const cert=path.join(work,"certificate.pem");
    const make=spawnSync(openssl,["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN=TokenGold local rehearsal","-addext","subjectAltName=IP:127.0.0.1",
      "-keyout",path.join(work,"key.pem"),"-out",cert],{windowsHide:true,stdio:"ignore",timeout:15000});
    assert.equal(make.status,0,"temporary_certificate_failed");
    const child=spawnSync(process.execPath,[__filename,"--child",out,work,...(mode?[mode]:[])],
      {stdio:"inherit",windowsHide:true,env:{...process.env,NODE_EXTRA_CA_CERTS:cert}});
    assert.equal(child.status,0,"https_rehearsal_failed");
  } finally {
    assert.equal(path.dirname(fs.realpathSync(work)),root);
    assert.match(path.basename(work),/^tg-pair-tls-\w{6}$/);
    for (const file of ["certificate.pem","key.pem"]) fs.rmSync(path.join(work,file),{force:true});
    fs.rmdirSync(work);
    console.log("temporary_certificate_removed");
  }
}

if (require.main===module) {
  const [first,...args]=process.argv.slice(2);
  if (first==="--child") rehearse(...args).catch(e=>{
    console.error(e.name, e.stack?.match(/friend-https-browser\.cjs:(\d+)/)?.[1] ?? "setup");
    process.exitCode=1;
  });
  else main(first,...args);
}
