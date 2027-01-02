const notice=document.querySelector('[data-new-stories]');
notice.querySelector('button').onclick=()=>notice.close();

// Lead with a large shell, then fire the two smaller ones. Compute position from time so the burst
// keeps its shape even when the browser skips a frame.
function playFireworks(dialog                  ,manual=false) {
  if (!manual && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const canvases=[...dialog.querySelectorAll                   (".issue-sparks")];
  if(!canvases.length) return;
  const active=new Map                  ();
  const observer=new IntersectionObserver(entries=>{
    let delay=0;
    for(const entry of entries){
      const title=entry.target;
      if(!entry.isIntersecting || entry.intersectionRatio<.35){
        active.get(title)?.();
        active.delete(title);
        continue;
      }
      if(active.has(title)) continue;
      const canvas=title.querySelector                   ("canvas") ;
      const stop=launch(canvas,canvases.indexOf(canvas),delay,()=>{
        observer.unobserve(title);
        active.delete(title);
      });
      if(stop) active.set(title,stop);
      delay=Math.min(1.54,delay+.77);
    }
  },{threshold:[0,.35],rootMargin:"0px 0px -12px"});
  for(const canvas of canvases) observer.observe(canvas.parentElement );
  return ()=>{
    observer.disconnect();
    for(const cancel of active.values()) cancel();
    active.clear();
  };
}

function launch(canvas                  ,i       ,delay       ,done         ){
    const lead = canvas.dataset.size==="large";
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const ratio = Math.min(2, devicePixelRatio || 1);
    canvas.width = w * ratio;
    canvas.height = h * ratio;
    const ctx = canvas.getContext('2d');
    if(!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.lineCap = 'round';
    const radius = Math.min(w * .43, h * .44);
    const x = w * (lead ? .5 : i === 1 ? .42 : .57), y = h * .43;
    const colors = ['#d32d1d','#f29409','#bc271b','#e86610','#b77a09'];
    const sparks = Array.from({length:lead ? 112 : 58}, (_, n) => {
      const a = n * 2.39996 + Math.random() * .09;
      const reach = lead ? radius * (n%4 ? .82 + Math.random()*.18 : .42 + Math.random()*.18) : radius * (.56 + Math.random() * .44) * (n%3 ? 1 : .68);
      return {dx:Math.cos(a)*reach,dy:Math.sin(a)*reach,
        life:(lead ? 1.05 : .72)+Math.random()*.58,color:lead ? ["#c92923","#eb7417","#e2a027","#ffac18"][n%4] : colors[n%colors.length],phase:Math.random()*6};
    });
    const paint=(time       ) => {
      ctx.clearRect(0,0,w,h);
      const t = time - .60 - delay;
      if(t < -.42 || t > 1.65) return;
      const dot = (px       ,py       ,r       ,color                        ,alpha       ) => {
        ctx.globalAlpha = alpha;
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(px,py,r,0,2*Math.PI); ctx.fill();
      };
      if(t < 0) {
        for(let j=8;j>=0;j--){
          const u = (t-j*.012)/.42;
          if(u >= -1) dot(x+u*9,y+radius*(.34*u*u-.78*u),2.2-j*.19,j?'#ed8420':'#d53b16',1-j/9);
        }
        return;
      }
      if(t < .17){
        const glow = ctx.createRadialGradient(x,y,0,x,y,radius*(lead ? .31 : .52));
        glow.addColorStop(0,'#fffbea');glow.addColorStop(.28,'#ffcd45');glow.addColorStop(1,'#ff6c0000');
        dot(x,y,radius*(lead ? .31 : .52),glow,1-t/.17);
      }
      for(const s of sparks) {
        if(t>=s.life) continue;
        const age=t/s.life;
        const fade=Math.min(1,(1-age)*2.1);
        const twinkle=age<.45?1:.72+.28*Math.cos(29*t+s.phase);
        let px=x,py=y;
        for(let j=0;j<=6;j++){
          const u=Math.max(0,t-j*.014);
          const travel=1-Math.exp(-4.6*u);
          const tx=x+s.dx*travel,ty=y+s.dy*travel+radius*.29*u*u;
          if(j){
            ctx.globalAlpha=fade*twinkle*(1-j/7)*.85;
            ctx.strokeStyle=s.color;
            ctx.lineWidth=(lead ? 2.25 : 1.85)-j*.21;
            ctx.beginPath();ctx.moveTo(px,py);ctx.lineTo(tx,ty);ctx.stroke();
          }else{
            dot(tx,ty,lead ? 1.95 : 1.45,s.color,fade*twinkle);
            dot(tx,ty,lead ? .95 : .65,'#fff4ac',fade*twinkle);
          }
          px=tx;py=ty;
        }
      }
    };
    let start                 ;
    let frame       ;
    function draw(now       ) {
      start??=now;
      const time=(now-start)/1000;
      paint(time);
      if(time<2.3+delay) frame=requestAnimationFrame(draw);
      else done();
    }
    frame=requestAnimationFrame(draw);
    return ()=>{
      cancelAnimationFrame(frame);
      ctx.clearRect(0,0,w,h);
    };
}

let stopEffects;
function runEffects(){
  stopEffects?.();
  if(notice.open) stopEffects=playFireworks(notice);
}
new MutationObserver(runEffects).observe(notice,{attributes:true,attributeFilter:['open']});
if(notice.open) runEffects();
const guideButton = document.querySelector('[data-guide-open]');
const seenKey = 'femarchive:guide:' + notice.dataset.edition;
const replay = location.pathname === '/preview/' && ['localhost','127.0.0.1'].includes(location.hostname);
function seen() {
  for (const key of ['localStorage','sessionStorage']) {
    try { return window[key].getItem(seenKey) === 'yes'; } catch {}
  }
  return true;
}
const picker=notice.querySelector('select');
const latest=notice.querySelector('.gaz-grid');
const statusLine=notice.querySelector('[role=status]');
let request;
function showGrid(grid){
  notice.querySelector('.gaz-grid').replaceWith(grid);
  statusLine.hidden=true;
  notice.scrollTop=0;
  if(notice.open) runEffects();
}
if(picker){
  notice.addEventListener('close',()=>request?.abort());
  picker.addEventListener('change',async()=>{
    request?.abort();
    if(!picker.value){ showGrid(latest); return; }
    const controller=request=new AbortController();
    statusLine.textContent='正在读取往期导读…';
    statusLine.hidden=false;
    try{
      const response=await fetch(picker.value,{signal:controller.signal,mode:'same-origin',redirect:'error'});
      if(!response.ok) throw Error();
      const grid=new DOMParser().parseFromString(await response.text(),'text/html').querySelector('.gaz-grid');
      if(controller.signal.aborted) return;
      if(!grid) throw Error();
      showGrid(grid);
      if(!grid.querySelector('a')){
        statusLine.textContent='本期稿件已下架。';
        statusLine.hidden=false;
      }
    }catch{
      if(controller.signal.aborted) return;
      picker.selectedIndex=0;
      showGrid(latest);
      statusLine.textContent='往期导读读取失败，已返回最新一期。';
      statusLine.hidden=false;
    }
  });
}
function openPaper() {
  if (notice.open) return;
  if(picker){ picker.selectedIndex=0; showGrid(latest); }
  notice.showModal();
  notice.scrollTop = 0;
  if (!replay) {
    for (const key of ['localStorage','sessionStorage']) {
      try { window[key].setItem(seenKey, 'yes'); break; } catch {}
    }
  }
}
guideButton.addEventListener('click', () => {
  guideButton.closest('dialog').close();
  openPaper();
});
function onHome() {
  if (document.hidden) return;
  document.removeEventListener('visibilitychange', onHome);
  if (!location.hash && !document.querySelector('dialog[open]') && (replay || !seen())) openPaper();
}
if (document.body.classList.contains('body-home')) {
  if (document.hidden) document.addEventListener('visibilitychange', onHome);
  else onHome();
}
