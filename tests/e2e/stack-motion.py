"""Run against npm run dev with copied vendor files. Requires Python Playwright and Chromium.
Real vision worker, synthetic card textures and scripted OCR. Times are replay timestamps.
"""
from playwright.sync_api import sync_playwright
import shutil
import sys
from statistics import median
from math import ceil
from collections import Counter

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which("chromium"))
    page = browser.new_page()
    page.goto("http://127.0.0.1:5173/icons/favicon-64.png")
    result = page.evaluate("""async seed => {
      const {StackCounter} = await import('/src/lib/stack.js');
      const {PhysicalStack} = await import('/src/lib/physical-stack.js');
      const worker = new Worker('/workers/vision.worker.js');
      const send = msg => new Promise((resolve,reject) => {
        worker.onerror = e => reject(Error(e.message));
        worker.onmessage = ({data}) => data.type === 'error' ? reject(Error(data.message)) : resolve(data);
        worker.postMessage(msg, msg.bitmap ? [msg.bitmap] : []);
      });
      await send({type:'init',base:location.origin+'/',version:'test'});
      const rand = () => (seed = Math.imul(1664525,seed)+1013904223 >>> 0) / 2**32;
      const guide = {x:120,y:80,w:400,h:560};
      const canvas = new OffscreenCanvas(640,720), ctx = canvas.getContext('2d');
      function card(name) {
        const c = new OffscreenCanvas(400,560), g = c.getContext('2d');
        g.fillStyle = '#ddd'; g.fillRect(0,0,400,560);
        g.fillStyle = '#222'; g.font = '26px serif'; g.fillText(name,24,46);
        for(let i=0;i<550;i++) {
          g.fillStyle = 'hsl('+rand()*360+' 55% '+rand()*95+'%)';
          g.fillRect(18+rand()*340,60+rand()*445,4+rand()*28,4+rand()*28);
        }
        return c;
      }
      const island = card('Island'), forest = card('Forest');
      const cases = {
        wobble:[0.02,-0.025,0.015,0], cover:[0,0,0,0], glare:[0,0,0,0],
        partial:[.18,.34,.51,.34,.18,0], pull:[.16,.32,.48,.64,.80,1],
        instant:[1], fast:[.45,1], wrong:[0,0,0,0], hidden:[.2,.4,.6,.8,1],
        unusual:[.2,.4,.6,.8,1],
      };
      const rows = [];
      for(const [key,path] of Object.entries(cases)) {
        worker.postMessage({type:'reset',full:true});
        const next = ['instant','fast','hidden','unusual'].includes(key);
        const expected = ['Island'];
        if(next || key==='pull') expected.push(next?'Forest':'Island');
        const old = new StackCounter(), fresh = new PhysicalStack();
        const before=[], after=[], flowOnly=[], noArt=new PhysicalStack();
        const start = 3+path.length;
        for(let id=0;id<start+6;id++) {
          const t = id*100, moving = id>=3 && id<start;
          const dx = id<3 ? 0 : path[Math.min(id-3,path.length-1)];
          ctx.fillStyle='#444'; ctx.fillRect(0,0,640,720);
          ctx.drawImage(next?forest:island,120,80);
          if(dx<1) ctx.drawImage(island,120+Math.round(dx*400),80);
          if(moving && ['cover','glare'].includes(key)) {
            ctx.fillStyle=key==='cover'?'#dca':'white';
            ctx.fillRect(120,80,400,180+id%2*220);
          }
          const m=await send({type:'track',id,ts:t,guide,bitmap:canvas.transferToImageBitmap()});
          const name = id<start?'Island':next||key==='wrong'?'Forest':'Island';
          const det = moving || (key==='hidden' && id>=start && id<start+2) ? null :
            {name,conf:key==='unusual' && id>=start ? .76 : .99,score:1,rect:{cx:200,cy:120,h:24}};
          old.onMotion(m.residual,t,m.motion);
          fresh.onTrack(m);
          noArt.onTrack({...m,art:null});
          if(noArt.onFrame(t,det)) flowOnly.push([name,t]);
          if(old.onFrame(t,det)) before.push([name,t]);
          if(fresh.onFrame(t,det)) after.push([name,t]);
        }
        rows.push({key,expected,start:start*100,before,flowOnly,after});
      }
      worker.terminate();
      return rows;
    }""", int(sys.argv[1]) if len(sys.argv)>1 else 17)
    for row in result:
        print(row)
    browser.close()
    for variant in ['before','flowOnly','after']:
        latencies = {'clear':[], 'hard':[]}
        wrong = missed = repeated = exact = 0
        for row in result:
            names = [name for name,t in row[variant]]
            expected = row['expected']
            exact += names == expected
            extra = Counter(names) - Counter(expected)
            wrong += sum(n for name,n in extra.items() if name not in expected)
            repeated += sum(n for name,n in extra.items() if name in expected)
            missed += sum((Counter(expected)-Counter(names)).values())
            for i,name in enumerate(expected):
                start = 0 if i == 0 else row['start']
                hard = i > 0 and row['key'] in ('hidden','unusual')
                times = [t for n,t in row[variant] if n == name and t >= start]
                if times:
                    latencies['hard' if hard else 'clear'].append(min(times)-start)
        print(variant, 'exact/wrong/missed/duplicate',exact,wrong,missed,repeated)
        for group, values in latencies.items():
            if values:
                print(group,len(values),'median/p95',median(values),sorted(values)[ceil(.95*len(values))-1])
    assert all([n for n,t in r['after']] == r['expected'] for r in result)
