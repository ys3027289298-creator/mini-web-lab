# HTTP API

> 本文件由 `apidoc/generate.mjs` 从 `apidoc/src/api.mjs` 生成，不要手改。
> 结构字段来自类型定义；语义说明来自类型定义旁的注释。
> 每周用 `npm run docs:drift -- <抓包快照>` 核对文档与实现是否一致。

## 接口总览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/avatar/signature` | 取头像上传的一次性签名。客户端先调这里，再把返回值里的 signature 作为上传表单字段。 |
| POST | `/api/avatar/upload` | 提交原图后，服务端按档位生成 avatars 数组；客户端按 size 选图，null 档代表原图。 |
| GET | `/api/profile` | 读当前用户资料。 |

## POST `/api/avatar/signature`

**语义：** 取头像上传的一次性签名。客户端先调这里，再把返回值里的 signature 作为上传表单字段。

### 请求字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `filename` | `string` | 否 |  |
| `contentType` | `string` | 否 |  |

### 响应字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `signature` | `string` | 否 | 一次性签名串；上传时表单字段名必须是 signature（历史文档曾误写成 sign） |
| `expiresIn` | `number` | 否 | 签名有效秒数；过期后上传会被 401 拒绝，需要重新获取，不要在客户端缓存超过这个时长 |

### 示例

```bash
curl -X POST 'https://example.com/api/avatar/signature' \
  -H 'content-type: application/json' \
  -d '{"filename":"string","contentType":"string"}'
```

## POST `/api/avatar/upload`

**语义：** 提交原图后，服务端按档位生成 avatars 数组；客户端按 size 选图，null 档代表原图。

请求体类型：`multipart/form-data`

### 请求字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `file` | `binary` | 否 |  |
| `signature` | `string` | 否 | 取签名接口下发的签名串，字段名是 signature 不是 sign；缺失或与签名不一致会被服务端拒绝 |

### 响应字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `avatars` | `array<object>` | 否 | 头像档位列表；顺序不代表优先级，按 size 匹配，不要依赖下标 |
| `avatars[].size` | `string \| null` | 是 | 可空：服务端没有生成该档位、或该元素就是原图时为 null；此时 link 指向原图，前端应把 null 档当原图展示 |
| `avatars[].link` | `string` | 否 | 该档位图片地址；是短时效 URL，不要写进数据库或长期缓存 |

### 示例

```bash
curl -X POST 'https://example.com/api/avatar/upload' \
  -F 'file=@me.png;type=image/png' \
  -F 'signature=<signature>'
```

## GET `/api/profile`

**语义：** 读当前用户资料。

### 请求字段

_无字段_

### 响应字段

| 字段 | 类型 | 可空 | 说明 |
| --- | --- | --- | --- |
| `id` | `string` | 否 |  |
| `name` | `string` | 否 |  |
| `avatarUrl` | `string \| null` | 是 | 可空：用户从未上传过头像时为 null；前端应退回首字母占位图，而不是请求空地址 |
| `verified` | `boolean` | 否 |  |

### 示例

```bash
curl 'https://example.com/api/profile'
```
