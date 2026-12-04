import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { buildRequest, formatReport, main, parseArgs, previousMonth, writeReport } from "../tools/search-console/performance-report.mjs";

const now = new Date("2026-12-01T00:30:00Z");
const env = {
  SEARCH_CONSOLE_SITE_URL: "https://example.invalid/",
  GOOGLE_SERVICE_ACCOUNT_EMAIL: "fake-service@example.invalid",
  GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: "fake-private-key",
};

test("日本時間の前月を、月と年の境目やうるう年でも計算する", () => {
  assert.deepEqual(previousMonth(new Date("2026-12-31T14:59:00Z")), { start: "2026-11-01", end: "2026-11-30" });
  assert.deepEqual(previousMonth(new Date("2026-12-31T15:01:00Z")), { start: "2026-12-01", end: "2026-12-31" });
  assert.deepEqual(previousMonth(new Date("2024-03-01T00:00:00Z")), { start: "2024-02-01", end: "2024-02-29" });
});

test("既定と指定した引数を読み、不正な値を拒否する", () => {
  const defaults = parseArgs([], now);
  assert.equal(defaults.start, "2026-11-01");
  assert.equal(defaults.end, "2026-11-30");
  assert.deepEqual(defaults.dimensions, []);
  assert.equal(defaults.limit, 100);
  const options = parseArgs(["--start", "2026-10-01", "--end", "2026-10-31", "--dimensions", "query,page,device", "--page-contains", "/記事/", "--query-contains", "髪", "--limit", "1000"], now);
  assert.equal(options.start, "2026-10-01");
  assert.equal(options.end, "2026-10-31");
  assert.deepEqual(options.dimensions, ["query", "page", "device"]);
  assert.equal(options.limit, 1000);
  for (const args of [
    ["--start", "2026-01-01"], ["--end", "2026-01-01"],
    ["--start", "2026-02-30", "--end", "2026-03-01"], ["--start", "2026-02-02", "--end", "2026-02-01"],
    ["--dimensions", "query,,page"], ["--dimensions", "unknown"], ["--dimensions", "query,page,date,device"],
    ["--dimensions", "query,query"], ["--limit", "0"], ["--limit", "1001"], ["--limit", "1.5"],
    ["--page-contains"], ["--query-contains", ""], ["--bad", "x"], ["--limit", "1", "--limit", "2"],
  ]) assert.throws(() => parseArgs(args, now), undefined, args.join(" "));
});

test("検索実績のリクエストに項目、絞り込み、上限を指定する", () => {
  const options = parseArgs(["--dimensions", "query,page", "--page-contains", "/記事/", "--query-contains", "髪", "--limit", "42"], now);
  const request = buildRequest(options);
  assert.equal(request.startDate, "2026-11-01");
  assert.equal(request.endDate, "2026-11-30");
  assert.deepEqual(request.dimensions, ["query", "page"]);
  assert.equal(request.rowLimit, 42);
  const filters = request.dimensionFilterGroups.flatMap((group) => group.filters);
  assert.deepEqual(filters.find((filter) => filter.dimension === "page"), { dimension: "page", operator: "contains", expression: "/記事/" });
  assert.deepEqual(filters.find((filter) => filter.dimension === "query"), { dimension: "query", operator: "contains", expression: "髪" });
  const totalRequest = buildRequest(parseArgs([], now));
  assert.deepEqual(totalRequest.dimensions || [], []);
  assert.equal(totalRequest.rowLimit, 100);
  assert.ok(!totalRequest.dimensionFilterGroups || totalRequest.dimensionFilterGroups.length === 0);
});

