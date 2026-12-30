const { app, BrowserWindow, screen } = require('electron');
if (process.env.FLAG === '1') app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const page = `<canvas id=c width=1280 height=720></canvas><canvas id=d width=1280 height=720></canvas><video id=v muted autoplay></video><script>
const c=document.getElementById('c'),x=c.getContext('2d'),d=document.getElementById('d'),y=d.getContext('2d'),v=document.getElementById('v');let k=0;
const src=new OffscreenCanvas(640,360),sx=src.getContext('2d');const gen=new MediaStreamTrackGenerator({kind:'video'}),gw=gen.writable.getWriter();
setInterval(()=>{k++;sx.fillStyle='hsl('+k*7%360+',90%,50%)';sx.fillRect(0,0,640,360);const f=new VideoFrame(src,{timestamp:performance.now()*1000});gw.write(f);},33);
v.srcObject=new MediaStream([gen]);v.play();const n={raf:0,rvfc:0,rafCap:0,timerCap:0};
const t=()=>{n.raf++;x.drawImage(v,0,0,1280,720);requestAnimationFrame(t)};requestAnimationFrame(t);
const f=()=>{n.rvfc++;v.requestVideoFrameCallback(f)};v.requestVideoFrameCallback(f);
setInterval(()=>y.drawImage(v,0,0,1280,720),16);
const cap=(el,key)=>{const r=new MediaStreamTrackProcessor({track:el.captureStream().getVideoTracks()[0]}).readable.getReader();(async()=>{for(;;){const{value}=await r.read();n[key]++;value.close();}})()};cap(c,'rafCap');cap(d,'timerCap');
window.measure=s=>new Promise(r=>{const a={...n};setTimeout(()=>{const o={vis:document.visibilityState};for(const i in n)o[i]=+((n[i]-a[i])/s).toFixed(1);r(o)},s*1000)});</script>`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const b = screen.getPrimaryDisplay().bounds;
  const w = new BrowserWindow({ x: 50, y: 50, width: 900, height: 600, webPreferences: { backgroundThrottling: false, sandbox: true } });
  w.webContents.on('console-message', (e) => console.log('page:', e.message));
  await w.loadURL('data:text/html,' + encodeURIComponent(page));
  const say = async (name) => console.log(`FLAG=${process.env.FLAG} ${name}`, JSON.stringify(await w.webContents.executeJavaScript('measure(5)')));
  await wait(3000); await say('shown');
  const top = new BrowserWindow({ x: b.x, y: b.y, width: b.width, height: b.height, frame: false, backgroundColor: '#205020' });
  await top.loadURL('data:text/html,cover'); top.setAlwaysOnTop(true); top.focus();
  await wait(6000); await say('covered'); await say('covered later');
  top.destroy(); await wait(3000); await say('uncovered');
  w.minimize(); await wait(5000); await say('minimised'); w.restore(); await wait(2000); await say('restored');
  w.hide(); await wait(4000); await say('hidden');
  app.exit(0);
});
