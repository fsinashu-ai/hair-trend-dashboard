import test from "node:test";
import assert from "node:assert/strict";
import { buildQuery, formatReport, getRows, main, parseArguments, writeReport } from "../tools/google-ads/report.mjs";

const now = new Date("2026-12-03T15:30:00Z");
const env = { GOOGLE_SERVICE_ACCOUNT_EMAIL: "fake@example.invalid", GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "fake-private-key", GOOGLE_ADS_LOGIN_CUSTOMER_ID: "222-333-4444", GA4_PROPERTY_ID: "987654321" };
const options = parseArguments([], now);
const good = (body) => ({ ok: true, status: 200, json: async () => body });

test("日本時間の昨日までの30日と引数を読み取る", () => {
  assert.deepEqual(options, { start: "2026-11-04", end: "2026-12-03", type: "campaign", withCost: false });
  assert.deepEqual(parseArguments(["--start", "2024-02-01", "--end", "2024-02-29", "--type", "keyword", "--with-cost"], now), { start: "2024-02-01", end: "2024-02-29", type: "keyword", withCost: true });
  for (const args of [["--start", "2024-01-01"], ["--type", "other"], ["--start", "2024-02-30", "--end", "2024-03-01"], ["--with-cost", "--with-cost"], ["--type", "conversion_action", "--with-cost"], ["--unknown"]]) assert.throws(() => parseArguments(args, now));
});

test("各種別の粒度で問い合わせ、費用は明示した時だけ含む", () => {
  const expected = {
    campaign: ["campaign.name", "FROM campaign"],
    ad_group: ["ad_group.name", "FROM ad_group"],
    keyword: ["ad_group_criterion.keyword.text", "FROM keyword_view"],
    search_term: ["search_term_view.search_term", "FROM search_term_view"],
    conversion_action: ["segments.conversion_action_name", "FROM customer"],
    daily: ["segments.date", "FROM customer"],
  };
  for (const [type, pieces] of Object.entries(expected)) {
    const query = buildQuery({ ...options, type });
    for (const piece of pieces) assert.ok(query.includes(piece));
    assert.match(query, /metrics\.conversions/);
    assert.doesNotMatch(query, /cost_micros/);
    if (type === "conversion_action") assert.doesNotMatch(query, /metrics\.(impressions|clicks)/);
    else {
      assert.match(query, /metrics\.impressions.*metrics\.clicks/);
      assert.match(buildQuery({ ...options, type, withCost: true }), /metrics\.cost_micros/);
    }
  }
});

test("偽 fetch でアカウント自動選択と読み取りリクエストを確かめる", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    return calls.length === 1 ? good({ resourceNames: ["customers/1112223333"] }) : good([{ results: [{ campaign: { name: "例" }, metrics: { impressions: "10", clicks: "2", conversions: 1 } }] }]);
  };
  const result = await getRows(options, { customerId: "", loginCustomerId: "2223334444", apiVersion: "v24" }, "fake-token", fakeFetch);
  assert.equal(result.rows.length, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[0].url, /customers:listAccessibleCustomers$/);
  assert.equal(calls[0].init.method, undefined);
  assert.match(calls[1].url, /googleAds:searchStream$/);
  assert.equal(calls[1].init.method, "POST");
  assert.equal(calls[1].init.headers["login-customer-id"], "2223334444");
  assert.equal(calls[1].init.headers["developer-token"], undefined);
  assert.equal(JSON.parse(calls[1].init.body).query, buildQuery(options));
  for (const [resourceNames, message] of [[[], /アカウントがありません/], [["customers/1112223333", "customers/4445556666"], /アカウントが複数あります/]]) {
    await assert.rejects(getRows(options, { customerId: "", loginCustomerId: "", apiVersion: "v24" }, "fake-token", async () => good({ resourceNames })), message);
  }
  await assert.rejects(getRows(options, { customerId: "", loginCustomerId: "", apiVersion: "v24" }, "fake-token", async () => good(null)), /アカウントがありません/);
});