test("表はクリック順、同数なら表示順、パスと日本語、率と順位を表示する", () => {
  const options = parseArgs(["--dimensions", "query,page"], now);
  const data = { rows: [
    { keys: ["低い", "https://example.invalid/%E9%AB%AA/"], impressions: 4, clicks: 1, ctr: 0.25, position: 5.26 },
    { keys: ["同数少", "https://example.invalid/%ZZ/"], impressions: 9, clicks: 2, ctr: 2 / 9, position: 4.22 },
    { keys: ["同数多", "https://example.invalid/%E9%AB%AA/?a=1"], impressions: 20, clicks: 2, ctr: 0.1, position: 1.25 },
  ] };
  const report = formatReport(options, data, now);
  assert.match(report, /期間: 2026-11-01〜2026-11-30/);
  assert.match(report, /2026\/12\/01 09:30:00 JST/);
  assert.match(report, /読み取りだけ/);
  assert.match(report, /同数多.*\/髪\/\?a=1.*20.*2.*10\.0%.*1\.3/);
  assert.match(report, /同数少.*\/%ZZ\/.*9.*2.*22\.2%.*4\.2/);
  assert.match(report, /低い.*\/髪\/.*4.*1.*25\.0%.*5\.3/);
  assert.ok(report.indexOf("同数多") < report.indexOf("同数少"));
  assert.ok(report.indexOf("同数少") < report.indexOf("低い"));
  assert.doesNotMatch(report, /example\.invalid/);
});

test("全体の合計とデータの遅れの注意を日本時間の日付で表示する", () => {
  const older = parseArgs(["--start", "2026-11-01", "--end", "2026-11-28"], now);
  const newer = parseArgs(["--start", "2026-11-01", "--end", "2026-11-29"], now);
  const data = { rows: [{ clicks: 3, impressions: 10, ctr: 0.3, position: 8.96 }] };
  const normal = formatReport(older, data, now);
  const delayed = formatReport(newer, data, now);
  assert.match(normal, /10.*3.*30\.0%.*9\.0/);
  const empty = formatReport(older, { rows: [] }, now);
  assert.match(empty, /\| — \| — \| — \| — \|/);
  assert.match(empty, /データがありません/);
  assert.doesNotMatch(normal, /遅れ/);
  assert.match(delayed, /遅れ/);
  assert.ok(delayed.indexOf("遅れ") < delayed.indexOf("|"));
  const boundary = new Date("2026-12-01T15:00:00Z");
  assert.doesNotMatch(formatReport(newer, data, boundary), /遅れ/);
});

test("保存先と保存内容を偽の書き込みで確認する", async () => {
  const writes = [];
  const io = { mkdirImpl: async (...args) => writes.push(["mkdir", ...args]), writeFileImpl: async (...args) => writes.push(["file", ...args]) };
  await writeReport("表", parseArgs([], now), io);
  assert.match(writes[1][1], /search-console[\\/]sc-20261101-20261130-total\.md$/);
  assert.equal(writes[1][2], "表");
  await writeReport("表2", parseArgs(["--dimensions", "query,page"], now), io);
  assert.match(writes[3][1], /sc-20261101-20261130-query-page\.md$/);
  assert.equal(writes[3][2], "表2");
});

test("偽の通信でスコープ、URL、リクエスト、保存と画面表示を確認する", async () => {
  let request;
  let saved;
  const printed = [];
  const args = ["--dimensions", "query,page", "--page-contains", "/blog/", "--query-contains", "髪", "--limit", "12"];
  const code = await main({ args, now, env, getToken: async (_config, _fetch, _now, scope) => { assert.equal(scope, "https://www.googleapis.com/auth/webmasters.readonly"); return "fake-token"; }, fetchImpl: async (url, init) => { request = { url, init }; return { ok: true, json: async () => ({ rows: [{ keys: ["fake-token fake-service@example.invalid fake-private-key", "https://example.invalid/blog/"], clicks: 1, impressions: 10, ctr: 0.1, position: 3.2 }] }) }; }, save: async (text) => { saved = text; }, output: (text) => printed.push(text), errorOutput: () => assert.fail("エラーは想定外です") });
  assert.equal(code, 0);
  assert.equal(request.url, `https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(env.SEARCH_CONSOLE_SITE_URL)}/searchAnalytics/query`);
  assert.equal(request.init.method, "POST");
  assert.deepEqual(JSON.parse(request.init.body), buildRequest(parseArgs(args, now)));
  assert.equal(saved, printed[0]);
  for (const secret of ["fake-token", "fake-service@example.invalid", "fake-private-key"]) assert.ok(!saved.includes(secret));
});

