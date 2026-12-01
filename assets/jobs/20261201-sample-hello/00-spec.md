# 示例任务:问候函数

- job: 20261201-sample-hello
- 状态: ready
- 编排: Claude
- 创建: 2026-12-01
- 工作目录: C:\AI_Project\demo

## 目标
用最小任务跑通「规格 → 实现 → 审查 → 裁决」全流程,产出一份可参照的范例。

## 背景与约束
- 纯演示,零依赖,Node ESM。
- 工作目录 `C:\AI_Project\demo`。

## 交付物(写到绝对路径)
- `C:\AI_Project\demo\hello.mjs`,导出 `greet(name: string): string`

## 验收标准
1. `greet('小明')` 返回 `"你好,小明!"`
2. 传入空字符串、null、非字符串时抛出 `Error`
3. 文件为 ESM 模块,不引入任何第三方依赖
4. 交接文件(`10-impl.md`、`status.json`)写在交接台,不在此限

## 明确不做的事
- 不做多语言
- 不做单元测试框架,手写断言即可

## 待确认
- 无
