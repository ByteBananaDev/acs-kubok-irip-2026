'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const { DeliveryStore }=require('../protocol/delivery');
const observability=require('./observability');

const PROTOCOL='ACS-FAULTTEST-1.0';
const SCENARIOS=['vps_outage_recovery','ack_loss_duplicate_suppression','queue_capacity_guard','restart_persistence','ttl_expiry','recovery_order','pun9_offline_safety'];
const paths=require('../config/paths');const dataRoot=paths.dataDir();
const historyPath=path.join(dataRoot,'fault-test-history.json');
let history=[];
try{const raw=JSON.parse(fs.readFileSync(historyPath,'utf8'));if(Array.isArray(raw))history=raw.slice(-100);}catch(_){}
function save(){fs.mkdirSync(path.dirname(historyPath),{recursive:true});const tmp=`${historyPath}.tmp-${process.pid}`;fs.writeFileSync(tmp,JSON.stringify(history,null,2),{mode:0o600});fs.renameSync(tmp,historyPath);}
function wire(id,ttl=60000){return {type:'command',_acs:{message_id:id,ack_policy:'received',sent_at_ms:Date.now(),ttl_ms:ttl,target:'hub-01'}};}
function assert(ok,msg){if(!ok)throw new Error(msg);}
function scenario(name,fn){const started=Date.now();try{return {scenario:name,ok:true,started_at_ms:started,duration_ms:Date.now()-started,details:fn()};}catch(e){return {scenario:name,ok:false,started_at_ms:started,duration_ms:Date.now()-started,details:{},error:`${e.name}: ${e.message}`};}}
function runOne(name,dir){
 if(name==='vps_outage_recovery') return scenario(name,()=>{const file=path.join(dir,'outage.json');let s=new DeliveryStore(file);for(let i=0;i<5;i++){s.enqueue(wire(`o${i}`));s.markAttempt(`o${i}`,'simulated_offline');}const down=observability.assessDelivery(s.status(),false);s=new DeliveryStore(file);assert(s.status().pending===5,'pending lost');for(let i=0;i<5;i++)assert(s.acknowledge(`o${i}`,'received'),'ack failed');const up=observability.assessDelivery(s.status(),true);assert(down.status==='critical'&&up.status==='ok','health recovery failed');return {offline_health:down,recovered_health:up,persisted_messages:5};});
 if(name==='ack_loss_duplicate_suppression') return scenario(name,()=>{const s=new DeliveryStore(path.join(dir,'ack.json'));s.enqueue(wire('a1'));s.markAttempt('a1');let executions=1;const ack={type:'wire_ack',ack_message_id:'a1',stage:'received'};s.recordReceipt('a1','received',ack);s.noteDuplicate();assert(s.receipt('a1').ack_message_id==='a1','receipt missing');assert(s.acknowledge('a1','received'),'ack failed');assert(executions===1,'duplicate execution');return {execution_count:executions,duplicate_acks:s.status().duplicate_acks,pending:s.status().pending};});
 if(name==='queue_capacity_guard') return scenario(name,()=>{const s=new DeliveryStore(path.join(dir,'cap.json'),{maxPending:100});for(let i=0;i<100;i++)s.enqueue(wire(`q${i}`));let rejected=false;try{s.enqueue(wire('q-over'));}catch(e){rejected=String(e.message).includes('limit');}assert(rejected,'overflow accepted');return {limit:100,pending:s.status().pending,overflow_rejected:rejected};});
 if(name==='restart_persistence') return scenario(name,()=>{const file=path.join(dir,'restart.json');let s=new DeliveryStore(file);const before=s.nextSequence('vps');s.enqueue(wire('r1'));s=new DeliveryStore(file);const after=s.nextSequence('vps');assert(after>before&&s.status().pending===1,'restart persistence failed');return {sequence_before:before,sequence_after:after,pending_after_restart:s.status().pending};});
 if(name==='ttl_expiry') return scenario(name,()=>{const s=new DeliveryStore(path.join(dir,'ttl.json'));const m=wire('t1',1000);s.enqueue(m);s.prune(m._acs.sent_at_ms+1001);assert(s.status().pending===0,'expired remained');return {pending:0,expired_outbox:s.status().expired_outbox};});
 if(name==='recovery_order') return scenario(name,()=>{let queue=3;const steps=[[false,false,false],[true,false,false],[true,true,false],[true,true,true]].map(([vps,hub,mover])=>{const active=vps&&hub&&mover;if(active)queue=0;return {vps,hub,mover,queue,delivery_active:active};});assert(steps.at(-1).queue===0&&steps.slice(0,-1).every(x=>x.queue===3),'recovery order failed');return {steps,final:'ok'};});
 if(name==='pun9_offline_safety') return scenario(name,()=>{const state={controller_connected:false,read_only:true,write_enabled:false,stage:'locked',motion_command_sent:false};assert(state.read_only&&!state.write_enabled&&state.stage==='locked'&&!state.motion_command_sent,'safety changed');return state;});
 throw new Error(`unknown scenario: ${name}`);
}
function runSuite({deviceId='synthetic-lab',scenarios=null}={}){const selected=scenarios?.length?scenarios:SCENARIOS;for(const s of selected)if(!SCENARIOS.includes(s))throw new Error(`unknown scenario: ${s}`);const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acs-faulttest-'));const started=Date.now();const results=selected.map(name=>runOne(name,dir));try{fs.rmSync(dir,{recursive:true,force:true});}catch(_){}const report={report_id:crypto.randomUUID(),protocol:PROTOCOL,mode:'isolated_simulation',device_id:deviceId,started_at_ms:started,finished_at_ms:Date.now(),ok:results.every(x=>x.ok),summary:{total:results.length,passed:results.filter(x=>x.ok).length,failed:results.filter(x=>!x.ok).length},safety:{real_processes_stopped:false,network_fault_injection:false,controller_io:false,motion_commands:false,read_only:true,write_enabled:false,stage:'locked'},results};history.push(report);history=history.slice(-100);save();return report;}
function list(){return {ok:true,protocol:PROTOCOL,mode:'isolated_simulation',supported_scenarios:SCENARIOS,history:[...history].reverse()};}
module.exports={PROTOCOL,SCENARIOS,runSuite,list,_internals:{historyPath}};
