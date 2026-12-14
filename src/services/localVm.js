'use strict';

const {spawn} = require('node:child_process');
const path = require('node:path');
const nodeControl = require('./nodeControl');

const SCRIPT = path.resolve(__dirname, '../../tools/vm_local.py');
const NODE_ID = 'vps-local';
let queue = Promise.resolve();

function run(command, payload, timeoutMs=240000){
  return new Promise((resolve,reject)=>{
    const child=spawn('python3',[SCRIPT,'--role','vps',command],{stdio:['pipe','pipe','pipe']});
    let output='', errors='', timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},timeoutMs);
    child.stdout.on('data',chunk=>{output+=chunk;if(output.length>1024*1024)child.kill('SIGKILL');});
    child.stderr.on('data',chunk=>{errors+=chunk;if(errors.length>16384)child.kill('SIGKILL');});
    child.on('error',err=>{clearTimeout(timer);reject(err);});
    child.on('close',code=>{
      clearTimeout(timer);
      let response;try{response=JSON.parse(output);}catch(_){return reject(new Error(timedOut?'local_vm_timeout':'local_vm_invalid_response'));}
      if(code!==0||!response.ok)return reject(new Error(String(response.error||errors||'local_vm_failed').slice(0,500)));
      resolve(response.result);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(payload===undefined?'':JSON.stringify(payload));
  });
}

async function snapshot(){
  const result=await run('snapshot',undefined,45000);
  return {node_id:NODE_ID,online:true,runtime:result.runtime,templates:result.runtime.vm_templates||[],vms:result.vms,
    operations:nodeControl.listOperations(NODE_ID,{limit:100}).filter(op=>op.type.startsWith('vm.'))};
}

function enqueue(command,payload,actor){
  const op=nodeControl.enqueueOperation(NODE_ID,'vm.'+command,payload,actor);
  const perform=()=>run(command,payload).then(result=>nodeControl.applyOperationResults(NODE_ID,[{id:op.id,ok:true,result}]),
    error=>nodeControl.applyOperationResults(NODE_ID,[{id:op.id,ok:false,error:String(error.message||error)}]));
  queue=queue.then(perform,perform);
  return op;
}

async function credentials(name){
  return run('credentials',{name:String(name||'')},45000);
}

function markInterrupted(){
  for(const op of nodeControl.listOperations(NODE_ID,{limit:500}).filter(x=>x.status==='queued'))
    nodeControl.applyOperationResults(NODE_ID,[{id:op.id,ok:false,error:'local_vm_execution_interrupted_check_inventory'}]);
}

module.exports={snapshot,enqueue,credentials,markInterrupted};
