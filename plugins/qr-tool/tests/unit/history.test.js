import assert from "node:assert/strict";
import test from "node:test";
import { HistoryStore, historyKey } from "../../src/core/history.js";

function createStorage(initial = null) {
  let value = initial;
  return {
    get() {
      return value;
    },
    set(key, next) {
      value = next;
    },
  };
}

test("相同内容合并并置顶", () => {
  const store = new HistoryStore({ storage: createStorage() });

  store.add("gen", { content: "a", time: 1 });
  store.add("gen", { content: "b", time: 2 });
  const entry = store.add("gen", { content: "a", time: 3 });

  const list = store.list("gen");
  assert.equal(list.length, 2);
  assert.equal(list[0].content, "a");
  assert.equal(list[0].time, 3);
  assert.equal(list[1].content, "b");
  assert.ok(entry.id);
});

test("空内容不写入记录", () => {
  const store = new HistoryStore({ storage: createStorage() });
  assert.equal(store.add("gen", { content: "   " }), null);
  assert.equal(store.list("gen").length, 0);
});

test("解析记录按全部结果去重", () => {
  const record = { results: [{ data: "x" }, { data: "y" }] };
  assert.equal(historyKey("dec", record), "x\u0000y");
  assert.equal(historyKey("dec", { results: [] }), "");
});

test("超过上限按 FIFO 淘汰", () => {
  const store = new HistoryStore({ storage: createStorage(), limit: 3 });
  for (let i = 0; i < 5; i += 1) {
    store.add("gen", { content: `item-${i}`, time: i });
  }
  assert.deepEqual(
    store.list("gen").map((item) => item.content),
    ["item-4", "item-3", "item-2"],
  );
});

test("删除、清空与分类互不影响", () => {
  const store = new HistoryStore({ storage: createStorage() });
  const first = store.add("gen", { content: "g1" });
  store.add("gen", { content: "g2" });
  store.add("dec", { results: [{ data: "d1" }] });

  store.remove("gen", first.id);
  assert.deepEqual(
    store.list("gen").map((item) => item.content),
    ["g2"],
  );
  assert.equal(store.list("dec").length, 1);

  store.clear("dec");
  assert.equal(store.list("dec").length, 0);
  assert.equal(store.list("gen").length, 1);

  store.clear("all");
  assert.equal(store.list("gen").length, 0);
});

test("兼容字符串存储与损坏数据", () => {
  const storage = createStorage(JSON.stringify({ gen: [{ content: "x", key: "x" }], dec: [] }));
  const store = new HistoryStore({ storage });
  assert.equal(store.list("gen")[0].content, "x");

  const broken = new HistoryStore({ storage: createStorage("not-json") });
  assert.deepEqual(broken.read(), { gen: [], dec: [] });
});

test("未知类型抛出错误", () => {
  const store = new HistoryStore({ storage: createStorage() });
  assert.throws(() => store.add("unknown", {}), /未知的记录类型/);
  assert.throws(() => store.clear("unknown"), /未知的记录类型/);
});
