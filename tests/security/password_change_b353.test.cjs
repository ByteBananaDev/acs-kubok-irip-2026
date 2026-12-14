'use strict';
// Real HTTP regression test for Safari password form, mandatory setup,
// bootstrap conversion, Unicode passwords, 2FA, CSRF and session invalidation.
// No production users, credentials, SMTP or servers are used.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const vm=require('node:vm');
const {spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const ROOT=path.resolve(__dirname,'../..');
async function port(){
  const s=net.createServer();await new Promise(ok=>s.listen(0,'127.0.0.1',ok));
  const p=s.address().port;await new Promise(ok=>s.close(ok));return p;
}
function hash(pw){
  const salt=crypto.randomBytes(16).toString('hex');
  return {salt,hash:crypto.scryptSync(pw,salt,64,{N:16384,r:8,p:1}).toString('hex')};
}
test('B353 real account password setup and ordinary change', {timeout:60000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acs-b353-password-'));
  const dataDir=path.join(dir,'update','smoke');
  fs.mkdirSync(dataDir,{recursive:true});
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const address=await port(),base='http://127.0.0.1:'+address;
  const env={...process.env,NODE_ENV:'development',ACS_ENV:'testing',ACS_PRODUCTION:'0',
    ACS_ENV_FILE:path.join(dir,'missing.env'),
    ACS_DATA_DIR:dataDir,ACS_DB_PATH:path.join(dataDir,'acs.db'),
    ACS_LOG_DIR:path.join(dataDir,'logs'),
    ACS_HOST:'127.0.0.1',ACS_PORT:String(address),ACS_PUBLIC_URL:base,
    ACS_COOKIE_SECURE:'0',ACS_FORCE_HTTPS:'0',ACS_SAT_NOTIFY:'0',
    ACS_SPACE_ENABLED:'0',MAIL_TEST_MODE:'1',SMTP_HOST:'',
    ACS_POST2_SCHEDULER_AUTO:'0'};
  const child=spawn(process.execPath,['--no-warnings','server.js'],{cwd:ROOT,env,stdio:['ignore','pipe','pipe']});
  let logs='';
  child.stdout.on('data',b=>{logs+=b});
  child.stderr.on('data',b=>{logs+=b});
  t.after(()=>child.kill('SIGTERM'));
  async function http(method,route,body,cookie,extra={}){
    const res=await fetch(base+route,{
      method,redirect:'manual',
      headers:{accept:'application/json',
        ...(body===undefined?{}:{'content-type':'application/json'}),
        ...(cookie?{cookie}:{}),...extra},
      ...(body===undefined?{}:{body:JSON.stringify(body)})
    });
    const raw=await res.text();
    let json;try{json=JSON.parse(raw)}catch(_){}
    return {status:res.status,json,raw,headers:res.headers,location:res.headers.get('location')};
  }
  let ready=false;
  for(let n=0;n<120;n++){
    if(child.exitCode!==null)throw Error('VPS failed: '+logs.slice(-3500));
    try{if((await http('GET','/api/ready')).status===200){ready=true;break}}catch(_){}
    await new Promise(ok=>setTimeout(ok,100));
  }
  assert.ok(ready,'VPS ready: '+logs.slice(-4000));
  const db=new DatabaseSync(path.join(dataDir,'acs.db'));
  t.after(()=>db.close());
  function insert(name,pw,bootstrap=false){
    const pwd=hash(pw);
    return Number(db.prepare(`INSERT INTO users
      (username,password_hash,password_salt,full_name,email,preset,level,enabled,must_change_password,is_bootstrap,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(name,pwd.hash,pwd.salt,name,
       bootstrap?null:name+'@example.test',
       bootstrap?'admin':'student',bootstrap?30:5,1,1,bootstrap?1:0,
       Math.floor(Date.now()/1000)).lastInsertRowid);
  }
  function cookie(response){return (response.headers.get('set-cookie')||'').split(';')[0]}
  function code(name){
    const pattern=new RegExp('\\[2fa:TEST\\] login code for '+name+': (\\d{6})','g');
    const xs=[...logs.matchAll(pattern)];assert.ok(xs.length,'2FA test code not emitted');return xs.at(-1)[1];
  }
  // Password setup is a separate HTML page and browser-native input checks
  // must not silently suppress our submit handler.
  const page=await http('GET','/account-setup');
  assert.equal(page.status,200);
  assert.match(page.raw,/<form[^>]*id="form"[^>]*novalidate/);
  assert.match(page.raw,/function validateChange/);
  const settings=await http('GET','/settings');
  assert.equal(settings.status,200);
  assert.match(settings.raw,/<form[^>]*id="form"[^>]*novalidate/);
  const userId=insert('b353user','OldPassword0123!');
  let a=await http('POST','/api/login',{username:'b353user',password:'OldPassword0123!'});
  assert.equal(a.status,200);
  assert.equal(a.json.twofa_required,true);
  let verified=await http('POST','/api/login/verify',{challenge_id:a.json.challenge_id,code:code('b353user')});
  assert.equal(verified.status,200);
  let sid=cookie(verified);assert.match(sid,/acs_session=/);
  assert.equal((await http('GET','/api/me',undefined,sid)).json.user.mustChangePassword,true);
  const next='/account-setup?next=/studie';
  const nextPage=await http('GET','/login?next='+encodeURIComponent(next),undefined,sid);
  assert.equal(nextPage.location,'/account-setup?next=%2Fstudie');
  let bad=await http('POST','/api/change-password',{
    current_password:'wrong',new_password:'ПроверкаПароля2026'},sid,{
      origin:base,'sec-fetch-site':'same-origin'});
  assert.equal(bad.status,401);assert.equal(bad.json.error,'invalid_credentials');
  assert.equal((await http('GET','/api/me',undefined,sid)).status,200);
  const cross=await http('POST','/api/change-password',{
    current_password:'OldPassword0123!',new_password:'ПроверкаПароля2026'},sid,{
      origin:'https://cross.example.test','sec-fetch-site':'cross-site'});
  assert.equal(cross.status,403);assert.equal(cross.json.error,'csrf_origin_rejected');
  const ok=await http('POST','/api/change-password',{
    current_password:'OldPassword0123!',new_password:'ПроверкаПароля2026'},sid,{
      origin:base,'sec-fetch-site':'same-origin'});
  assert.equal(ok.status,200,JSON.stringify(ok.json));
  assert.equal(ok.json.ok,true);
  assert.equal(db.prepare('SELECT must_change_password FROM users WHERE id=?').get(userId).must_change_password,0);
  assert.equal((await http('GET','/api/me',undefined,sid)).status,401);
  const old=await http('POST','/api/login',{username:'b353user',password:'OldPassword0123!'});
  assert.equal(old.status,401);
  a=await http('POST','/api/login',{username:'b353user',password:'ПроверкаПароля2026'});
  assert.equal(a.status,200);assert.equal(a.json.twofa_required,true);
  verified=await http('POST','/api/login/verify',{challenge_id:a.json.challenge_id,code:code('b353user')});
  sid=cookie(verified);
  const ordinary=await http('POST','/api/change-password',{
    current_password:'ПроверкаПароля2026',new_password:'AnotherValidPassword2026'},sid,{
      origin:base,'sec-fetch-site':'same-origin'});
  assert.equal(ordinary.status,200);
  assert.equal((await http('GET','/api/me',undefined,sid)).status,401);
  const again=await http('POST','/api/login',{username:'b353user',password:'AnotherValidPassword2026'});
  assert.equal(again.status,200);assert.equal(again.json.twofa_required,true);

  const bootstrapId=insert('b353bootstrap','InitialBootstrap123!',true);
  const first=await http('POST','/api/login',{username:'b353bootstrap',password:'InitialBootstrap123!'});
  assert.equal(first.status,200);
  assert.equal(first.json.user.isBootstrap,true);
  const bootstrapCookie=cookie(first);
  const emailMissing=await http('POST','/api/change-password',{
    current_password:'InitialBootstrap123!',new_password:'НовыйПарольБезопасный2026'},bootstrapCookie,{
      origin:base,'sec-fetch-site':'same-origin'});
  assert.equal(emailMissing.status,400);
  assert.equal(emailMissing.json.error,'bootstrap_email_required');
  const done=await http('POST','/api/change-password',{
    current_password:'InitialBootstrap123!',new_password:'НовыйПарольБезопасный2026',
    email:'bootstrap@example.test'},bootstrapCookie,{origin:base,'sec-fetch-site':'same-origin'});
  assert.equal(done.status,200,JSON.stringify(done.json));
  assert.equal(done.json.bootstrap_completed,true);
  const account=db.prepare('SELECT must_change_password,is_bootstrap,email FROM users WHERE id=?').get(bootstrapId);
  assert.equal(account.must_change_password,0);
  assert.equal(account.is_bootstrap,0);
  assert.equal(account.email,'bootstrap@example.test');
  assert.equal((await http('GET','/api/me',undefined,bootstrapCookie)).status,401);
  const second=await http('POST','/api/login',{username:'b353bootstrap',password:'НовыйПарольБезопасный2026'});
  assert.equal(second.status,200);
  assert.equal(second.json.twofa_required,true,'bootstrap cannot bypass future 2FA');
});
test('nested password setup redirects are same-origin and preserve only allowed destinations',()=>{
 const login=fs.readFileSync(path.join(ROOT,'public/login.html'),'utf8');
 const source=login.slice(login.indexOf('function safeNext()'),login.indexOf('// Complete temporary-password setup'));
 assert.ok(source.includes("new URL(v, location.origin)"));
 const safeNext=vm.runInNewContext(source+'; safeNext', {URL,URLSearchParams,
   location:{origin:'https://acs.example.test',search:'?next='+encodeURIComponent('/account-setup?next=/nas')}});
 assert.equal(safeNext(),'/account-setup?next=%2Fnas');
 const unsafe=vm.runInNewContext(source+'; safeNext', {URL,URLSearchParams,
   location:{origin:'https://acs.example.test',search:'?next='+encodeURIComponent('/account-setup?next=https://evil.test')}});
 assert.equal(unsafe(),'/dashboard');
});
