/* ============================================================
   同步任务（每 2 分钟定时扫描 data/requests/ 请求文件）
   - 小程序端通过 GitHub Contents API 写入请求文件（只需 Contents 读写权限）
   - bind：js_code 换 openid → 写 bindings.json（供小程序轮询认领）并登记用户
   - auth：为指定用户累加订阅消息授权次数
   - 处理完即删除请求文件
   ============================================================ */
import fs from 'fs';
import path from 'path';

const dataDir = path.resolve('data');
const reqDir = path.join(dataDir, 'requests');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')); } catch { return d; } };
const write = (f, o) => fs.writeFileSync(path.join(dataDir, f), JSON.stringify(o, null, 2) + '\n');

if (!fs.existsSync(reqDir)) fs.mkdirSync(reqDir, { recursive: true });

const cfg = read('config.json', {});
if (!cfg.users) cfg.users = [];
const st = Object.assign({ quota: {}, sent: {} }, read('state.json', {}));
if (!st.quota) st.quota = {};

const files = fs.readdirSync(reqDir).filter(f => f.endsWith('.json'));
console.log(`待处理请求: ${files.length} 个`);

for (const f of files) {
  const full = path.join(reqDir, f);
  let req;
  try { req = JSON.parse(fs.readFileSync(full, 'utf8')); } catch { fs.rmSync(full); continue; }
  try {
    if (req.action === 'bind') {
      if (!req.code || !req.key) throw new Error('bind 请求缺少 code/key');
      const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${process.env.WX_APPID}&secret=${process.env.WX_APPSECRET}&js_code=${encodeURIComponent(req.code)}&grant_type=authorization_code`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const j = await res.json();
      if (!j.openid) throw new Error('code2session fail: ' + JSON.stringify(j));
      const bindings = read('bindings.json', {});
      bindings[req.key] = j.openid;
      write('bindings.json', bindings);
      if (!cfg.users.find(u => u.openid === j.openid)) {
        cfg.users.push({ openid: j.openid, name: req.name || ('用户' + j.openid.slice(-4)), reminders: [] });
        write('config.json', cfg);
        console.log('新用户已登记');
      }
      console.log(`bind ok [${f}]: ${j.openid.slice(0, 8)}…`);
    } else if (req.action === 'auth') {
      if (!req.openid) throw new Error('auth 请求缺少 openid');
      st.quota[req.openid] = (st.quota[req.openid] || 0) + (req.count || 1);
      write('state.json', st);
      console.log(`auth ok [${f}]: ${req.openid.slice(0, 8)}… 剩余 ${st.quota[req.openid]}`);
    } else {
      console.log(`未知请求类型 [${f}]: ${req.action}`);
    }
  } catch (e) {
    console.log(`请求处理失败 [${f}]: ${e.message}`);
    // bind 请求失败要留痕，避免小程序无限轮询：写一条错误标记
    if (req.action === 'bind' && req.key) {
      const bindings = read('bindings.json', {});
      bindings[req.key] = 'ERROR: ' + e.message.slice(0, 80);
      write('bindings.json', bindings);
    }
  }
  fs.rmSync(full);
}
console.log('done');
