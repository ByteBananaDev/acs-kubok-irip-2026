// Fresh science-only database. Operational tables and free-form JSON are never copied.
'use strict';
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const inputs=require('./computeInputs');
function exportData(destPath,{userId,datasetIds=[]}={}){
  const rows=inputs.datasetsFor(userId,datasetIds);
  const fd=fs.openSync(destPath,'wx',0o600);fs.closeSync(fd);
  const d=new DatabaseSync(destPath);
  try{
    d.exec('CREATE TABLE science_schema(version INTEGER NOT NULL); INSERT INTO science_schema VALUES(1); CREATE TABLE input_datasets(id INTEGER PRIMARY KEY,stored_name TEXT NOT NULL,size INTEGER NOT NULL);');
    const ins=d.prepare('INSERT INTO input_datasets VALUES(?,?,?)');
    for(const r of rows) ins.run(r.id,r.stored_name,Number(r.size));
  } catch(e){d.close();fs.rmSync(destPath,{force:true});throw e;}
  d.close();fs.chmodSync(destPath,0o440);return destPath;
}
module.exports={exportData};
