# AI 作息分析接口

`POST /api/routine-analysis` 用于 HTTPS 环境。`POST /api/routine-analysis-dev` 用于 HTTP 开发联调，前端生成合成作息数据。两者都要求 `Authorization: Bearer <微信登录会话>` 以及本次分析的同意。用 `GET /api/privacy/notices` 获取 `routine_analysis` 说明、当前版本和配置的第三方接收方域名。

```json
{
  "consent": {"purpose": "routine_analysis", "version": "2026-12-18", "accepted": true},
  "personal": {
    "recordedDays": 5,
    "coverageMinutesPerDay": 720,
    "minutesByCategory": {"sleep": 480, "education": 150, "leisure": 90}
  },
  "survey": {
    "label": "中国 2024 年全国时间利用调查",
    "minutesByCategory": {"education": 107}
  },
  "includeGroup": true
}
```

个人统计取最近七个完整的北京时间自然日，以其中有有效记录的日期计算日均。分类合计与覆盖日均一致，允许各分类保留两位小数造成的舍入差。调查和群体可各自省略。群体由后端读取对应环境的汇总，沿用每项五人门槛和全部已记录人日的分母。

成功响应 `schemaVersion:2`，保留 `summary` 字符串和 `observations`、`suggestions`、`limitations` 三个字符串数组，并新增：

- `categoryAnalysis:[{category,observation,suggestion}]`，本人有正时长的每类恰好一项。
- `regularityAnalysis:[{category,observation}]`，每项本机规律摘要恰好一项，没有摘要则为空。
- `referenceAnalysis:[{reference,observation}]`，只覆盖实际存在可比项的来源，reference 为 `survey` 或 `group`。

服务端检查分节的类别、来源、唯一性及完整性，上游无效报告返回502。结构校验不能保证模型文字中每个数值或建议都正确，界面应保留原始统计依据及局限说明。模型最多输出5000 token，上游50秒超时。鉴权失败返回 401，同意缺失或过期返回 409，模型繁忙返回 429，未配置模型返回 503，上游超时返回 504。

## 服务端配置

- `AI_ANALYSIS_URL` 为兼容 OpenAI Chat Completions 的完整 HTTPS 端点，须支持 `response_format: {"type":"json_object"}`。
- `AI_ANALYSIS_MODEL` 为模型 ID。DeepSeek 联调使用 `https://api.deepseek.com/v1/chat/completions` 和 `deepseek-flash`。
- `AI_ANALYSIS_API_KEY` 通过服务端环境配置。Compose 从部署用 `.env` 读取。三项都留空时，分析接口返回未配置的状态。

提示词存放在 [routine_analysis_prompt.md](../src/auth/routine_analysis_prompt.md)。后端先算好参照差值和方向，再把统计及参照交给模型生成中文报告。本应用服务端不保存分析输入或结果，也不向模型提供会话标识、记录标题、备注或实际起止时刻。


## 本机规律摘要

请求可增加可选字段（旧客户端省略仍可分析，规律分节为空）：

```json
{"patterns":{"windowDays":7,"items":[{"category":"sleep","activeDays":5,"segmentCount":8,"meanMinutesPerActiveDay":480,"durationStdDevMinutes":20,"typicalStartMinute":0,"startSpreadMinutes":25}]}}
```

与personal使用相同近七个完整北京时间日、同类合并/跨类冲突排除的有效片段。跨午夜拆日，各日连续片段分别计数；segmentCount不是原记录数或活动发生次数。activeDays≤personal.recordedDays，片段数在activeDays至100000，13类各最多一项。活跃日日均在(0,1440]、活跃日日时长总体标准差在[0,720]；`meanMinutesPerActiveDay×activeDays`与该类personal日均×recordedDays允许0.2分钟舍入差。

每天该类最长有效片段的起点计算圆周均值，量化为30分钟（0..1410）；startSpreadMinutes是到圆周均值最短距离的RMS，范围[0,720]。至少3活跃日且方向有效才给时段两字段，否则同时null。日界切段会使睡眠主要片段起点偏向午夜，不能当作入睡/起床时间。仅上传摘要，不上传标题备注或单条实际时刻。

服务端确定“多日出现”阈值≥3活跃日，“主要片段起始时段较集中”需可用时段摘要且离散度≤60分钟。这些仅描述本窗口记录特征，漏记不能视为没发生，样本不足不判作息不规律。公开调查沿用用户选择的国家/人群口径，不获取定位或声称为当地常模。小程序群体仍由后端读取，保持五人门槛。

用途说明升级为routine_analysis/2026-12-18，明确规律摘要及大致时段，逐次批准后才发送。自动云备份授权不触发模型调用。


## 验证（2026-12-18）

Linux发布测试32项通过；最终规律摘要与模型请求专项4项通过。线上仅用合成账号、合成统计验证真实模型：3分类/3规律及survey+group报告3.4秒返回，13分类/13规律全量报告7.4秒返回；旧说明409、不一致摘要400，测试账号随后清除。真实用户数据未用于代发分析。
