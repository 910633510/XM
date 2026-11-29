// Local smoke test. Run with Node and Playwright's chromium installed.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');

const root = path.resolve(__dirname,'../audio-studio');
const server = http.createServer(async (req,res)=>{
  const pathname = new URL(req.url,'http://localhost').pathname;
  if (!pathname.startsWith('/audio-studio/')) { res.writeHead(404).end(); return; }
  const file = path.resolve(root,pathname.slice('/audio-studio/'.length) || 'index.html');
  if (!file.startsWith(root+path.sep)) { res.writeHead(403).end(); return; }
  try {
    const bytes = await fs.readFile(file);
    const type = {'.html':'text/html','.css':'text/css','.js':'application/javascript','.json':'application/json','.mp3':'audio/mpeg'}[path.extname(file)];
    res.writeHead(200,{'Content-Type':type}).end(bytes);
  } catch { res.writeHead(404).end(); }
});

async function scenario(browser, origin, enabled) {
  const context = await browser.newContext({locale:'zh-CN', viewport:enabled?{width:1280,height:820}:{width:390,height:844},serviceWorkers:'block'});
  const page = await context.newPage();
  const errors=[], events=[], external=[], bodies={};
  let pixelLoads=0, signed=false, paid=false;
  await page.exposeFunction('recordEvent',args=>events.push(args));
  page.on('pageerror',error=>errors.push(error.message));
  page.on('console',msg=>{ if (msg.type()==='error') errors.push(msg.text()); });
  const tiers=['pro','pro_max'].map((tier,i)=>({tier,name:i?'Pro Max':'Pro',available:true,currency:'usd',
    interval:'month',unit_amount:i?1999:999,limits:{video_daily:i?20:3,speech_characters:2000}}));
  const config={access_mode:'membership',google_configured:true,google_client_id:'mock',billing_enabled:enabled,vlog:{}};
  if (enabled) Object.assign(config,{meta_pixel_id:'123456',tiers});
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if (url.origin===origin) {
      if(url.pathname==='/favicon.ico') return route.fulfill({status:204});
      return route.continue();
    }
    if (url.host==='api-voiceclone.xmaillc.com') {
      const endpoint=url.pathname.split('/web-studio/api')[1];
      const session={user:signed?{id:'owner',name:'Synthetic'}:null,entitlements:{speech:paid},csrf_token:signed?'synthetic-csrf':null};
      let json={items:[]};
      switch(endpoint) {
        case '/config': json=config; break;
        case '/session':json=session;break;
        case '/auth/challenge':json={nonce:'mock',csrf_token:'mock'};break;
        case '/auth/google': signed=true;bodies.login=route.request().postDataJSON();json={registration_event_id:'registration-123'};break;
        case '/billing/checkout':bodies.checkout=route.request().postDataJSON();json={url:'https://checkout.stripe.com/local-test'};break;
        case '/marketing/withdraw':bodies.withdraw=route.request().postDataJSON();break;
        case '/billing/receipt/attempt-123':json={paid,event_id:'purchase-123',value:19.99,currency:'USD',content_name:'Pro Max'};break;
      }
      return route.fulfill({json,headers:{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true'}});
    }
    if (url.host==='connect.facebook.net') {
      pixelLoads++;
      return route.fulfill({contentType:'application/javascript',body:`
        fbq.callMethod=(...args)=>window.recordEvent(args);
        for (const args of fbq.queue) fbq.callMethod(...args);
      `});
    }
    if (url.host==='accounts.google.com') return route.fulfill({contentType:'application/javascript',body:`
      window.google={accounts:{id:{
        initialize(options){this.onSignIn=options.callback;},
        renderButton(el){const b=document.createElement('button');b.textContent='Mock Google sign-in';
          b.onclick=()=>this.onSignIn({credential:'fake-credential'});el.replaceChildren(b);}
      }}};
    `});
    if (url.host==='checkout.stripe.com') return route.fulfill({contentType:'text/html',body:'Mock Stripe Checkout'});
    external.push(url.host);
    return route.abort();
  });
  try {
    const landing=origin+'/audio-studio/?utm_source=instagram&utm_campaign=demo&fbclid=example';
    await page.goto(landing);
    await page.getByRole('heading',{name:'Your footage. Your voice.'}).waitFor();
    assert.equal(await page.locator('html').getAttribute('lang'),'en');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await page.getByRole('button',{name:'Reject',exact:true}).click();
    await page.reload();
    await page.getByRole('link',{name:'Cookie settings'}).click();
    assert.equal(pixelLoads,0);
    await page.getByRole('button',{name:'Accept',exact:true}).click();
    if (!enabled) {
      assert.equal(await page.getByText('Subscriptions unavailable').count(),2);
      await page.getByRole('button',{name:'Switch to Chinese'}).click();
      await page.getByRole('button',{name:'使用 Google 开始'}).click();
      await page.getByRole('button',{name:'Mock Google sign-in'}).waitFor();
      assert.equal(pixelLoads,0);
    } else {
      await page.getByRole('button',{name:'Choose Pro Max'}).scrollIntoViewIfNeeded();
      await page.waitForFunction(()=>window.fbq?.callMethod!==undefined);
      await page.getByRole('button',{name:'Choose Pro Max'}).click();
      await page.getByRole('button',{name:'Mock Google sign-in'}).click();
      await page.waitForURL('https://checkout.stripe.com/local-test');
      assert.equal(bodies.checkout.tier,'pro_max');
      assert.equal(bodies.checkout.marketing.utm_source,'instagram');
      assert.equal(bodies.checkout.marketing.consent,true);
      assert.equal(bodies.checkout.marketing.choice_id,bodies.login.marketing.choice_id);
      assert.match(bodies.checkout.marketing.fbc,/\.example$/);
      paid=true;
      await page.goto(origin+'/audio-studio/?billing=success&attempt=attempt-123');
      await page.getByText('Your membership access is active.').waitFor();
      const tracked=events.filter(e=>e[0]==='track');
      for (const name of ['PageView','ViewContent','CompleteRegistration','InitiateCheckout','Purchase']) {
        const event=tracked.find(e=>e[1]===name);
        assert.ok(event?.[3].eventID,name);
      }
      assert.equal(tracked.find(e=>e[1]==='CompleteRegistration')[3].eventID,'registration-123');
      const purchase=tracked.find(e=>e[1]==='Purchase');
      assert.equal(purchase[3].eventID,'purchase-123');
      assert.equal(purchase[2].value,19.99);
      await page.getByRole('link',{name:'Cookie settings'}).click();
      await page.getByRole('button',{name:'Reject',exact:true}).click();
      await page.waitForFunction(()=>JSON.parse(localStorage.getItem('xsimple-marketing-withdrawals')).length===0);
      assert.equal(bodies.withdraw.choice_id,bodies.login.marketing.choice_id);
      const loads=pixelLoads;
      await page.reload();
      await page.getByRole('heading',{name:'Your studio account.'}).waitFor();
      assert.equal(pixelLoads,loads);
    }
    assert.deepEqual(external,[]);
    assert.deepEqual(errors,[]);
    console.log(enabled?'PASS paid signup, tier, attribution, return and withdrawal':'PASS off configuration, mobile, language and consent');
  } finally { await context.close(); }
}

(async()=>{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  let browser;
  try {
    browser=await chromium.launch({headless:true,executablePath:process.env.STUDIO_TEST_CHROME});
    const origin='http://127.0.0.1:'+server.address().port;
    await scenario(browser,origin,false);
    await scenario(browser,origin,true);
  } finally { if(browser) await browser.close(); server.close(); }
})().catch(error=>{console.error(error); process.exitCode=1;});
