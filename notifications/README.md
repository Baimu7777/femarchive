# 文库匿名评论与浏览器通知

## 浏览器和通知

- 「与我有关」涵盖评论回复和申报回应。原签名 Cookie 和服务器收件箱继续生效。清除 Cookie 后无法认领旧收件箱。
- 「文库更新」及已读状态只保存在当前浏览器。首次访问记录文章、词条、新闻和人物的清单。
- 文库不提供读者账号、个人资料入口或跨设备同步。旧版登录资料不会用于填写匿名发言。Waline 继续保存历史评论，申报编辑仍核对原浏览器。

## 匿名编号

每个评论路径从「匿名用户1」独立编号，正文和回复共用一套编号。签名浏览器身份按路径生成独立标识。提交时先预留编号，重试会沿用，未发出或被隐藏的评论可能留下空号。清除 Cookie 或换浏览器后会分配新编号。手动填写的普通昵称不占用匿名编号。

首次读取旧匿名留言或提交匿名评论时，服务器按评论区保存旧代号与编号的对应关系。对应表只存分区内的摘要和编号，跳过已有编号。旧留言只写「匿名」时无法确定是否来自同一人，按每条留言分别编号。只有同一旧代号的全部有效绑定都指向同一浏览器时，才允许该浏览器继承编号。隐藏、恢复、排序和翻页不会重排已分配的编号，也不会重写 Waline 原始记录。

历史不完整或编号存储不可用时，旧评论保留可读内容并显示「匿名用户」。浏览器不会自行给已处理的结果补号。文章和词条的评论组件关闭了直连上游的评论订阅。文库自身的正文 RSS 保持不变。「联系/投稿/申请入口」只开放该页本身的评论和回复通知。

## 网站服务器配置

使用独立私有 R2 桶与仅限该桶的凭据。不得复用发布收据桶、论坛图片桶或论坛数据库权限。桶禁止公开域名和 r2.dev。

| 环境变量 | 用途 |
|---|---|
| `NOTIFICATIONS_ENABLED` | 初始 `false`，验收准备完成后才设 `true` |
| `NOTIFICATIONS_ORIGIN` | 网站的规范 HTTPS origin，无路径或末尾斜杠 |
| `NOTIFICATIONS_SECRET` | 独立 32–256 位 URL 安全随机服务密钥，用于签名浏览器身份和生成分区匿名标识 |
| `NOTIFICATIONS_EVENT_SECRET` | 另一份独立随机密钥，用于 Waline 事件认证 |
| `NOTIFICATIONS_WALINE_ORIGIN` | 现有网站评论服务 HTTPS origin |
| `NOTIFICATIONS_R2_ENDPOINT` | 新桶账户的 HTTPS R2 根端点 |
| `NOTIFICATIONS_R2_BUCKET` | 通知专用私有桶 |
| `NOTIFICATIONS_R2_ACCESS_KEY_ID` | 仅限新桶的访问标识 |
| `NOTIFICATIONS_R2_SECRET_ACCESS_KEY` | 对应访问密钥 |

密钥只放服务器变量，不加 `NEXT_PUBLIC_`，不写进 Hugo 配置或 Git。可为桶内的 `notifications/v1/limits/` 设置短期生命周期。请保留 `notifications/v1/anonymous/` 编号表、身份关联、去重和收件箱记录。当前收件箱最多保留 500 条：优先移除已读通知，全为未读时拒收并报告失败。不要把拒收算成成功。

## Waline 事件配置

把 `deploy/waline-notifications/index.cjs` 安装到现有 Waline 服务。保留它已有的 hooks，组合执行 `notifyPublished(comment)`：新评论在 `postSave` 调用，通过审核或修改公开评论在 `afterUpdate` 调用。具体 hook 名称以实际部署的 Waline 版本为准，安装前核对。

设置 `ARCHIVE_NOTIFICATIONS_ENABLED=false`、`ARCHIVE_NOTIFICATIONS_ENDPOINT=https://<网站>/api/notifications?operation=event`、`ARCHIVE_NOTIFICATIONS_EVENT_SECRET`（与网站事件密钥一致）。调好后再启用。事件只发已审核通过的回复；请求包含时间戳和 HMAC，固定 commentId 作为重复投递键。失效或认证失败不写收件箱。适配器失败时应在 Waline 内保存待处理事件并由维护者重放；本安装包不擅自修改现有 Waline 的任务/重试机制，尚未配置持久重放时不能承诺断线事件必达。不要让通知 hook 的异常诱导用户重复发布已经保存的评论。为此 `notifyPublished` 自身不再抛出异常：投递失败时返回 `{delivered:false}`，并在 Waline 日志里写一行 `[archive-notifications] delivery failed`（只含评论编号、父评论编号和路径，不含正文），维护者可据此重放。

当前文库已设置 `params.notifications.bridge = true`。新环境先配置后端和事件接收，再启用前端。Waline 继续负责保存评论、审核和验证码。网络不确定时不会后台重发。

## 本地验证与正式验收

Node 24 可运行 `node --test test/notification*.test.mjs test/anonymous-comments.test.mjs test/browser-notices.test.mjs test/community-regressions.test.mjs`。验收时使用独立桶、模拟评论和受控目标，核对浏览器隔离、同区重复匿名回复、不同文章的独立编号、历史记录翻页、申报编辑、单条及全部已读、公开更新基线。真实验收另需确认线上通知事件、审核后投递和手机端操作。

## 限流

在 Vercel 上，`/api/community` 与 `/api/notifications` 按平台提供的访客地址限流（地址只以 HMAC 形式出现在键名里）：每个地址每小时最多领取 10 个通知身份，每 10 分钟最多提交 30 条评论，读取类请求每个实例每分钟 60 次。计数记录在 `notifications/v1/limits/` 下，可设置短期生命周期。浏览器只有在访客点开铃铛或发表评论后才会领取通知身份。
