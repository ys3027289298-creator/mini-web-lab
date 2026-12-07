// 接口类型定义：结构只写在这里，语义写在紧邻每个 endpoint 的注释里。
//
// 规则：
// 1. 学完一个接口，先改这里的类型，再运行 `npm run docs:api` 生成 `apidoc/API.md`。
// 2. 每个 endpoint 必须有 `@summary`；每个可空字段必须有 `@field` 说明「什么情况下为空」。
// 3. 提交钩子会读这份源文件；缺说明、说明指向不存在的字段，都会被拒绝提交。
//
// 注释与类型放在一起，是为了让改类型的人顺手改语义，而不是等文档过期后由下一个人考古。

import { endpoint, object, string, number, boolean, binary, array, nullable } from './types.mjs';

/**
 * @summary 取头像上传的一次性签名。客户端先调这里，再把返回值里的 signature 作为上传表单字段。
 * @field response.signature 一次性签名串；上传时表单字段名必须是 signature（历史文档曾误写成 sign）
 * @field response.expiresIn 签名有效秒数；过期后上传会被 401 拒绝，需要重新获取，不要在客户端缓存超过这个时长
 */
export const getUploadSignature = endpoint({
  method: 'POST',
  path: '/api/avatar/signature',
  request: object({
    filename: string(),
    contentType: string(),
  }),
  response: object({
    signature: string(),
    expiresIn: number(),
  }),
});

/**
 * 上传头像。
 *
 * 这份类型定义就是旧文档三处错误的现场记录：旧文档写 GET、签名字段写 sign、
 * 返回 { url }；实现是 POST、字段 signature、返回 avatars[]。类型以这里为准，
 * `apidoc/API.md` 由它生成，`apidoc/drift.mjs` 每周把它和真实抓包快照比一次。
 *
 * @summary 提交原图后，服务端按档位生成 avatars 数组；客户端按 size 选图，null 档代表原图。
 * @field request.signature 取签名接口下发的签名串，字段名是 signature 不是 sign；缺失或与签名不一致会被服务端拒绝
 * @field response.avatars 头像档位列表；顺序不代表优先级，按 size 匹配，不要依赖下标
 * @field response.avatars[].size 可空：服务端没有生成该档位、或该元素就是原图时为 null；此时 link 指向原图，前端应把 null 档当原图展示
 * @field response.avatars[].link 该档位图片地址；是短时效 URL，不要写进数据库或长期缓存
 */
export const uploadAvatar = endpoint({
  method: 'POST',
  path: '/api/avatar/upload',
  contentType: 'multipart/form-data',
  request: object({
    file: binary(),
    signature: string(),
  }),
  response: object({
    avatars: array(object({
      size: nullable(string()),
      link: string(),
    })),
  }),
});

/**
 * @summary 读当前用户资料。
 * @field response.avatarUrl 可空：用户从未上传过头像时为 null；前端应退回首字母占位图，而不是请求空地址
 */
export const getProfile = endpoint({
  method: 'GET',
  path: '/api/profile',
  request: object({}),
  response: object({
    id: string(),
    name: string(),
    avatarUrl: nullable(string()),
    verified: boolean(),
  }),
});
