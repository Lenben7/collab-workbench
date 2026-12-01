# 实现说明:20261201-sample-hello

- job: 20261201-sample-hello
- 实现: DSH (DeepSeek Harness)
- 状态: impl(已交付,等审查)
- 依据: `C:\AI_Project\collab\jobs\20261201-sample-hello\00-spec.md`
- 环境: Windows,Node v24.14.1

## 一、改动文件(绝对路径)

| 文件 | 操作 | 说明 |
|---|---|---|
| `C:\AI_Project\demo\hello.mjs` | 新增 | 唯一交付物。ESM 模块,导出 `greet(name)`,零第三方依赖。 |
| `C:\AI_Project\collab\jobs\20261201-sample-hello\10-impl.md` | 新增 | 本交接文件(交接台例外,符合规格验收标准 4)。 |
| `C:\AI_Project\collab\jobs\20261201-sample-hello\status.json` | 更新 | 改为 `state=impl`、`owner=codex`(CLI 因沙箱 EPERM,用文件工具等价写入,详见第五节)。 |

`C:\AI_Project\demo` 下没有其他新增文件(无 `package.json`、无测试文件、无依赖目录)。

## 二、实现要点(`C:\AI_Project\demo\hello.mjs`)

- `export function greet(name)`:
  - `typeof name !== 'string' || name === ''` 时 `throw new Error('name 必须是非空字符串')`;
  - 否则返回 `` `你好,${name}!` ``。
  - 统一抛 `Error` 本体(不是仅 `TypeError`),保证 `instanceof Error` 成立。
- 模块只有一个 import:`node:url` 的 `pathToFileURL`,属 Node 内置模块,非第三方依赖。
- 文件内附手写断言(规格「不做单元测试框架,手写断言即可」),用 `import.meta.url === pathToFileURL(process.argv[1]).href` 守卫:**仅 `node hello.mjs` 直接运行时执行,被 `import` 时不执行、无副作用**。

## 三、验证方式(命令 + 预期输出)

以下命令均在 `C:\AI_Project\demo` 下执行。已实际运行,结果与预期一致。

### 1. 直接运行内置断言

```powershell
cd C:\AI_Project\demo
node .\hello.mjs
```

预期输出(实际输出一致,退出码 0):

```
PASS greet('小明')
PASS greet('') 抛出 Error
PASS greet(null) 抛出 Error
PASS greet(42) 抛出 Error
PASS greet(undefined) 抛出 Error
PASS greet({}) 抛出 Error
全部断言通过
```

### 2. 独立 import 交叉验证(验收标准 1、2)

```powershell
node --input-type=module -e "import { greet } from 'file:///C:/AI_Project/demo/hello.mjs'; console.log('greet=' + greet('小明')); for (const v of ['', null, 42, undefined, {}, []]) { try { greet(v); console.log('NO_THROW ' + String(v)); process.exitCode = 1; } catch (e) { console.log('THROWN ' + typeof v + ' ' + (e instanceof Error) + ' ' + e.message); } }"
```

预期输出(实际一致):

```
greet=你好,小明!
THROWN string true name 必须是非空字符串
THROWN object true name 必须是非空字符串
THROWN number true name 必须是非空字符串
THROWN undefined true name 必须是非空字符串
THROWN object true name 必须是非空字符串
THROWN object true name 必须是非空字符串
```

说明:`import` 时没有打印任何 `PASS` 行,证明内置断言无导入副作用。

### 3. 语法 / ESM 检查(验收标准 3)

```powershell
node --check .\hello.mjs
```

预期:无输出,退出码 0(实测 `[exit code: 0]`)。`.mjs` 扩展名 + `export` 即 ESM,无需 `package.json`。

### 4. 依赖检查(验收标准 3)

```powershell
Select-String -Path .\hello.mjs -Pattern '^\s*import\s'
```

预期只匹配 `import { pathToFileURL } from 'node:url';`,无任何第三方包名。

## 四、逐条对照验收标准

1. `greet('小明')` 返回 `"你好,小明!"` —— 通过(验证 1、2)。
2. 空字符串 / null / 非字符串抛 `Error` —— 通过(验证 1、2,`instanceof Error` 均为 `true`;另测 undefined、number、object、array)。
3. ESM、零第三方依赖 —— 通过(`.mjs` + `export`;唯一 import 是 `node:url` 内置)。
4. 交接文件写在交接台 —— 通过(本文件与 `status.json` 均在 `C:\AI_Project\collab\jobs\20261201-sample-hello\`)。

## 五、没做完的 / 疑虑 / 待确认

- **无未完成项**,规格内验收标准全部实现并实测通过。
- 待确认(规格未写清,未擅自改行为):
  1. **纯空白字符串**(如 `'   '`)规格未定义。当前实现不 trim,`greet('   ')` 返回 `"你好,   !"`(不抛错)。若期望按「空」处理,需编排在规格中明确。
  2. **首尾空格**是否要 trim、**名字中的特殊字符**是否要转义/校验,规格未定义,当前原样拼接。
  3. 内置断言写在 `hello.mjs` 内并以「直接运行」守卫,规格未要求也不禁止;若审查要求交付物保持**零副作用纯净模块**(不接受文件内断言),可改为独立验证脚本,请审查/编排指明。
- 未偏离规格的其他地方。
- **实现环境偏差(状态更新方式)**:本会话沙箱在 Windows 下对 `C:\AI_Project\collab` 只允许「文件工具」写入,sandboxed 进程写入被拒。执行 `node "C:\AI_Project\collab\bin\hub.mjs" set 20261201-sample-hello impl --owner codex` 时报
  `Error: EPERM: operation not permitted, open 'C:\AI_Project\collab\jobs\20261201-sample-hello\status.json'`(退出码 1)。
  因此按 `hub.mjs` 中 `writeStatus` 的等价语义(仅更新 `state` / `owner` / `updated` 三个字段,`attempts` 不动)用文件工具写入了 `status.json`。随后 `node "C:\AI_Project\collab\bin\hub.mjs" list` 实测输出:
  ```
  状态      负责人    尝试  id
  impl      codex     0     20261201-sample-hello
  ```
  该差异仅是实现环境限制,不涉及需求或产物行为;请审查知悉。
