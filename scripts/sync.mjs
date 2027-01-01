/* ============================================================
   同步任务（小程序通过 GitHub API 触发 workflow_dispatch）
   - bind：js_code 换 openid，写入 bindings.json（供小程序轮询认领）并登记用户
   - auth：为指定用户累加订阅消息授权次数
   ============================================================ */
import fs from 'fs';
import path from 'path';

const dataDir = path.resolve('data');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')); } catch { return d; } };
const write = (f, o) => fs.writeFileSync(path.join(dataDir, f), JSON.stringify(o, null, 2) + '\n');

const ACTION = process.env.ACTION || '';
let PAY = {};
try { PAY = JSON.parse(process.env.PAYLOAD || '{}'); } catch { PAY = {}; }

const cfg = read('config.json', {});
if (!cfg.users) cfg.users = [];
const st = Object.assign({ quota: {}, sent: {} }, read('state.json', {}));
if (!st.quota) st.quota = {};

async function openidFromCode(code) {
  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${process.env.WX_APPID}&secret=${process.env.WX_APPSECRET}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  const j = await res.json();
  if (!j.openid) throw new Error('code2session fail: ' + JSON.stringify(j));
  return j.openid;
}

try {
  if (ACTION === 'bind') {
    if (!PAY.code || !PAY.key) throw new Error('bind 需要 code + key');
    const openid = await openidFromCode(PAY.code);
    const bindings = read('bindings.json', {});
    bindings[PAY.key] = openid;
    write('bindings.json', bindings);
    if (!cfg.users.find(u => u.openid === openid)) {
      cfg.users.push({
        openid,
        name: PAY.name || ('用户' + openid.slice(-4)),
        reminders: []
      });
      write('config.json', cfg);
      console.log('新用户已登记');
    }
    console.log('bind ok:', openid.slice(0, 8) + '…');
  } else if (ACTION === 'auth') {
    if (!PAY.openid) throw new Error('auth 需要 openid');
    st.quota[PAY.openid] = (st.quota[PAY.openid] || 0) + (PAY.count || 1);
    write('state.json', st);
    console.log('auth ok:', PAY.openid.slice(0, 8) + '… 剩余 ' + st.quota[PAY.openid]);
  } else {
    console.log('unknown action:', ACTION);
  }
} catch (e) {
  console.log('sync error:', e.message);
  process.exitCode = 1;
}
