// In-memory login throttling. Nginx rate limits remain recommended as an outer layer.
'use strict';
const WINDOW_MS=Number(process.env.ACS_LOGIN_WINDOW_SEC || 900)*1000;
const MAX=Number(process.env.ACS_LOGIN_MAX_ATTEMPTS || 8);
const BLOCK_MS=Number(process.env.ACS_LOGIN_BLOCK_SEC || 900)*1000;
const buckets=new Map();
function key(ip,user='') { return `${ip||'-'}|${String(user).toLowerCase()}`; }
function get(k) { const now=Date.now(); let b=buckets.get(k); if(!b||now-b.first>WINDOW_MS){b={first:now,count:0,blockedUntil:0};buckets.set(k,b);} return b; }
function check(ip,user) { const b=get(key(ip,user)); const now=Date.now(); return b.blockedUntil>now ? {allowed:false,retryAfterSec:Math.ceil((b.blockedUntil-now)/1000)} : {allowed:true}; }
function failure(ip,user) { const b=get(key(ip,user)); b.count++; if(b.count>=MAX) b.blockedUntil=Date.now()+BLOCK_MS; }
function success(ip,user) { buckets.delete(key(ip,user)); }
function middleware(req,res,next) { const r=check(req.ip,req.body?.username); if(!r.allowed){res.set('Retry-After',String(r.retryAfterSec));return res.status(429).json({error:'login_rate_limited',retry_after_sec:r.retryAfterSec});} next(); }
module.exports={check,failure,success,middleware,_buckets:buckets};
