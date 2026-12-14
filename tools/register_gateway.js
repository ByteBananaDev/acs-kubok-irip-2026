#!/usr/bin/env node
'use strict';
const fs=require('node:fs');
const path=require('node:path');
require('../src/config/env').load();
const nc=require('../src/services/nodeControl');

function arg(name,def=null){
  const i=process.argv.indexOf(name);
  return i>=0 ? process.argv[i+1] : def;
}
const nodeId=arg('--node-id','gateway-selectel-01');
const out=path.resolve(arg('--out','/tmp/acs-gateway-fleet.json'));
const vpsUrl=String(arg('--vps-url','http://10.70.0.2:39999')).replace(/\/+$/,'');
const rotate=process.argv.includes('--rotate');

if(!/^[A-Za-z0-9._:-]{1,120}$/.test(nodeId))throw new Error('node_id_invalid');
if(!/^http:\/\/10\.70\.0\.2(?::\d+)?$/.test(vpsUrl))throw new Error('gateway_vps_url_must_use_wireguard_vps');

const status=nc.nodeAuthStatus(nodeId);
if(status.configured && !rotate)throw new Error('gateway_node_already_registered_use_rotate');
const token=nc.issueNodeBootstrapToken(nodeId,'acs-gateway-bootstrap').node_token;
const cfg={
  display_name:'ACS Gateway',
  node_id:nodeId,
  vps_url:vpsUrl,
  node_token:token,
  update_channel:'stable',
  auto_update_enabled:true,
  update_check_seconds:300,
};
fs.mkdirSync(path.dirname(out),{recursive:true});
fs.writeFileSync(out,JSON.stringify(cfg,null,2)+'\n',{mode:0o600});
try{fs.chmodSync(out,0o600);}catch(_){}
console.log('GATEWAY_NODE_REGISTERED='+nodeId);
console.log('CLIENT_FILE='+out);
console.log('VPS_URL='+vpsUrl);
console.log('TOKEN_NOT_PRINTED=1');
