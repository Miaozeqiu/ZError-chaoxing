const text = { type: 'string' }, flag = { type: 'boolean' }
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum })
const array = (items, maxItems) => ({ type: 'array', items, maxItems })
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const item = object({ teacher: text, source: text, id: text, title: text, kind: text, status: text, url: text }, ['id', 'title', 'kind', 'status', 'url'])
const actual = object({ choices: array(text, 16), blanks: array(text, 16) })
const question = object({ actual, visual_reviewable: flag, listening_id: text, listening_groups: integer(1,8), listening_status: text, transcript: text, order: integer(1, 10000), subject_type: integer(0, 20), id: text, number: integer(1, 10000), stem: text, type: text, supported: flag, visual: flag,
  options: array(object({ key: text, text, selected: flag }, ['key', 'text', 'selected']), 32),
  blanks: array(object({ index: integer(1, 16), filled: flag }, ['index', 'filled']), 16), reviewAnswer: text,
}, ['id', 'number', 'stem', 'type', 'supported', 'visual', 'options', 'blanks', 'reviewAnswer'])
const chapter = object({ key: text, course_key: text, title: text, number: text, tab: integer(1,40), total_tabs: integer(0,40), remaining: integer(-1,10000), complete: flag, loaded: flag, content_only: flag, jobs: array(item,40) })
const result = object({ chapter, noProgress: flag, pageLoadTimedOut: flag, status: text, message: text, loggedIn: flag, captchaImage: text, captcha_id: text,
  items: array(item, 40), questions: array(question, 8), total: integer(0, 1000000), next_offset: integer(-1, 10000),
  assignment_id: text, title: text, retryAfterMs: integer(0, 30000), complete: flag, workflowPending: flag, workflowContinue: flag, topic: text, discussion_id: text, replies: array(text, 6),
}, ['status', 'message'])
const submissionResult = object({ status: text, message: text, chapter, noProgress: flag, complete: flag, workflowPending: flag, retryAfterMs: integer(0, 30000) }, result.required)
const catalogResult = object({ ...result.properties, items: array(object({ ...item.properties, deadline: text }, item.required), 40),
  folders: array(object({ id: text, title: text }, ['id', 'title']), 40),
  progress: object({ completed: integer(0, 1000000), total: integer(0, 1000000) }, ['completed', 'total']), has_next_page: flag, all_read: flag,
}, result.required)
const homeworkResult = object(Object.fromEntries(['status', 'message', 'noProgress', 'complete', 'pageLoadTimedOut', 'items', 'progress', 'total', 'next_offset', 'has_next_page', 'all_read'].map(key => [key, catalogResult.properties[key]])), result.required)
const read = ['document.list', 'document.frames', 'document.query', 'document.value', 'document.glyphs', 'resource.read', 'browser.wait'], wait = ['browser.wait'], click = ['document.click']
const tool = (name, description, properties, required, commands, output = result, argumentHint) => ({
  name, description, parameters: { ...object(properties, required), ...(argumentHint ? { description: argumentHint } : {}) },
  result: output, commands: [...new Set(commands), ...(['catalog', 'start_course', 'study'].includes(name) ? ['page.wait'] : [])],
})
const range = object({ start: integer(1,10000), end: integer(1,10000) }, ['start','end'])
const service = ['service.session','service.check','service.request','service.read','state.read','state.write','payload.from_state']
export const tools = [
  tool('sync_page', '后台只读同步当前章节计数、真实任务点和少量题目到软件；不登录、不调用模型、不填写网页。', { offset: integer(0,10000) }, [], [...read,'document.compare','questions.publish','context.publish']),
  tool('chapter_state', '只在用户要求查看状态时读取当前小节，执行任务直接用 study。content_only=true 表示纯图文页，没有任务点。iframe 绑定到其所属元素；缺失计数、空列表或其他课程的框架不能视为完成。', {}, [], [...read, 'document.compare']),
  tool('decode_font', '只读识别当前学习通混淆字体，用仓库内参考字形与置信度规则解码，不更改网页。通常读题工具会自动处理；低置信度返回 needs_review，不能猜测作答。', { offset: integer(0,10000) }, [], [...read]),
  tool('auto_answer', '要求作答时直接调用，默认每批四道大题，含听力组合题。自动转写、按小题和当前选项批量生成答案、填写并回读。无需先调 read_questions 或另调 answer_questions。跳过已有答案和材料不足的题，不暂存、不提交。续批保持 assignment_id，offset 传 next_offset。',
    { question_range: range, offset: integer(0,10000), limit: integer(1,4), assignment_id: text, use_model: flag }, [], [...read, ...click, ...service, 'document.fill','document.compare','knowledge.search','model.generate','media.transcribe','document.edit','questions.publish']),
  tool('sync_review', '自动采集已打开解析页中的官方答案并同步题库。只有全部题目、题数、课程和试卷身份一致才上传完整副本。后台不弹登录、不调用模型；服务器已有副本时不重复上传。',
    {}, [], [...read, ...service, 'document.compare']),
  tool('login', '登录当前站点。凭据由宿主在聊天表单中收集并安全填写，模型不可读取。返回 captcha 时识别附图，以相同 captcha_id 和 captcha_code 再调用；验证码或密码错误按实际网页分别处理。pending 时只读核对当前页，勿重复提交。',
    { captcha_id: text, captcha_code: text, replace_credentials: flag }, [], [...read, ...wait, ...click, 'document.navigate', 'document.image', 'document.fill', 'credentials.request', 'credentials.fill']),
  tool('list_homework', '在当前学生课程查询作业、未交作业、进度或截止时间。首次传 {}，自动切到作业并读取全部筛选，不打开作业、不进入答题。progress 为平台完成数和总数。deadline 为空表示列表未显示，不搜外层页面。all_read=true 即可汇总，否则先按 next_offset 分批，再按 has_next_page 传 next_page=true。不能按同名关联章节测验。',
    { offset: integer(0, 10000), next_page: flag }, [], ['document.list', 'document.query', 'document.click', 'browser.wait'], homeworkResult,
    '第一次查询直接传空对象 {}，不要加 parameters 或其他外层字段。仅续读时传 {"offset":40} 或 {"next_page":true}。'),
  tool('catalog', '首次传 {} 自动切到「我学的课」。按列表选课，未找到才按回执续读或用 folder_id 查文件夹。执行章节用 start_course。只看目录传 open_id=课程id 和 include_chapters=true。查作业直接传 kind=homework 和 open_id=课程id，一步进课并只列作业。已在课程内用 list_homework，进入具体作业才传 kind=homework 和 open_id=作业id。课内看目录用 kind=chapters，open_id 此时仅选小节。仅当明确禁止导航或展开时传 read_only=true。',
    { read_only: flag, kind: { type: 'string', enum: ['courses', 'homework', 'chapters'] }, offset: integer(0, 10000), title: text, open_id: text, folder_id: text, include_chapters: flag, next_page: flag }, [], [...read, ...click, ...wait, 'document.compare', 'document.navigate'], catalogResult),
  tool('read_questions', '只读当前作业或章节测验的小批题干、选项、实填值与解析，每次最多八题。听力题用 transcribe=true 获取本题音频的英文转写，未取到或不能核对小题时不要猜。听力题有 listening_id 时可核实每组后用 answer_questions，supported=false 不排除有完整分组和音频的听力题。保留 question id 用于填写；含图、截断、低置信度字体或复杂题型不自动填写。用户要求自动作答时使用 auto_answer。',
    { question_range: range, assignment_id: text, offset: integer(0, 10000), limit: integer(1, 8), transcribe: flag }, [], [...read, 'document.compare', 'questions.publish', 'media.transcribe']),
  tool('answer_questions', '填写已核实的答案并回读，传 question_id 和 choices 或 blanks。visual_reviewable=true 的单选题须先用 browser_screenshot 核对原图，再附 reviewed_options（按 A、B… 顺序给出全部选项原文，不带字母）。看不清或不支持时停止，不改用网页点击。听力题另传 listening_id 和带组号的 choices。保留冲突答案，仅 save_draft=true 且本批听力全部核实时才暂存，不交卷。',
    { save_draft: flag, total: integer(0, 10000), answers: { ...array(object({ question_id: text, listening_id: text, source: text, choices: array(text, 16), reviewed_options: array(text, 16), blanks: array(text, 16) }, ['question_id']), 8), minItems: 1 } }, ['answers'], [...read, ...click, 'document.fill', 'document.edit', 'document.compare', 'questions.publish']),
  tool('submit_quiz', '仅限用户已明确允许提交的章节选择题测验。按题序传全部已核实的 question_id、choices 和视觉核对题的 reviewed_options。获授权后两步均传 confirm=true，首次 phase=request，只有返回 confirmation_required 才用 phase=confirm。只核对并提交，不填答。不适用于作业、考试、听力。结果不明或 noProgress 时禁止改用网页点击，按章节状态核实完成。',
    { phase: {type:'string',enum:['request','confirm']}, confirm: flag, reviewed: { ...array(object({question_id: text, choices: array(text,16), reviewed_options: array(text,16)}, ['question_id','choices']), 8), minItems:1 } }, ['phase','confirm','reviewed'], [...read, ...click, 'document.compare'], submissionResult),
  tool('submit_listening', '仅在用户明确授权提交本节测验，且已复核全部听力材料、题目和已有作答后使用。按原顺序提供所有已复核的 question_id、listening_id 和带组号的 choices，不改写答案。首次 phase=request。只有已核对的同一份试卷出现确认提交弹窗时才用 phase=confirm。检查平台状态，不得重复提交。',
    { phase: {type:'string',enum:['request','confirm']}, confirm: flag, reviewed: { ...array(object({question_id: text, listening_id: text, choices: array(text,8)}, ['question_id','listening_id','choices']), 4), minItems:1 } }, ['confirm','reviewed'], [...read, ...click, 'document.compare'], submissionResult),
  tool('start_course', '执行指定课程的章节任务。open_id 必须来自刚才 catalog(kind=courses) 的学生课程 id，不传课程名。工具重新核对课程后进入章节，已有检查点时续办。仅查看课程或章节请用 catalog。',
    { open_id: text, current_only: flag, video_only: flag, muted: flag, chapter_range: range }, ['open_id'], [...read, ...click, 'document.navigate','document.compare','document.reveal','document.scroll','document.select','media.read','media.play','media.mute','media.wait','workflow.checkpoint']),
  tool('study', '已在课程或小节内，直接调用本工具推进，无需先查状态。current_only=true 限定当前小节。自动等待加载、识别图文页、切换页签和处理视频课件。noProgress=true 时停止并说明原因。视频通过媒体事件等待，结束后重新检查平台标记；测验和讨论返回 needs_quiz/needs_discussion 给 Agent 处理后继续。中断后从检查点重新观察，不重放旧控件。不会仅因视频结束就宣称章节完成。',
    { read_only: flag, current_only: flag, video_only: flag, muted: flag, chapter_range: range }, [], [...read, ...wait, ...click, 'document.compare', 'document.reveal', 'document.scroll', 'document.select', 'media.read', 'media.play', 'media.mute', 'media.wait', 'workflow.checkpoint']),
  tool('read_document', '读取或推进当前 PDF、PPT、图书阅读器的真实下一页、页面选择或滚动控件。read_only=true 仅观察。停留要求和任务完成以平台为准，不伪造阅读统计。',
    { read_only: flag }, [], [...read, ...wait, ...click, 'document.compare', 'document.scroll', 'document.select']),
  tool('discussion', '读取当前章节讨论题目和最多六条匿名回复。用户已要求回复时，由 Agent 独立组织正文，再携带当前 discussion_id 和 reply 调用；发布后回读，结果不明时不自动重发。',
    { discussion_id: text, reply: text }, [], [...read, ...wait, ...click, 'document.fill', 'document.compare', 'workflow.checkpoint']),
]