test("鍵ファイルも差し替え、パスと内容を含む応答を保存前に伏せる", async () => {
  const fakePath = "fake-folder/fake-key.json";
  const fakeContent = JSON.stringify({ client_email: "fake-service@example.invalid", private_key: "fake-private-key" });
  const fakeEnv = { SEARCH_CONSOLE_SITE_URL: "https://example.invalid/", GOOGLE_SERVICE_ACCOUNT_KEY_FILE: fakePath };
  let saved;
  let printed;
  const code = await main({
    args: ["--dimensions", "page,query"], env: fakeEnv, now,
    readKeyFile: async (path) => { assert.equal(path, fakePath); return fakeContent; },
    getToken: async () => "fake-token",
    fetchImpl: async () => ({ ok: true, json: async () => ({ rows: [
      { keys: [`https://example.invalid/%ZZ/${encodeURIComponent(fakePath)}`, `fake-token ${fakeContent}`], clicks: 1, impressions: 1, ctr: 1, position: 1 },
    ] }) }),
    save: async (markdown) => { saved = markdown; }, output: (markdown) => { printed = markdown; }, errorOutput: () => assert.fail("エラーは想定外です"),
  });
  assert.equal(code, 0);
  assert.equal(printed, saved);
  assert.match(saved, /非表示/);
  for (const secret of [fakePath, encodeURIComponent(fakePath), fakeContent, "fake-private-key", "fake-service@example.invalid", "fake-token"]) assert.ok(!saved.includes(secret));
});

test("実際のトークン生成でも読み取りスコープを使う（通信と鍵は偽物）", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
  let calls = 0;
  const code = await main({ env: { ...env, GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey }, now, args: [], output: () => {}, errorOutput: () => assert.fail("エラーは想定外です"), save: async () => {}, fetchImpl: async (url, init) => {
    calls++;
    if (String(url).includes("oauth2.googleapis.com")) {
      const claims = JSON.parse(Buffer.from(init.body.get("assertion").split(".")[1], "base64url").toString("utf8"));
      assert.equal(claims.scope, "https://www.googleapis.com/auth/webmasters.readonly");
      return { ok: true, json: async () => ({ access_token: "fake-token" }) };
    }
    return { ok: true, json: async () => ({ rows: [] }) };
  } });
  assert.equal(code, 0);
  assert.equal(calls, 2);
});

test("引数・認証・API・保存の失敗は非ゼロで終わり秘密を表示しない", async () => {
  const errors = [];
  const common = { env, now, output: () => assert.fail("出力は想定外です"), errorOutput: (text) => errors.push(text), save: async () => assert.fail("保存は想定外です") };
  assert.equal(await main({ ...common, args: ["--limit", "1001"], fetchImpl: async () => assert.fail("通信は想定外です") }), 1);
  assert.equal(await main({ ...common, args: [], getToken: async () => { throw new Error("fake-private-key"); } }), 1);
  assert.equal(await main({ ...common, args: [], getToken: async () => "fake-token", fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: { message: "fake-token fake-service@example.invalid fake-private-key" } }) }) }), 1);
  assert.match(errors[2], /403/);
  assert.doesNotMatch(errors.join(" "), /fake-token|fake-private-key|fake-service@example\.invalid/);
  const saveError = [];
  assert.equal(await main({ ...common, args: [], getToken: async () => "fake-token", fetchImpl: async () => ({ ok: true, json: async () => ({ rows: [] }) }), save: async () => { throw new Error("fake-token"); }, errorOutput: (text) => saveError.push(text) }), 1);
  assert.doesNotMatch(saveError.join(" "), /fake-token/);
});
