# ZError · 学习通网站能力包

本仓库维护学习通的网站规则、经验及执行流程。Open 从同一 Git 提交分发 `skills/chaoxing/` 的文档、图谱、图标和隔离编译包 `runtime.json`；软件只提供通用浏览器操作、凭据隔离和授权校验，不内置本站业务流程。

## 开发

```sh
npm ci
npm run dev
```

网站经验地址继续使用 `http://127.0.0.1:8817/experience.json`。不增加 `/v2` 路径或版本参数。保存源码后自动重编译，下一次工具调用使用校验后的新包；当前调用固定原代码版本。修改文档下次请求即生效。

`npm run build` 输出 `dist/experience.json` 与 `dist/runtime.json`；`npm run build:publish` 将完整网站包整理到 `dist/release/`。只发布编译后的 IIFE、SHA-256 及严格工具定义，不向客户端下发 TypeScript 源码；没有旧版脚本产物或回退流程。包内 `apiVersion:2` 只用于格式校验。

## 工具与边界

命名空间为 `browser_site_chaoxing__`：`login`、`catalog`、`start_course`、`chapter_state`、`read_questions`、`answer_questions`、`submit_listening`、`auto_answer`、`study`、`read_document`、`discussion`、`decode_font`。脚本通过固定的 document/media/credentials 命令驱动网页，不使用网页 eval、网络或文件系统。验证码原图交给模型识别，凭据始终由宿主隔离。

读题、填答和复核按小批次进行，实填状态同步到软件题目面板。`auto_answer` 使用页面已公布解析、本地题库和模型；本仓库没有声明远程题库或解析上传服务。字体参考表及许可作为同一编译包的校验资源分发，读题时自动匹配实际字形。未知、含图、截断或低置信度字体题目保留给 Agent 核对，不保存、交卷或伪造完成状态。详见 [作答边界](skills/chaoxing/references/homework.md)。原生浏览器仍需实站回归；本仓库 CI 负责编译契约及确定性流程样例。

## 校验与发布

```sh
npm test
npm run build:publish
```

推送到 `main` 后，GitHub Actions 校验成功才会将完整网站包发布到 [GitHub Releases](https://github.com/Miaozeqiu/ZError-chaoxing/releases)。[下载最新版 experience.json](https://github.com/Miaozeqiu/ZError-chaoxing/releases/latest/download/experience.json)。附件的 `revision` 是源提交 SHA。`release.json` 记录版本、源提交、文件大小和 SHA-256，供匿名 API 限流时校验下载。PR 只校验，失败时保留上一版。本地运行 `npm run build:publish` 在 `dist/release/` 预览附件，无需手动提交编译产物。

MIT，见 [LICENSE](LICENSE)。

`sync_page` 由软件按页面生命周期自动运行，同步章节状态和分页题目；不点击、登录或调用模型。源代码、字体数据和元数据处于同一个构建图，开发热更新同时更新工具定义与资源。
