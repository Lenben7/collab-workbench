// 示例任务:问候函数
// 纯演示,零第三方依赖,Node ESM。

import { pathToFileURL } from 'node:url';

/**
 * 返回对 name 的问候语。
 *
 * @param {string} name 要问候的名字,必须是非空字符串
 * @returns {string} 形如 "你好,小明!" 的问候语
 * @throws {Error} 当 name 为空字符串、null 或非字符串时
 */
export function greet(name) {
  if (typeof name !== 'string' || name === '') {
    throw new Error('name 必须是非空字符串');
  }
  return `你好,${name}!`;
}

// 手写断言:仅在直接运行 `node hello.mjs` 时执行,被 import 时不执行。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const assertEqual = (actual, expected, label) => {
    if (actual !== expected) {
      throw new Error(`${label}: 期望 ${JSON.stringify(expected)},实际 ${JSON.stringify(actual)}`);
    }
    console.log(`PASS ${label}`);
  };

  const assertThrows = (fn, label) => {
    let threw = false;
    try {
      fn();
    } catch (err) {
      if (!(err instanceof Error)) {
        throw new Error(`${label}: 抛出的不是 Error`);
      }
      threw = true;
    }
    if (!threw) throw new Error(`${label}: 期望抛出 Error,实际未抛出`);
    console.log(`PASS ${label}`);
  };

  assertEqual(greet('小明'), '你好,小明!', "greet('小明')");
  assertThrows(() => greet(''), "greet('') 抛出 Error");
  assertThrows(() => greet(null), 'greet(null) 抛出 Error');
  assertThrows(() => greet(42), 'greet(42) 抛出 Error');
  assertThrows(() => greet(undefined), 'greet(undefined) 抛出 Error');
  assertThrows(() => greet({}), 'greet({}) 抛出 Error');
  console.log('全部断言通过');
}
