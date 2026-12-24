const { app, BrowserWindow, shell, Menu, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

function createWin() {
  const win = new BrowserWindow({
    width: 1180,
    height: 840,
    minWidth: 880,
    minHeight: 620,
    backgroundColor: '#0d1220',
    title: 'Agnes 工作台',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: false,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (e, url) => {
    if (!/^file:/i.test(url)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  win.loadFile(path.join(__dirname, process.env.AGNES_PAGE || path.join('app','index.html')));
  return win;
}

/* ===== 剪辑 / 去水印：ffmpeg 桥 ===== */
function ffmpegPath() {
  const p = app.isPackaged
    ? path.join(process.resourcesPath, 'bin', 'ffmpeg.exe')
    : path.join(__dirname, 'bin', 'ffmpeg.exe');
  return fs.existsSync(p) ? p : null;
}

function probe(src) {
  return new Promise((resolve) => {
    const bin = ffmpegPath();
    if (!bin) return resolve({ ok: false, err: '这个版本没带 ffmpeg（32 位版不支持剪辑）' });
    const p = spawn(bin, ['-hide_banner', '-i', src], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('close', () => {
      const m = err.match(/Duration: (\d+):(\d+):(\d+\.?\d*)/);
      const dur = m ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) : 0;
      const vm = err.match(/Video: .*?(\d{2,5})x(\d{2,5})/);
      resolve({
        ok: true,
        dur,
        w: vm ? +vm[1] : 0,
        h: vm ? +vm[2] : 0,
        audio: /Stream #.*?Audio:/.test(err)
      });
    });
  });
}

let CUR = null;

function runFfmpeg(args, sender, total) {
  return new Promise((resolve) => {
    const bin = ffmpegPath();
    if (!bin) return resolve({ ok: false, err: '这个版本没带 ffmpeg（32 位版不支持剪辑）' });
    const p = spawn(bin, args, { windowsHide: true });
    CUR = p;
    let err = '';
    p.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 6000) err = err.slice(-3000);
      const m = err.match(/time=(\d+):(\d+):(\d+\.?\d*)/);
      if (m && total > 0 && sender) {
        const t = (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
        sender.send('agnes:prog', Math.min(99, Math.round(t / total * 100)));
      }
    });
    p.on('error', (e) => resolve({ ok: false, err: e.message }));
    p.on('close', (code) => {
      CUR = null;
      if (sender) sender.send('agnes:prog', 100);
      if (code === 0) resolve({ ok: true });
      else resolve({
        ok: false,
        err: err.split('\n').filter((l) => /Error|Invalid|No such|does not|failed/.test(l)).slice(-3).join(' ') || ('ffmpeg 退出码 ' + code)
      });
    });
  });
}

/* 云端链接先落到本地一份，剪辑才能吃到 */
async function ensureLocal(src) {
  if (!/^http/i.test(src) && !/^data:/i.test(src)) {
    return fs.existsSync(src) ? { path: src } : { err: '源文件不存在了' };
  }
  const dir = path.join(app.getPath('userData'), 'media');
  fs.mkdirSync(dir, { recursive: true });
  let name = 'm';
  if (/^data:/i.test(src)) name = 'inline' + (src.length % 1000000);
  try {
    const u = new URL(src);
    name = (u.pathname.split('/').pop() || 'm').replace(/\W/g, '').slice(-24) || 'm';
  } catch (e) {}
  const guess = path.join(dir, name);
  if (fs.existsSync(guess) && fs.statSync(guess).size > 1024) return { path: guess };
  try {
    const res = await fetch(src);
    if (!res.ok) return { err: '云链接拉不到（' + res.status + '）' };
    const buf = Buffer.from(await res.arrayBuffer());
    let ext = '.mp4';
    const ct = res.headers.get('content-type') || '';
    if (/png/.test(ct)) ext = '.png';
    else if (/jpeg|jpg/.test(ct)) ext = '.jpg';
    else if (/webp/.test(ct)) ext = '.webp';
    else if (/video/.test(ct)) ext = '.mp4';
    else if (/\.\w{2,4}$/.test(guess)) ext = path.extname(guess);
    const p = guess.replace(/\.\w+$/, '') + ext;
    fs.writeFileSync(p, buf);
    return { path: p };
  } catch (e) {
    return { err: '云链接下载失败：' + e.message };
  }
}

ipcMain.handle('agnes:reveal', async (_e, p) => {
  if (p && fs.existsSync(p)) shell.showItemInFolder(p);
  return { ok: !!(p && fs.existsSync(p)) };
});

ipcMain.handle('agnes:probe', async (_e, src) => {
  if (!src) return { ok: false, err: '没有源文件' };
  return probe(String(src).replace(/^file:\/\//, ''));
});

ipcMain.handle('agnes:clip', async (e, o) => {
  const got = await ensureLocal(String(o.src || '').replace(/^file:\/\//, ''));
  if (!got.path) return { ok: false, err: got.err || '源文件不存在（云端链接过期了，先下载到本机）' };
  const src = got.path;
  const info = await probe(src);
  if (!info.ok) return info;
  const segs = (o.segs || []).filter((s) => s.e > s.s);
  if (!segs.length) return { ok: false, err: '没选片段' };
  const total = segs.reduce((a, s) => a + (s.e - s.s), 0);

  const base = path.basename(src).replace(/\.\w+$/, '');
  const out = path.join(app.getPath('videos'), 'Agnes', base + '_剪' + Date.now() + '.mp4');
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const chains = [], parts = [];
  segs.forEach((s, i) => {
    chains.push('[0:v]trim=start=' + s.s + ':end=' + s.e + ',setpts=PTS-STARTPTS[v' + i + ']');
    if (info.audio) chains.push('[0:a]atrim=start=' + s.s + ':end=' + s.e + ',asetpts=PTS-STARTPTS[a' + i + ']');
    parts.push(info.audio ? '[v' + i + '][a' + i + ']' : '[v' + i + ']');
  });
  const concat = info.audio
    ? 'concat=n=' + segs.length + ':v=1:a=1[vout][aout]'
    : 'concat=n=' + segs.length + ':v=1:a=0[vout]';
  let vf = '';
  if (o.scale && o.scale !== 'orig') vf = ';[vout]scale=-2:' + o.scale + '[v2]';
  const fc = chains.join(';') + ';' + parts.join('') + concat + vf;

  const args = ['-y', '-hide_banner', '-i', src, '-filter_complex', fc, '-map', vf ? '[v2]' : '[vout]'];
  if (info.audio) args.push('-map', '[aout]');
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20');
  if (info.audio) args.push('-c:a', 'aac', '-b:a', '128k');
  args.push('-movflags', '+faststart', out);

  const r = await runFfmpeg(args, e.sender, total);
  return r.ok ? { ok: true, path: out } : r;
});

ipcMain.handle('agnes:delogo', async (e, o) => {
  const got = await ensureLocal(String(o.src || '').replace(/^file:\/\//, ''));
  if (!got.path) return { ok: false, err: got.err || '源文件不存在（云端链接过期了，先下载到本机）' };
  const src = got.path;
  const info = await probe(src);
  if (!info.ok) return info;
  const isImg = /\.(jpg|jpeg|png|webp|bmp)$/i.test(src);
  const W = info.w, H = info.h;
  const pad = Math.max(0, Math.min(24, +o.pad || 0)); // 框外扩，盖住残留边
  let x = Math.max(0, Math.round((W * o.x - pad) / 2) * 2);
  let y = Math.max(0, Math.round((H * o.y - pad) / 2) * 2);
  let w = Math.max(4, Math.round((W * o.w + pad * 2) / 2) * 2);
  let h = Math.max(4, Math.round((H * o.h + pad * 2) / 2) * 2);
  if (x + w > W) w = W - x;
  if (y + h > H) h = H - y;
  w = Math.floor(w / 2) * 2; h = Math.floor(h / 2) * 2;
  if (w < 4 || h < 4) return { ok: false, err: '框太小了，再画大点' };

  const ext = isImg ? '.jpg' : '.mp4';
  const base = path.basename(src).replace(/\.\w+$/, '');
  const out = path.join(isImg ? app.getPath('pictures') : app.getPath('videos'), 'Agnes',
    base + '_净' + Date.now() + ext);
  fs.mkdirSync(path.dirname(out), { recursive: true });

  const filter = 'delogo=x=' + x + ':y=' + y + ':w=' + w + ':h=' + h;
  let r;
  if (isImg) {
    r = await runFfmpeg(['-y', '-hide_banner', '-i', src, '-vf', filter, '-frames:v', '1', '-update', '1', '-q:v', '2', out], e.sender, 0);
  } else {
    const args = ['-y', '-hide_banner', '-i', src, '-vf', filter, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'];
    if (info.audio) args.push('-c:a', 'copy');
    args.push('-movflags', '+faststart', out);
    r = await runFfmpeg(args, e.sender, info.dur);
  }
  return r.ok ? { ok: true, path: out } : r;
});

ipcMain.handle('agnes:cancel', async () => {
  if (CUR) { try { CUR.kill(); } catch (e) {} return { ok: true } }
  return { ok: false };
});

ipcMain.handle('agnes:exportMany', async (_e, list) => {
  if (!Array.isArray(list) || !list.length) return { ok: false, err: '没有可导出的' };
  const r = await dialog.showOpenDialog({ title: '选一个文件夹存作品', properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return { ok: false, err: '没选文件夹' };
  const dir = r.filePaths[0];
  let n = 0;
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    const u = String(it.url || '');
    const name = (it.kind === 'vid' ? '视频' : '图') + '_'
      + new Date(it.ts || Date.now()).toISOString().slice(0, 10) + '_'
      + String(it.prompt || '作品').replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 24);
    try {
      if (/^file:/i.test(u)) {
        const p = u.replace(/^file:\/\//, '');
        if (fs.existsSync(p)) {
          fs.copyFileSync(p, path.join(dir, name + (path.extname(p) || '.jpg')));
          n++;
        }
      } else if (/^http/i.test(u)) {
        const res = await fetch(u);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          const ct = res.headers.get('content-type') || '';
          const ext = (/video/.test(ct) || it.kind === 'vid') ? '.mp4' : (/.png/.test(ct) ? '.png' : '.jpg');
          fs.writeFileSync(path.join(dir, name + ext), buf);
          n++;
        }
      }
    } catch (e) { /* 单件失败不影响其他 */ }
  }
  return { ok: n > 0, n, dir };
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWin();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWin();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
