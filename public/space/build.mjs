import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
const here=path.dirname(new URL(import.meta.url).pathname), out=process.argv[2]?path.resolve(process.argv[2]):path.join(here,'dist');
fs.rmSync(out,{recursive:true,force:true}); fs.mkdirSync(out,{recursive:true});
for(const f of ['index.html','app.js','map-core.mjs','style.css','cesium-base.js','acs-space-client.mjs','track-trace.mjs']) fs.copyFileSync(path.join(here,f),path.join(out,f));
if(fs.existsSync(path.join(here,'models'))) fs.cpSync(path.join(here,'models'),path.join(out,'models'),{recursive:true});
const cesium=path.join(here,'node_modules','cesium','Build','Cesium');
if(!fs.existsSync(cesium)) throw Error('Run npm install --no-save cesium@1.146.0 in space-web first');
fs.cpSync(cesium,path.join(out,'cesium'),{recursive:true});
fs.mkdirSync(path.join(out,'third-party'),{recursive:true});
for(const f of ['CESIUM_LICENSE.md','CESIUM_ThirdParty.json','CESIUM_ThirdParty.extra.json']) fs.copyFileSync(path.join(here,f),path.join(out,'third-party',f));
for(const f of ['index.html','app.js','map-core.mjs','style.css','cesium-base.js','acs-space-client.mjs']) {
  const p=path.join(out,f); fs.writeFileSync(p+'.gz',zlib.gzipSync(fs.readFileSync(p),{level:9}));
}
console.log(out);
