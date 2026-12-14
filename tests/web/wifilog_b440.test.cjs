'use strict';
// B440 WIFILOG1: the Wi-Fi journal - HUB gateway events land in wifi_audit (only known names, short text), device
// block/unblock is recorded with the admin, and the journal comes back with who and which device.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'acs-wifi-log-'));
Object.assign(process.env,{ACS_DATA_DIR:tmp,ACS_DB_PATH:path.join(tmp,'acs.db'),ACS_BACKUP_DIR:path.join(tmp,'backups'),ACS_WIFI_CODE_SECRET:'W'.repeat(64),ACS_PUBLIC_URL:'https://radio.rtymirea.ru',NODE_ENV:'test',ACS_ENV:'testing',ACS_PRODUCTION:'0'});
const {applySchema,hashPassword}=require('../../src/db/migrate');
applySchema();
const db=require('../../src/db');
const wifi=require('../../src/services/wifiGateway');
try{
  wifi.ensureDefaults();
  const pw=hashPassword('test-wifi-log-password-440');
  const admin=Number(db.prepare(`INSERT INTO users(username,password_hash,password_salt,full_name,email,preset,level,enabled,must_change_password,is_bootstrap,created_at)
    VALUES('wifi-admin',?,?,'Admin','a@example.test','admin',30,1,0,0,?)`).run(pw.hash,pw.salt,Math.floor(Date.now()/1000)).lastInsertRowid);
  const t=Math.floor(Date.now()/1000);
  const gid=wifi.reportGateway('hub-01',{gateway:{id:'hub-01-wifi',status:'online'},events:[
    {ts:t-30,action:'device.join',mac:'66:7A:5E:FD:39:22',ip:'192.168.50.179',detail:{hostname:'Georgys-MacBook'}},
    {ts:t-20,action:'portal.check',mac:'66:7a:5e:fd:39:22',ip:'192.168.50.179',detail:{host:'captive.apple.com',path:'/hotspot-detect.html',ua:'CaptiveNetworkSupport'.repeat(20)}},
    {ts:t-10,action:'anon.accept',mac:'66:7a:5e:fd:39:22',ip:'192.168.50.179',detail:{rate_mbps:2,used_bytes:0,'bad key!':1,nested:{x:1}}},
    {ts:t,action:'shell.exec',mac:'66:7a:5e:fd:39:22',detail:{cmd:'rm -rf /'}},
    {ts:t-99999999,action:'gateway.vps_lost',detail:{error:'timeout'}},
  ]});
  assert.equal(gid,'hub-01-wifi');
  const rows=wifi.listAudit(50);
  const acts=rows.map(r=>r.action);
  assert(!acts.includes('shell.exec'),'unknown actions are not stored');
  for(const a of ['device.join','portal.check','anon.accept','gateway.vps_lost']) assert(acts.includes(a),a);
  const join=rows.find(r=>r.action==='device.join');
  assert.equal(join.device_mac,'66:7a:5e:fd:39:22');
  assert.equal(join.device_hostname,'Georgys-MacBook','device.join fills the device name');
  assert.equal(join.detail.ip,'192.168.50.179');
  const chk=rows.find(r=>r.action==='portal.check');
  assert(chk.detail.ua.length<=160);
  const acc=rows.find(r=>r.action==='anon.accept');
  assert.deepEqual(Object.keys(acc.detail).sort(),['ip','rate_mbps','used_bytes'],'only plain short fields');
  const lost=rows.find(r=>r.action==='gateway.vps_lost');
  assert(lost.ts>=t-7*86400,'old timestamps are clamped');
  wifi.setDeviceBlocked('66:7a:5e:fd:39:22',true,admin);
  wifi.setDeviceBlocked('66:7a:5e:fd:39:22',false,admin);
  const adm=wifi.listAudit(10).filter(r=>r.action.startsWith('device.'));
  assert.deepEqual(adm.slice(0,2).map(r=>[r.action,r.actor_name]),[['device.unblock','wifi-admin'],['device.block','wifi-admin']]);
  const html=fs.readFileSync(path.join(__dirname,'../../public/wifi.html'),'utf8');
  assert.match(html,/data-tab="log">Журнал</);
  assert.match(html,/'portal\.check':\['Устройство проверило связь/);
  assert.match(html,/api\('\/audit\?limit=1000'\)/);
  console.log('wifilog_b440 ok');
}finally{ try{db.close?.();}catch{} fs.rmSync(tmp,{recursive:true,force:true}); }
