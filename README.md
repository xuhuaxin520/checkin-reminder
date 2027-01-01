# 考勤打卡提醒 · 云端（零月费方案）

小程序前端把提醒配置写到本仓库，GitHub Actions 定时读取配置并调用微信订阅消息接口，给每个用户发微信服务通知。**支持 3-5 人各自设置自己的打卡时间。**

## 架构

```
小程序（体验版）--写配置--> data/config.json（按 openid 分用户的提醒列表）
GitHub Actions remind.yml（每15分钟）
  → 读 config + state
  → 北京时间窗口判断 + 重复规则（每天/每周/工作日走节假日API/每年）
  → 次数池 quota > 0 且未发过（sent 去重）
  → 调微信 subscribe/send 发服务通知 → 成功才扣次数并回写 state.json
```

## 首次部署步骤

1. **加 Secrets**：本仓库 Settings → Secrets and variables → Actions → New repository secret，添加两条：
   - `WX_APPID`：小程序 AppID（wx9f450255ffb78069）
   - `WX_APPSECRET`：小程序 AppSecret（公众平台 → 开发管理 → 开发设置）
2. **申请订阅消息模板**：mp.weixin.qq.com → 功能 → 订阅消息 → 公共模板库，选一个含"提醒事项(thing)+提醒时间(time)"字段的模板申请，把模板 ID 填到 `data/config.json` 的 `templateId`。
   - 模板字段名若不是 thing1/time2，改 `dataKeys` 对应值
3. **手动测试**：Actions → remind → Run workflow，看日志确认跑通（没配 Secrets 时会打 [skip] 并正常退出）
4. **小程序端**：各成员在"我的"页粘贴配置码 → 点"绑定微信提醒"（自动通过本仓库中转获取 openid）→ 到"提醒"页添加各自的提醒

## 成员绑定原理（无服务器拿 openid）

小程序 wx.login 取 code → 调 GitHub API 触发 sync.yml（action=bind）→ Actions 调微信 code2session 得 openid → 写入 `data/bindings.json` → 小程序轮询该文件认领自己的 openid。一次绑定长期有效。

## 计费与限额

- GitHub Actions 个人免费额度 2000 分钟/月，本任务每月约 720 分钟，永远免费
- 订阅消息为一次性授权：用户授权 1 次 = 可发 1 条；次数池在 `data/state.json`，发成功才扣
- `miniprogramState` 当前为 `trial`（体验版）；若日后提审上线，改为 `formal`

## 安全说明

- AppSecret 只存 GitHub Secrets（加密），不进任何代码
- 小程序端持有的 GitHub Token 建议：Fine-grained PAT，仅授权本仓库，权限 Contents: Read and write
- 配置码 = {repo, token} 的 Base64，仅通过私聊/小群分发给成员
