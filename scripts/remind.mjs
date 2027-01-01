/* ============================================================
   定时提醒任务（GitHub Actions 每 15 分钟触发）
   - 北京时间计算窗口内的待发提醒
   - 重复规则：daily / weekly / workday(节假日API) / yearly
   - 次数池 + sent 去重；发成功才扣次数
   ============================================================ */
import fs from 'fs';
import path from 'path';

const pad = n => String(n).padStart(2, '0');
const dataDir = path.resolve('data');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8')); } catch { return d; } };
const write = (f, o) => fs.writeFileSync(path.join(dataDir, f), JSON.stringify(o, null, 2) + '\n');

const cfg = Object.assign(
  { templateId: '', miniprogramState: 'trial', dataKeys: { date: 'date2', phrase: 'phrase4', day: 'date5', thing: 'thing13' }, users: [] },
  read('config.json', {})
);
const st = Object.assign({ lastRun: '', quota: {}, sent: {}, token: null }, read('state.json', {}));
if (!st.quota) st.quota = {};
if (!st.sent) st.sent = {};

if (!cfg.templateId) { console.log('[skip] config.json templateId 未配置'); }
if (!process.env.WX_APPID || !process.env.WX_APPSECRET) { console.log('[skip] 未配置 Secrets：WX_APPID / WX_APPSECRET'); }

// ---- 北京时间 ----
const bj = new Date(Date.now() + 8 * 3600 * 1000);
const today = `${bj.getUTCFullYear()}-${pad(bj.getUTCMonth() + 1)}-${pad(bj.getUTCDate())}`;
const nowMin = bj.getUTCHours() * 60 + bj.getUTCMinutes();
const weekday = bj.getUTCDay(); // 0=周日

let lastMin = -1;
if (st.lastRun && st.lastRun.startsWith(today)) {
  const [h, m] = st.lastRun.slice(11).split(':').map(Number);
  lastMin = h * 60 + m;
}
// 窗口 = (上次运行时刻, 本次运行时刻]，天然衔接无遗漏
const inWindow = t => {
  const [h, m] = String(t).split(':').map(Number);
  const v = h * 60 + m;
  return v > lastMin && v <= nowMin;
};

// ---- 节假日判断（仅 workday 用，缓存 + 降级） ----
async function isWorkday(date) {
  const cache = read('holiday.json', {});
  if (cache[date] !== undefined) return cache[date] === 0 || cache[date] === 3;
  try {
    const res = await fetch(`https://timor.tech/api/holiday/info/${date}`, { signal: AbortSignal.timeout(6000) });
    const j = await res.json();
    const t = j && j.type && typeof j.type.type === 'number' ? j.type.type : null;
    if (t === null) throw new Error('bad payload');
    cache[date] = t;
    write('holiday.json', cache);
    console.log(`holiday ${date} type=${t}`);
    return t === 0 || t === 3; // 0 工作日 3 调休上班
  } catch (e) {
    console.log(`holiday api fail(${e.message})，降级为周一至周五`);
    return true;
  }
}

function shouldFire(r, workdayFlag) {
  if (!r.enabled) return false;
  if (!inWindow(r.time)) return false;
  switch (r.repeat) {
    case 'daily': return true;
    case 'weekly': return (r.weekdays || []).includes(weekday === 0 ? 7 : weekday);
    case 'yearly': return r.yearly === today.slice(5);
    case 'workday': return workdayFlag;
    default: return false;
  }
}

// ---- access_token（stable_token，带缓存） ----
async function accessToken() {
  if (st.token && st.token.expire > Date.now() - 60000) return st.token.value;
  const res = await fetch('https://api.weixin.qq.com/cgi-bin/stable_token', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'client_credential', appid: process.env.WX_APPID, secret: process.env.WX_APPSECRET })
  });
  const j = await res.json();
  if (!j.access_token) throw new Error('token err: ' + JSON.stringify(j));
  st.token = { value: j.access_token, expire: Date.now() + ((j.expires_in || 7200) - 300) * 1000 };
  return j.access_token;
}

let changed = false;
try {
  // 先收集 workday 所需的节假日判定（当天最多一次外部请求，缓存兜底）
  const needWorkday = (cfg.users || []).some(u => (u.reminders || []).some(r => r.enabled && r.repeat === 'workday' && inWindow(r.time)));
  const workdayFlag = weekday >= 1 && weekday <= 5 ? await (needWorkday ? isWorkday(today) : Promise.resolve(true)) : false;

  const targets = [];
  for (const u of cfg.users || []) {
    for (const r of u.reminders || []) {
      const key = `${today}|${u.openid}|${r.id}`;
      if (st.sent[key]) continue;
      if (!shouldFire(r, workdayFlag)) continue;
      targets.push({ openid: u.openid, r, key });
    }
  }
  console.log(`window=(${lastMin},${nowMin}] targets=${targets.length}`);

  for (const t of targets) {
    // 不按本地 quota 拦截：以微信侧为准。用户手上有未消耗的授权就会成功；
    // 没有授权会返回 43101（不消耗任何东西），下次到点再试即可。
    // 这样小程序端无需把授权次数上报云端，真机/网络受限环境也能续授权。
    const quotaBefore = typeof st.quota[t.openid] === 'number' ? st.quota[t.openid] : null;
    try {
      const token = await accessToken();
      const label = String(t.r.label || '考勤打卡提醒').slice(0, 20);
      // 打卡计划：phrase 类型要求 10 字以内纯汉字，按时段固定取值
      const phraseVal = bj.getUTCHours() < 12 ? '早班打卡' : '晚班打卡';
      const dateVal = `${today.slice(0, 4)}年${parseInt(today.slice(5, 7), 10)}月${parseInt(today.slice(8, 10), 10)}日 ${t.r.time}`;
      const dayVal = `${today.slice(0, 4)}年${parseInt(today.slice(5, 7), 10)}月${parseInt(today.slice(8, 10), 10)}日`;
      const state = cfg.miniprogramState || 'trial';
      const body = {
        touser: t.openid,
        template_id: cfg.templateId,
        page: 'pages/home/home',
        miniprogram_state: state,
        miniprogramState: state,
        data: {
          [cfg.dataKeys.date]: { value: dateVal },
          [cfg.dataKeys.phrase]: { value: phraseVal },
          [cfg.dataKeys.day]: { value: dayVal },
          [cfg.dataKeys.thing]: { value: label }
        }
      };
      const res = await fetch(`https://api.weixin.qq.com/cgi-bin/message/subscribe/send?access_token=${token}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000)
      });
      const j = await res.json();
      console.log(`send ${t.openid.slice(0, 8)}… ${t.r.time} ${t.r.label} -> ${JSON.stringify(j)}`);
      if (j.errcode === 0 || j.errcode === undefined) {
        st.sent[t.key] = 1;
        if (quotaBefore !== null) { st.quota[t.openid] = Math.max(0, quotaBefore - 1); changed = true; }
      } else if (j.errcode === 43101) {
        console.log('该用户当前没有可用授权（43101），本次未发；下次到点会再试');
        if (st.quota[t.openid] !== 0) { st.quota[t.openid] = 0; changed = true; }
      }
    } catch (e) {
      console.log('send fail:', e.message);
    }
  }
} catch (e) {
  console.log('task error:', e.message);
}

st.lastRun = `${today} ${pad(Math.floor(nowMin / 60))}:${pad(nowMin % 60)}`;
write('state.json', st);
console.log('done');
