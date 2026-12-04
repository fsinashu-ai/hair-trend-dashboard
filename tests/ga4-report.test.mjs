import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { buildRequest, formatReport, main, parseArgs, previousMonth, writeReport } from "../tools/ga4/report.mjs";

const now = new Date("2026-12-01T00:30:00Z");
const env = {
  GA4_PROPERTY_ID: "987654321",
  GOOGLE_SERVICE_ACCOUNT_EMAIL: "fake-service@example.invalid",
  GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "fake-private-key",
  GOOGLE_ADS_CUSTOMER_ID: "876-543-210",
};

test("日本時間の前月を求め、日付境界と年末を扱う", () => {
  assert.deepEqual(previousMonth(new Date("2026-12-31T15:01:00Z")), { start: "2026-12-01", end: "2026-12-31" });
  assert.deepEqual(previousMonth(new Date("2026-12-31T14:59:00Z")), { start: "2026-11-01", end: "2026-11-30" });
  assert.deepEqual(previousMonth(new Date("2024-03-03T00:00:00Z")), { start: "2024-02-01", end: "2024-02-29" });
});

test("引数の既定値と指定値を読み、無効な指定を拒否する", () => {
  assert.deepEqual(parseArgs([], now), { start: "2026-11-01", end: "2026-11-30", dimensions: ["sessionDefaultChannelGroup"], metrics: ["sessions", "totalUsers"], limit: 100 });
  const options = parseArgs(["--start", "2026-10-01", "--end", "2026-10-31", "--dimensions", "date,country", "--metrics", "totalUsers,sessions", "--limit", "12"], now);
  assert.deepEqual(options, { start: "2026-10-01", end: "2026-10-31", dimensions: ["date", "country"], metrics: ["totalUsers", "sessions"], limit: 12 });
  assert.deepEqual(parseArgs(["--dimensions", "customEvent:category_name"], now).dimensions, ["customEvent:category_name"]);
  for (const args of [["--start", "2026-11-01"], ["--start", "2026-02-30", "--end", "2026-03-01"], ["--start", "2026-12-01", "--end", "2026-11-30"], ["--limit", "0"], ["--metrics", "sessions,,totalUsers"], ["--bad", "x"], ["--limit", "1", "--limit", "2"]]) assert.throws(() => parseArgs(args, now));
});

test("Data API のリクエストは最初の指標の降順", () => {
  const options = parseArgs(["--dimensions", "date,country", "--metrics", "totalUsers,sessions", "--limit", "12"], now);
  assert.deepEqual(buildRequest(options), {
    dateRanges: [{ startDate: "2026-11-01", endDate: "2026-11-30" }],
    dimensions: [{ name: "date" }, { name: "country" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }],
    orderBys: [{ metric: { metricName: "totalUsers" }, desc: true }], limit: "12",
  });
});

test("表は指定項目と取得日時を示し、区切り文字と秘密を処理する", () => {
  const options = parseArgs([], now);
  const report = formatReport(options, { rows: [{ dimensionValues: [{ value: "Direct|private@example.invalid fake-token" }], metricValues: [{ value: "10" }, { value: "8" }] }] }, now, ["fake-token"]);
  assert.match(report, /期間: 2026-11-01〜2026-11-30/);
  assert.match(report, /2026\/12\/01 09:30:00 JST/);
  assert.match(report, /読み取りだけ/);
  assert.ok(report.includes("Direct\\|[非表示] [非表示] | 10 | 8"));
  assert.doesNotMatch(report, /private@example\.invalid|fake-token/);
});

test("保存先と内容を差し替えた書き込みで確認", async () => {
  const writes = [];
  await writeReport("表", parseArgs([], now), { mkdirImpl: async (...args) => writes.push(["mkdir", ...args]), writeFileImpl: async (...args) => writes.push(["file", ...args]) });
  assert.match(writes[1][1], /ga4-20261101-20261130-sessionDefaultChannelGroup\.md$/);
  assert.equal(writes[1][2], "表");
  await writeReport("表", parseArgs(["--dimensions", "customEvent:category_name"], now), { mkdirImpl: async () => {}, writeFileImpl: async (...args) => writes.push(["custom", ...args]) });
  assert.match(writes[2][1], /customEvent_category_name\.md$/);
});

test("偽の通信で読み取りスコープ、リクエスト、保存と画面表示を確認", async () => {
  let request;
  let saved;
  const printed = [];
  const code = await main({ args: [], now, env, getToken: async (_config, _fetch, _now, scope) => { assert.equal(scope, "https://www.googleapis.com/auth/analytics.readonly"); return "fake-token"; }, fetchImpl: async (url, init) => { request = { url, init }; return { ok: true, json: async () => ({ rows: [{ dimensionValues: [{ value: "fake-token 987654321 fake-service@example.invalid 876543210 876-543-210" }], metricValues: [{ value: "7" }, { value: "5" }] }] }) }; }, save: async (text) => { saved = text; }, output: (text) => printed.push(text), errorOutput: () => assert.fail("エラーは想定外です") });
  assert.equal(code, 0);
  assert.equal(request.init.method, "POST");
  assert.match(request.url, /:runReport$/);
  assert.deepEqual(JSON.parse(request.init.body), buildRequest(parseArgs([], now)));
  assert.equal(saved, printed[0]);
  for (const secret of ["fake-token", "987654321", "fake-service@example.invalid", "876543210", "876-543-210", "fake-private-key"]) assert.ok(!saved.includes(secret));
});

test("実際のトークン生成でも読み取りスコープを使う（通信は偽物）", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  const fakeEnv = { ...env, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey };
  let calls = 0;
  const code = await main({ env: fakeEnv, now, args: [], output: () => {}, errorOutput: () => assert.fail("エラーは想定外です"), save: async () => {}, fetchImpl: async (url, init) => {
    calls++;
    if (String(url).includes("oauth2.googleapis.com")) {
      const claims = JSON.parse(Buffer.from(init.body.get("assertion").split(".")[1], "base64url").toString("utf8"));
      assert.equal(claims.scope, "https://www.googleapis.com/auth/analytics.readonly");
      return { ok: true, json: async () => ({ access_token: "fake-token" }) };
    }
    return { ok: true, json: async () => ({ rows: [] }) };
  } });
  assert.equal(code, 0);
  assert.equal(calls, 2);
});

test("不正な引数、API エラー、トークンエラーは情報を隠して失敗する", async () => {
  const errors = [];
  const common = { env, now, output: () => assert.fail("出力は想定外です"), errorOutput: (text) => errors.push(text), save: async () => assert.fail("保存は想定外です") };
  assert.equal(await main({ ...common, args: ["--limit", "-1"], fetchImpl: async () => assert.fail("通信は想定外です") }), 1);
  assert.equal(await main({ ...common, args: [], getToken: async () => { throw new Error("fake-private-key"); } }), 1);
  assert.equal(await main({ ...common, args: [], getToken: async () => "fake-token", fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: { message: "fake-token 987654321 fake-service@example.invalid" } }) }) }), 1);
  assert.match(errors[2], /HTTP 403/);
  assert.doesNotMatch(errors.join(" "), /fake-token|987654321|fake-private-key|fake-service@example\.invalid/);
});
