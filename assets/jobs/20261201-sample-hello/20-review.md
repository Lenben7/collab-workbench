判定:PASS

## 逐条验收
- [过] 标准1:`greet('小明')` 返回 `"你好,小明!"`;已实际运行验证。
- [过] 标准2:传入空字符串、`null`、数字、`undefined`、对象及数组时,均抛出 `Error`;已实际运行验证。
- [过] 标准3:`hello.mjs` 使用 ESM 语法,唯一 import 为 Node 内置模块 `node:url`,未引入第三方依赖;`node --check` 通过。
- [过] 标准4:`10-impl.md` 和 `status.json` 均位于交接台任务目录。

## 问题清单
- 无

## 需编排确认
- 无