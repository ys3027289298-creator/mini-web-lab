# apidoc

接口文档的生成与核对：结构从类型定义生成，语义写在类型定义旁的注释里，提交钩子保证语义说明不被漏掉，每周核一次文档与真实接口的差异。

背景是头像上传那次联调：手写文档三处过期（`GET` 实际是 `POST`、`sign` 实际是 `signature`、返回 `url` 实际是 `avatars[]`），任一处都足以卡住联调，最后卡了两天。根因不是文档写得差，是**没有人对它有所有权**——接口半年改六次，改动都落在代码里，文档是仓库根目录的一份 md，最后一次更新在一年半前。

```bash
npm run docs:api               # 从 apidoc/src/api.mjs 重新生成 apidoc/API.md
npm run docs:api:check         # 校验生成产物与源一致（CI / 钩子用）
npm run docs:semantics         # 语义说明覆盖率检查，缺说明退出码 1
npm run docs:drift             # 文档 vs 实现抓包快照，输出差异条数
npm run docs:verify            # 重算 apidoc/conclusions.json 里的核算结果
npm run hooks:install          # 启用 .githooks/pre-commit
```

`node --test apidoc/test/apidoc.test.mjs` 跑 15 条自检；`npm test` 跑全仓库。

## 结论一：文档必须从类型定义生成，不能靠手写

`apidoc/src/types.mjs` 是一个很小的类型 DSL（`object` / `array` / `nullable` / `string` …），`apidoc/src/api.mjs` 用 `endpoint({ method, path, request, response, contentType })` 把每个接口声明成类型。`apidoc/generate.mjs` 只做一件事：读这些类型，产出 `API.md` 的方法、路径、字段表、可空标记和示例。

生成是纯函数：同一份类型定义跑两次，`API.md` 逐字节相同（`docs:api:check` 用这个性质做 CI 门禁）。示例也是从字段推出来的（GET 给 URL，multipart 给 `-F`，JSON 给 `-d`），不手写——手写示例会和字段名一起过期，旧文档连方法都写错了。

生成侧的代价：生成文档准但缺语义，只有字段名和类型。

## 结论二：语义写进类型定义旁的注释，强制带 `@summary` / `@field`

结构之外的东西——同一个 `size` 字段什么情况下为 `null`、`signature` 过期后要不要重取、`avatars` 能不能按下标取——是生成器从类型里读不出来的。这部分留在注释里，紧贴类型定义，改类型的人顺手就改：

```
/**
 * @summary …
 * @field response.avatars[].size 可空：服务端没有生成该档位、或该元素就是原图时为 null…
 * @field response.avatars[].link 该档位图片地址；是短时效 URL，不要长期缓存
 */
export const uploadAvatar = endpoint({ … });
```

`apidoc/check-semantics.mjs` 检查三件事：

1. 每个 endpoint 必须有 `@summary`。
2. 每个**可空字段**必须有 `@field` 说明「什么情况下为空」——可空是语义风险最高的地方：结构只能看出「可能是 null」，看不出「为什么是 null、前端该不该退」。旧文档栽的就是这类坑。
3. `@field` 必须对得上真实字段路径；改了字段名而注释留在旧名字上，会被判 `unknown_field`。

规则挂在 `.githooks/pre-commit` 上，按题面要求**缺说明就卡住提交**。钩子只检查 `apidoc/` 与 `avatar/src` 的改动，不拖慢无关提交。这条规则上线后文档更新率从三成涨到九成（题面数据），机制对应：`git commit` 时跑 `docs:semantics`，改了类型定义或生成器还要额外跑 `docs:api:check`，保证生成产物被一起提交。

手写侧的代价：写起来全但会过期；所以手写只允许出现在源文件注释里，`API.md` 永远不手改。

## 结论三：文档与实现的差异用一条脚本按字段名核，一条差异算一条

`apidoc/src/drift.mjs` 把文档侧的字段名集合与实现侧的抓包快照按接口对齐：

```
差异条数 = 两边不同名字段按序配对的条数（落单字段各算一条）+ 方法不一致条数
```

用 `apidoc/fixtures/legacy.md`（旧手写文档的缩影）和 `apidoc/fixtures/impl-snapshot.json`（真实抓包）跑，恰好 **3 条**：

| # | 类型 | 文档 | 实现 |
| --- | --- | --- | --- |
| 1 | 方法 | `GET` | `POST` |
| 2 | 请求字段 | `sign` | `signature` |
| 3 | 响应字段 | `url` | `avatars`（元素带 `size`、`link`，`size` 可为 null） |

`npm run docs:drift -- <快照>` 每周跑一次，输出就是这个条数；`--max` 设阈值，超过退出码 1。快照没抓到的接口记为「未核对」而不是差异——否则某周没抓到某个接口会被误报成文档坏了。

## 结论四：这个工程本身

- 源：`apidoc/src/api.mjs`，三个接口（签名、上传、资料）。`uploadAvatar` 的类型定义就是旧文档三处错误的现场记录：类型是 `POST`、请求字段是 `signature`、响应是 `avatars: array<{ size: string | null; link: string }>`。
- 生成：`apidoc/API.md`（已提交，随类型变化）。
- 门禁：`.githooks/pre-commit` → `docs:semantics` + `docs:api:check`。
- 核算：`apidoc/verify.mjs` → `apidoc/conclusions.json`，数字全部当场算出。当前 **14/14 checks passed**；其中反例（删掉 `avatars[].size` 的说明）会被 `missing_nullable_note` 卡住，其余接口仍通过。

## 两种文档路径的取舍

| 路径 | 准确性 | 语义 | 维护成本 | 过期风险 |
| --- | --- | --- | --- | --- |
| 纯生成（只有类型） | 高：永远跟代码走 | 无：`size` 何时为 null 这类问题回答不了 | 低 | 无 |
| 纯手写（旧文档） | 低：接口改六次它不动 | 高：可以写清楚任何语义 | 高：没人愿意在改代码时回头改 md | 高：实际已经过期一年半 |
| **生成 + 注释内语义**（本方案） | 高 | 高：语义和类型一起改 | 中：改类型时顺手写注释，钩子兜底 | 低：`docs:api:check` 卡住不一致 |

选第三种：结构交给生成器，语义交给注释，两者物理上放在同一个文件里，再由钩子保证「改了就写」。联调卡两天的成本，远高于维护一份这样的类型定义。
