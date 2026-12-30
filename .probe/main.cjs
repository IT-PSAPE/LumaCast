const { app, BrowserWindow } = require('electron');const path=require('path'),fs=require('fs');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
fs.writeFileSync(path.join(__dirname,'p.html'), `<canvas id=a width=640 height=360></canvas><canvas id=b width=640 height=360></canvas><video id=v muted loop autoplay src="v.mp4"></video><video id=w muted autoplay></video><script>
const $=i=>document.getElementById(i),a=$('a'),b=$('b'),v=$('v'),w=$('w'),x=a.getContext('2d'),y=b.getContext('2d');
const probe=new OffscreenCanvas(32,18),p=probe.getContext('2d',{willReadFrequently:true});const last={};
const n={raf:0,rvfc:0,freshFile:0,freshStream:0,frames:0,ct:0};
const fresh=(k,el)=>{p.drawImage(el,0,0,32,18);const h=p.getImageData(0,0,32,18).data.join();if(h!==last[k]){last[k]=h;n[k]++}};
const t=()=>{n.raf++;requestAnimationFrame(t)};requestAnimationFrame(t);const f=()=>{n.rvfc++;v.requestVideoFrameCallback(f)};v.requestVideoFrameCallback(f);
w.srcObject=a.captureStream();w.play();let q=0,c=0;
setInterval(()=>{x.drawImage(v,0,0,640,360);y.drawImage(w,0,0,640,360);fresh('freshFile',a);fresh('freshStream',b);const s=v.getVideoPlaybackQuality().totalVideoFrames;n.frames+=s-q;q=s;if(v.currentTime!==c){c=v.currentTime;n.ct++}},8);
window.measure=s=>new Promise(r=>{const o0={...n};setTimeout(()=>{const o={vis:document.visibilityState};for(const i in n)o[i]=+((n[i]-o0[i])/s).toFixed(1);r(o)},s*1000)});</script>`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 900, height: 600, webPreferences: { backgroundThrottling: false, sandbox: true } });
  w.webContents.on('console-message', (e) => console.log('page:', e.message));
  await w.loadFile(path.join(__dirname,'p.html'));
  const say = async (name) => console.log(`FLAG ${name}`, JSON.stringify(await w.webContents.executeJavaScript('measure(5)')));
  await wait(3000); await say('shown'); w.minimize(); await wait(4000); await say('minimised');
  const d = w.webContents.debugger; d.attach('1.3'); let shots = 0; d.on('message', (_e, m, a) => { if (m === 'Page.screencastFrame') { shots++; d.sendCommand('Page.screencastFrameAck', { sessionId: a.sessionId }).catch(() => {}); } });
  await d.sendCommand('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 1000 }); await wait(2000); await say('minimised+screencast'); console.log('FLAG shots', shots);
  await d.sendCommand('Page.stopScreencast'); await wait(2000); await say('minimised again');
  w.webContents.beginFrameSubscription(true, () => {}); await wait(2000); await say('minimised+subscription'); w.webContents.endFrameSubscription();
  w.restore(); await wait(2000); await say('restored'); app.exit(0);
});
