import { request } from './api.js?v=20261129-1';

const choiceKey = 'xsimple-marketing-choice';
const campaignKey = 'xsimple-marketing-campaign';
const pendingKey = 'xsimple-marketing-withdrawals';
const fields = ['utm_source','utm_medium','utm_campaign','utm_content','utm_term'];
function read(store, key, fallback) {
  try { return JSON.parse(window[store].getItem(key)) ?? fallback; } catch { return fallback; }
}
function save(store, key, value) {
  try { window[store].setItem(key, JSON.stringify(value)); } catch {}
}

let choice = read('localStorage', choiceKey, {});
let pixel = '';
let initialized = false;
let pageSeen = false;
let pricingSeen = false;
let observer;
let campaign = {};
let syncing = false;
export const hasChoice = () => ['accept','reject'].includes(choice.status);
const allowed = () => !!pixel && choice.status === 'accept' && !!choice.id;

function captureCampaign() {
  if (!allowed()) return;
  const params = new URLSearchParams(location.search);
  const previous = read('sessionStorage', campaignKey, {});
  campaign = previous.id === choice.id ? previous.data || {} : {};
  if (fields.some(k => params.has(k))) {
    campaign = Object.fromEntries(fields.filter(k => params.get(k)).map(k => [k,params.get(k).slice(0,150)]));
  }
  const click = params.get('fbclid');
  if (click && /^[\w.-]{1,390}$/.test(click) && !campaign.fbc?.endsWith('.'+click)) {
    campaign.fbc = 'fb.1.' + Date.now() + '.' + click;
  }
  save('sessionStorage',campaignKey,{id:choice.id,data:campaign});
}

export function attribution() {
  if (!allowed()) return {consent:false};
  const cookies = Object.fromEntries(document.cookie.split('; ').map(v => v.split(/=(.*)/s).slice(0,2)));
  return {...campaign, consent:true, choice_id:choice.id, fbp:cookies._fbp, fbc:campaign.fbc || cookies._fbc};
}

export function track(name, data={}, id=crypto.randomUUID()) {
  if (!allowed() || !initialized || !id) return;
  // Extensions may disable the Pixel between initialization and a paid action.
  try { window.fbq?.('track', name, data, {eventID:id}); } catch {}
}

function activate() {
  if (!allowed()) return;
  if (!choice.used) {
    choice = {...choice,used:true};
    save('localStorage',choiceKey,choice);
  }
  captureCampaign();
  if (!initialized) {
    const fbq = function(...args) {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    };
    fbq.queue = []; fbq.push = fbq; fbq.loaded = true; fbq.version = '2.0';
    window.fbq = window._fbq = fbq;
    fbq('consent','grant');
    fbq('set','autoConfig',false,pixel);
    fbq('init',pixel);
    const script = document.createElement('script');
    script.async = true; script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.append(script);
    initialized = true;
  } else { try { window.fbq?.('consent','grant'); } catch {} }
  if (!pageSeen) { pageSeen = true; track('PageView'); }
}

export async function flushWithdrawals() {
  if (syncing) return;
  syncing = true;
  try {
    for (const id of read('localStorage', pendingKey, [])) {
      await request('/marketing/withdraw',{method:'POST',body:{choice_id:id},allowAnonymous:true});
      save('localStorage',pendingKey,read('localStorage',pendingKey,[]).filter(key=>key!==id));
    }
  } finally { syncing = false; }
}

function deactivate() {
  if (initialized && window.fbq) {
    if (!window.fbq.callMethod && Array.isArray(window.fbq.queue)) {
      window.fbq.queue = window.fbq.queue.filter(args => args[0] !== 'track');
    }
    try { window.fbq('consent','revoke'); } catch {}
  }
  campaign = {};
  save('sessionStorage',campaignKey,{});
  for (const name of ['_fbp','_fbc']) {
    for (const domain of ['', '; Domain='+location.hostname, '; Domain=xmaillc.com']) {
      document.cookie = name+'=; Max-Age=0; Path=/'+domain;
    }
  }
}

export function configureMarketing(id) {
  pixel = /^\d{1,32}$/.test(id || '') ? id : '';
  activate();
}

export function chooseMarketing(status) {
  const previous = choice;
  choice = status === 'accept' ? {...previous,status,id:previous.id || crypto.randomUUID()} : {status:'reject'};
  save('localStorage',choiceKey,choice);
  if (status === 'accept') activate();
  else {
    deactivate();
    if (previous.id && previous.used) {
      const pending = read('localStorage',pendingKey,[]);
      save('localStorage',pendingKey,[...new Set([...pending,previous.id])]);
      return flushWithdrawals();
    }
  }
}
export function watchPricing(element) {
  observer?.disconnect();
  if (!element || !allowed() || pricingSeen) return;
  observer = new IntersectionObserver(entries => {
    if (allowed() && !pricingSeen && entries.some(entry=>entry.isIntersecting)) {
      pricingSeen = true; track('ViewContent',{content_name:'Web memberships'}); observer.disconnect();
    }
  });
  observer.observe(element);
}
window.addEventListener('storage',event => {
  if (event.key !== choiceKey && event.key !== null) return;
  choice = read('localStorage',choiceKey,{});
  if (allowed()) activate(); else deactivate();
  window.dispatchEvent(new Event('marketingchange'));
});
