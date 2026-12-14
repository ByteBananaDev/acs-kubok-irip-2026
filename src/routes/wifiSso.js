'use strict';

const express=require('express');
const wifi=require('../services/wifiGateway');

const router=express.Router();
router.use((_req,res,next)=>{res.set('Cache-Control','no-store, no-cache, must-revalidate');res.set('Pragma','no-cache');next();});

function errorPage(title,text){
  const esc=v=>String(v||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ACS</title><style>html,body{margin:0;min-height:100%;background:#07111f;color:#eef5ff;font-family:system-ui}body{display:grid;place-items:center}.c{width:min(520px,calc(100vw - 36px));padding:28px;border:1px solid #36506f;border-radius:16px;background:#0f1d31;box-sizing:border-box}h1{margin:0 0 10px;font-size:24px}p{color:#aebfd6;line-height:1.55}a{color:#86c8ff}</style></head><body><main class="c"><h1>${esc(title)}</h1><p>${esc(text)}</p></main></body></html>`;
}

router.get('/',(req,res)=>{
  const state=String(req.query.state||'');
  let flow;
  try{ flow=wifi.getSsoFlow(state); }
  catch(e){ return res.status(400).send(errorPage('Wi‑Fi авторизация недействительна',String(e?.message||e))); }

  if(!req.user){
    const next='/wifi-sso?state='+encodeURIComponent(state);
    return res.redirect(303,'/login?next='+encodeURIComponent(next));
  }

  try{
    const approved=wifi.approveSsoFlow(state,req.user);
    const cb=new URL(approved.callback_url);
    cb.searchParams.set('state',approved.state);
    cb.searchParams.set('ticket',approved.ticket);
    return res.redirect(303,cb.toString());
  }catch(e){
    const msg=String(e?.message||e);
    const text=msg.includes('account_setup_required')
      ? 'Сначала завершите настройку аккаунта ACS: смените временный пароль и привяжите email.'
      : msg.includes('device_blocked')
        ? 'Это устройство заблокировано администратором ACS.'
        : 'Не удалось подтвердить доступ к Wi‑Fi.';
    return res.status(403).send(errorPage('Доступ к Wi‑Fi не выдан',text));
  }
});

module.exports=router;
