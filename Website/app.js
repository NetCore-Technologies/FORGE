(function(){
'use strict';
var rm=matchMedia('(prefers-reduced-motion: reduce)').matches;
function $(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s))}
var b=document.querySelector('.burger'),n=document.querySelector('.links');
if(b){b.addEventListener('click',function(){var o=n.classList.toggle('open');b.setAttribute('aria-expanded',o)})}
var bar=document.querySelector('.bar'),gl=document.querySelector('.glow');
addEventListener('scroll',function(){var h=document.documentElement;bar.style.width=(scrollY/(h.scrollHeight-innerHeight||1)*100)+'%'},{passive:true});
if(!rm&&gl)addEventListener('mousemove',function(e){gl.style.transform='translate('+e.clientX+'px,'+e.clientY+'px)'},{passive:true});
var cv=document.getElementById('forge-canvas');
if(cv&&!rm){
var cx=cv.getContext('2d'),W,H,P=[],r=Math.min(devicePixelRatio||1,1.6);
var mk=function(init){var q=Math.random();return{x:Math.random()*W,y:init?Math.random()*H:H+10,vx:(Math.random()-.5)*.3,vy:-(.25+Math.random()*.85),r:.7+Math.random()*1.9,ph:Math.random()*6.28,c:q<.16?'117,216,189':(q<.55?'255,146,72':'255,211,140')}};
var size=function(){W=innerWidth;H=innerHeight;cv.width=W*r;cv.height=H*r;cx.setTransform(r,0,0,r,0,0);P=[];for(var i=0;i<Math.min(90,Math.max(28,W*H/15000));i++)P.push(mk(true))};
var draw=function(t){cx.clearRect(0,0,W,H);cx.globalCompositeOperation='lighter';
for(var i=0;i<P.length;i++){var p=P[i];p.x+=p.vx+Math.sin(t/1100+p.ph)*.22;p.y+=p.vy;if(p.y<-12){P[i]=mk(false);continue}
var a=(.4+.35*Math.sin(t/260+p.ph))*Math.min(1,p.y/H*1.5+.15);
cx.fillStyle='rgba('+p.c+','+a*.14+')';cx.beginPath();cx.arc(p.x,p.y,p.r*4,0,6.3);cx.fill();
cx.fillStyle='rgba('+p.c+','+a+')';cx.beginPath();cx.arc(p.x,p.y,p.r,0,6.3);cx.fill()}
requestAnimationFrame(draw)};
size();addEventListener('resize',size);requestAnimationFrame(draw)}
var t=document.querySelector('[data-type]');
if(t){var L=t.dataset.type.split('|'),li=0,ci=0,del=false;
if(rm){t.textContent=L[0]}else{(function k(){var s=L[li];
if(!del){ci++;t.textContent=s.slice(0,ci);if(ci===s.length){del=true;return setTimeout(k,1700)}}
else{ci--;t.textContent=s.slice(0,ci);if(ci===0){del=false;li=(li+1)%L.length}}
setTimeout(k,del?22:52)})()}}
function run(el){var ls=$('.tl',el),i=0;
if(rm){ls.forEach(function(l){l.classList.add('on')});return}
(function next(){if(i>=ls.length)return;var l=ls[i++];
if(l.classList.contains('tc')){var tx=l.dataset.t||l.textContent;l.dataset.t=tx;l.textContent='';l.classList.add('on','typing');var k=0;
(function ty(){if(k<tx.length){l.textContent=tx.slice(0,++k);setTimeout(ty,30)}else{l.classList.remove('typing');setTimeout(next,260)}})()}
else{l.classList.add('on');setTimeout(next,170)}})()}
function count(el){var to=+el.dataset.count,suf=el.dataset.suffix||'',s=performance.now();
(function k(now){var p=Math.min((now-s)/1300,1);el.textContent=Math.round(to*p)+suf;if(p<1)requestAnimationFrame(k)})(s)}
var io=new IntersectionObserver(function(es){es.forEach(function(e){if(!e.isIntersecting)return;var el=e.target;el.classList.add('in');
if(el.hasAttribute('data-term')&&!el.dataset.done){el.dataset.done=1;run(el)}
$('[data-count]',el).forEach(count);io.unobserve(el)})},{threshold:.18});
$('.card,.stat,.step,.cmd,.term,.code,.note,.tree,.node,.eyebrow,.sec h2,.lead,.cta-band,.flow').forEach(function(el,i){el.classList.add('rv');el.style.setProperty('--d',(i%4)*.07+'s');io.observe(el)});
if(!rm)$('.card').forEach(function(el){el.addEventListener('mousemove',function(e){var q=el.getBoundingClientRect(),x=(e.clientX-q.left)/q.width-.5,y=(e.clientY-q.top)/q.height-.5;el.style.transform='perspective(700px) rotateX('+(-y*7)+'deg) rotateY('+(x*7)+'deg) translateY(-3px)'});el.addEventListener('mouseleave',function(){el.style.transform=''})});
$('[data-copy]').forEach(function(bt){bt.addEventListener('click',function(e){e.stopPropagation();var v=bt.dataset.copy.replace(/\\n/g,'\n'),o=bt.textContent;
var ok=function(){bt.textContent='COPIED';setTimeout(function(){bt.textContent=o},1500)};
if(navigator.clipboard)navigator.clipboard.writeText(v).then(ok,function(){bt.textContent='PRESS CTRL+C'});else bt.textContent='PRESS CTRL+C'})});
$('.term').forEach(function(el){el.addEventListener('click',function(){if(!rm&&el.dataset.done){$('.tl',el).forEach(function(l){l.classList.remove('on')});run(el);}})});
function spark(x,y){if(rm)return;var c=['#ff9248','#ffd38c','#75d8bd'];for(var i=0;i<11;i++){var s=document.createElement('i');s.className='sp';var a=Math.random()*6.28,d=36+Math.random()*60;s.style.left=x+'px';s.style.top=y+'px';s.style.background=c[i%3];s.style.setProperty('--dx',Math.cos(a)*d+'px');s.style.setProperty('--dy',Math.sin(a)*d+'px');document.body.appendChild(s);setTimeout(function(q){q.remove();},900,s);}}
addEventListener('click',function(e){spark(e.clientX,e.clientY)});
if(!rm)$('.btn').forEach(function(bt){bt.addEventListener('mousemove',function(e){var q=bt.getBoundingClientRect();bt.style.transform='translate('+((e.clientX-q.left-q.width/2)*.16)+'px,'+((e.clientY-q.top-q.height/2)*.28)+'px)'});bt.addEventListener('mouseleave',function(){bt.style.transform=''})});
})();
