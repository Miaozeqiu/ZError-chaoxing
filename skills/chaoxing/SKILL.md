---
name: chaoxing
description: 使用站点仓库的隔离编译工具登录学习通、浏览学生课程、读取和填写作业，推进用户指定的章节。
license: MIT
---

# 学习通

只处理学生操作。直接打开个人空间 `https://i.chaoxing.com/`，到站后使用本站工具，无需提前加载定义。只认「我学的课」，不操作教师课程，不用校园题库或历史对话代替当前课表。

- 已确认在目标课程内，执行章节任务直接用 `study`。否则在学习通个人空间 `https://i.chaoxing.com/` 调用 `browser_site_chaoxing__catalog({})`，工具默认切换并只返回「我学的课」。不加 read_only，不手动点菜单或页签。只在 `login_required` 时登录。只有成功返回的列表可用于选课，读取失败不能推断没有某门课，也不要在外层页面搜索。
- 按用户描述、课程全名和教师选择，有歧义先询问。执行章节任务直接用 `browser_site_chaoxing__start_course` 传所选 `open_id`，不预先开课或查目录。仅查看用 `catalog({"kind":"courses","open_id":"所选id"})`，加 `include_chapters=true` 可一并查看目录，不进入小节。标识失效时重新核对返回列表，不猜 ID 或拼网址。
- 找不到指定课时，按 next_offset 续读，有下一页才传 next_page=true，有 folders 才传 folder_id 查对应文件夹。已读范围仍无匹配就列出该账号能看到的候选，请用户确认账号或课名。不要切换账号、换库、打开无关课程或在网页重复搜索。文件夹的结果仅代表该文件夹。
- `pageLoadTimedOut=true` 或 `student_unconfirmed` 时保留原页，报告阻塞，不重新导航、点击或反复读空页。用户继续时优先核对原检查点。
- 登录入口为 `https://i.chaoxing.com/`，未登录时会跳到登录页。进入站内后直接调用 `browser_site_chaoxing__login`，无需另行安装或读取附录。账号密码只在聊天中的安全表单填写，等待用户点击「继续」。模型不会读取密码。`loggedIn=true` 即可确认。`pending` 时用 `browser_get_page` 只读核对当前标签的账号和课程菜单或退出入口，证据充分即可结束登录任务，不再填写或提交。
- 返回 `captcha` 时识别附带的验证码原图，携带同一个 `captcha_id` 和 `captcha_code` 再调用。密码错误与验证码失效分开处理，不能重复提交错误密码。验证码变化或文档更换后重新获取。
- 查作业时，从学生课表直接用 `catalog({"kind":"homework","open_id":"所选课程id"})` 进课并列作业。已在课内用 `list_homework({})`。按 progress 报告进度，deadline 为空表示列表未显示。按 next_offset 续读本页，has_next_page 为真再翻页。all_read 为真即汇总，noProgress 为真即说明阻塞。两种情况都不搜索外层网页。作业和章节测验分别统计。
- 已在课程内只看目录用 `catalog({"kind":"chapters"})`，无需传课程 ID 或手动点页签。read_only=true 仅检查已展开的页面。按 offset 继续，仅进入具体小节时传该小节的 open_id。
- `directory_empty` 表示还没有发布章节，`no_tasks` 表示有内容但没有可确认的任务点。均不能报告全课完成。目录与后来打开的真实小节不一致时，以当前小节明确显示的待办为准，保留已有作答。
- 用户明确要求用邀请码加入课程时，在个人空间找“输入邀请码”，核对课程全名与教师后再加入。“添加课程”可能进入学校选课库。遇到不安全连接提示不要继续访问明文页面。加入后用学生课表核对结果，不重复加入。
- `visual=true` 且 `supported=false` 时，直接截图核对。仅当 `visual_reviewable=true` 且已看清全部选项，才用 `answer_questions` 传题目 id、choices 和 reviewed_options（按 A、B… 顺序列出全部选项原文，不带字母）。不清楚时停下，不用通用控件试点。
- 用户明确允许提交当前章节选择题时，逐题核实实填和题数，用 `submit_quiz`，传 confirm=true、phase=request、按题序的 reviewed（question_id、choices，截图核对题还需 reviewed_options）。仅返回 confirmation_required 时以相同记录传 phase=confirm。再用 chapter_state 查任务标记，不重交。独立作业、考试、听力不走此流程。
- 用户要求答题或试填时直接用 `auto_answer({})`，听力组合题会在工具内转写、整批推理、分组填写并回读。所有条目 verified 且 next_offset=-1 即可报告实填结果，不另行读题、重复核对或暂存。已有答案、题目或音频不明确的条目如实报告，勿重试覆盖。
- 只读听力材料或人工复核听力组合题时用 `read_questions({"transcribe":true})`，按 next_offset 读完。S1、S2 只标记同一段录音内的声音，S? 表示不确定。按题号、原话、称呼和选项核实，不能从声音编号猜性别。偏男声、偏女声是多段声音的估计，需与对话内容交叉核对。返回 listening_id 时，传 question_id、listening_id 和每组一个的 choices（例如 ["1B","2A"]）给 answer_questions。缺失材料、无法区分角色或已有作答冲突时保留待核对。
- 仅当用户明确允许提交当前听力测验、所有材料与实填选项均复核无误且没有提交记录时，按题序传全部 question_id、listening_id 和 choices 给 `submit_listening`，先用 phase=request。若出现同一份试卷的单纯确认框，再用 phase=confirm，遵守应用审批。按章节计数与测验标记确认，结果不明时不重交。
- 作答使用 `browser_site_chaoxing__auto_answer`，每批最多四题，按回执的 `assignment_id` 与 `next_offset` 续批；用户限定题号时传 `question_range={start,end}`，不得扩大范围。只读使用 `browser_site_chaoxing__read_questions`（最多八题）；手工核实后的答案可用 `browser_site_chaoxing__answer_questions` 填写并回读。实填状态自动显示在软件题目面板；`verified` 仅表示实填一致，不表示答案正确或已交卷。
- 恢复已有检查点时先核对原课程，不重新登录或重放导航。
- `browser_site_chaoxing__chapter_state` 只读当前章节、选中页签和所属任务点。课程、章节和任务 iframe 必须来自当前实际文档；预加载页面不能代替当前任务。
- 已在课程或章节内，用户要求继续时直接调用 `browser_site_chaoxing__study`，不必重新列课、读状态、加载附录或建清单。工具自动等待页面并切换页签。返回 `noProgress=true` 时报告具体阻塞，不重复调用或手动点击。`read_only=true` 只复核，`current_only=true` 限定当前小节，`video_only=true` 限定媒体。视频在一次工具调用中等待事件，之后重新检查平台标记。遇到测验或讨论交回 Agent 处理，再继续原用户范围。
- `sync_page` 是软件自动触发的被动同步，不必让用户或 Agent 手动调用；章节状态和小批题目直接进入软件，不占模型历史。混淆字体由读题工具按仓库内的参考字形自动解码；`decode_font` 供单独复核。字形未加载、匹配不唯一或置信度不足时不自动作答。
- 返回 `workflowPending=true` 时保留了检查点。恢复先重新读页面，不重放旧 DOM 定位。发布结果不明时不自动再次发送。

细则见 [登录](references/login.md)、[章节与阅读](references/study.md)、[作业与测验](references/homework.md)。

## 范围与完成依据

只处理用户指定的课程、作业、章节及授权操作。域名、frame/loader 与题目指纹每次重新校验。已存在的不同答案或草稿保留。媒体结束、滚到末页、工具正常返回均不等于平台登记完成。页面规则未命中时可通过通用浏览器工具核对实际页面，证据不足时说明阻塞。

本地补充经验可以保存用户允许的章节/作业 HTTPS 快捷网址，使用前核对站点、课程和实际落地页。共享仓库不保存用户账号、密码、Cookie、会话地址、真实课程资料或聊天记录。