test("表は値を伏せ、改行と区切りを安全に扱い、費用を指定時だけ表示する", () => {
  const row = { campaign: { name: "広告|fake@example.invalid 1112223333\n名称" }, metrics: { impressions: "13", clicks: "3", conversions: 0.5, costMicros: "1250000" } };
  const report = formatReport(options, [row], now, ["1112223333"]);
  assert.match(report, /読み取りだけ/);
  assert.match(report, /2026\/12\/04/);
  assert.match(report, /広告\\\|\[非表示\] \[非表示\] 名称/);
  assert.doesNotMatch(report, /費用|1250000|fake@example/);
  assert.match(formatReport({ ...options, withCost: true }, [row], now), /費用[\s\S]*1\.25/);
  assert.match(formatReport({ ...options, type: "conversion_action" }, [{ segments: { conversionActionName: "予約" }, metrics: { conversions: 3 } }], now), /予約 \| 3/);
});

test("出力と保存は同じ内容で、ID・認証情報を伏せる", async () => {
  const calls = [];
  const saved = [];
  const output = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return good({ resourceNames: ["customers/1112223333"] });
    return good([{ results: [{ campaign: { name: "1112223333 111-222-3333 2223334444 987654321 fake-token fake@example.invalid fake-private-key" }, metrics: { impressions: 1 } }] }]);
  };
  const code = await main({ args: [], env: { ...env, GA4_PROPERTY_ID: "properties/987654321" }, now, fetchImpl: fakeFetch, tokenProvider: async (_c, _f, _n, scope) => { assert.equal(scope, "https://www.googleapis.com/auth/adwords"); return "fake-token"; }, output: (x) => output.push(x), save: async (text) => saved.push(text), errorOutput: assert.fail });
  assert.equal(code, 0);
  assert.equal(saved[0], output[0]);
  for (const secret of ["1112223333", "111-222-3333", "2223334444", "987654321", "fake-token", "fake@example.invalid", "fake-private-key"]) assert.ok(!output[0].includes(secret));
  let file;
  await writeReport(output[0], options, { mkdirImpl: async () => {}, writeFileImpl: async (...args) => { file = args; } });
  assert.match(file[0], /ads-20261104-20261203-campaign\.md$/);
  assert.equal(file[1], output[0]);
});

test("不正な入力や API・認証・保存の失敗は非ゼロで秘密を出さない", async () => {
  const errors = [];
  const errorOutput = (message) => errors.push(message);
  const failFetch = async () => ({ ok: false, status: 403, json: async () => ({ error: { message: "fake-token fake@example.invalid 1112223333" } }) });
  assert.equal(await main({ args: ["--type", "wrong"], env, now, errorOutput }), 1);
  assert.equal(await main({ args: [], env, now, tokenProvider: async () => { throw new Error("fake-token"); }, errorOutput }), 1);
  assert.equal(await main({ args: [], env: { ...env, GOOGLE_ADS_CUSTOMER_ID: "1112223333" }, now, fetchImpl: failFetch, tokenProvider: async () => "fake-token", errorOutput }), 1);
  const badStatus = async () => ({ ok: false, status: "fake-token" });
  assert.equal(await main({ args: [], env, now, fetchImpl: badStatus, tokenProvider: async () => "fake-token", errorOutput }), 1);
  assert.equal(await main({ args: [], env: { ...env, GOOGLE_ADS_CUSTOMER_ID: "1112223333" }, now, fetchImpl: badStatus, tokenProvider: async () => "fake-token", errorOutput }), 1);
  assert.equal(await main({ args: [], env: { ...env, GOOGLE_ADS_CUSTOMER_ID: "1112223333" }, now, fetchImpl: async () => good([]), tokenProvider: async () => "fake-token", save: async () => { throw new Error("fake-token"); }, errorOutput }), 1);
  assert.equal(errors.length, 6);
  for (const secret of ["fake-token", "fake@example.invalid", "1112223333"]) assert.ok(!errors.join(" ").includes(secret));
});
