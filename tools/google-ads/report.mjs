import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { getAccessToken, loadConfig } from "../search-console/inspect-urls.mjs";

const scope = "https://www.googleapis.com/auth/adwords";
const reportTypes = ["campaign", "ad_group", "keyword", "search_term", "conversion_action", "daily"];
const day = 24 * 60 * 60 * 1000;

function japanDate(now) {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseArguments(args, now = new Date()) {
  const values = {};
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (!["--start", "--end", "--type", "--with-cost"].includes(option) || option in values) {
      throw new Error("引数が正しくありません。--start、--end、--type、--with-cost を確認してください。");
    }
    if (option === "--with-cost") {
      values[option] = true;
    } else {
      if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`${option} の値を指定してください。`);
      values[option] = args[++i];
    }
  }
  if (Boolean(values["--start"]) !== Boolean(values["--end"])) throw new Error("開始日と終了日は両方指定してください。");
  const yesterday = new Date(`${japanDate(now)}T00:00:00Z`).getTime() - day;
  const end = values["--end"] || new Date(yesterday).toISOString().slice(0, 10);
  const start = values["--start"] || new Date(yesterday - 29 * day).toISOString().slice(0, 10);
  if (!validDate(start) || !validDate(end) || start > end) throw new Error("期間は正しい日付を YYYY-MM-DD 形式で指定し、開始日を終了日以前にしてください。");
  const type = values["--type"] || "campaign";
  if (!reportTypes.includes(type)) throw new Error("--type は campaign、ad_group、keyword、search_term、conversion_action、daily のいずれかを指定してください。");
  if (type === "conversion_action" && values["--with-cost"]) throw new Error("conversion_action では費用を区分別に取得できないため、--with-cost を外してください。");
  return { start, end, type, withCost: Boolean(values["--with-cost"]) };
}

const layouts = {
  campaign: { fields: ["campaign.name"], from: "campaign", columns: ["キャンペーン"] },
  ad_group: { fields: ["campaign.name", "ad_group.name"], from: "ad_group", columns: ["キャンペーン", "広告グループ"] },
  keyword: { fields: ["campaign.name", "ad_group.name", "ad_group_criterion.keyword.text"], from: "keyword_view", columns: ["キャンペーン", "広告グループ", "キーワード"] },
  search_term: { fields: ["campaign.name", "ad_group.name", "search_term_view.search_term"], from: "search_term_view", columns: ["キャンペーン", "広告グループ", "検索語句"] },
  conversion_action: { fields: ["segments.conversion_action_name"], from: "customer", columns: ["コンバージョン アクション"] },
  daily: { fields: ["segments.date"], from: "customer", columns: ["日付"] },
};

export function buildQuery(options) {
  const layout = layouts[options.type];
  if (!layout || !validDate(options.start) || !validDate(options.end) || options.start > options.end) throw new Error("レポートの種別または期間が正しくありません。");
  const metrics = options.type === "conversion_action" ? ["metrics.conversions"] : ["metrics.impressions", "metrics.clicks", "metrics.conversions"];
  if (options.withCost && options.type !== "conversion_action") metrics.push("metrics.cost_micros");
  return `SELECT ${[...layout.fields, ...metrics].join(", ")} FROM ${layout.from} WHERE segments.date BETWEEN '${options.start}' AND '${options.end}'`;
}

function normalizeId(value, name) {
  const text = (value || "").trim();
  if (!text) return "";
  if (!/^\d{10}$/.test(text) && !/^\d{3}-\d{3}-\d{4}$/.test(text)) throw new Error(`${name} の形式を確認してください。`);
  return text.replaceAll("-", "");
}

function httpStatus(response) {
  return Number.isInteger(response.status) && response.status >= 100 && response.status <= 599 ? `（HTTP ${response.status}）` : "";
}

export async function getRows(options, config, accessToken, fetchImpl = fetch) {
  const api = `https://googleads.googleapis.com/${config.apiVersion}`;
  const headers = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };
  if (config.loginCustomerId) headers["login-customer-id"] = config.loginCustomerId;
  let customerId = config.customerId;
  if (!customerId) {
    let response;
    try { response = await fetchImpl(`${api}/customers:listAccessibleCustomers`, { headers, signal: AbortSignal.timeout(25_000) }); }
    catch { throw new Error("Google 広告のアカウント一覧に接続できませんでした。"); }
    if (!response.ok) throw new Error(`Google 広告のアカウント一覧を取得できませんでした${httpStatus(response)}。権限と API の設定を確認してください。`);
    let json;
    try { json = await response.json(); } catch { throw new Error("Google 広告のアカウント一覧を読み取れませんでした。"); }
    const resources = json?.resourceNames ?? [];
    if (!Array.isArray(resources)) throw new Error("Google 広告のアカウント一覧の形式が正しくありません。");
    if (resources.length === 0) throw new Error("利用できる Google 広告アカウントがありません。権限を確認するか GOOGLE_ADS_CUSTOMER_ID を設定してください。");
    if (resources.length > 1) throw new Error("利用できる Google 広告アカウントが複数あります。GOOGLE_ADS_CUSTOMER_ID を設定してください。");
    if (typeof resources[0] !== "string" || !/^customers\/\d{10}$/.test(resources[0])) throw new Error("Google 広告のアカウント一覧の形式が正しくありません。");
    customerId = resources[0].slice("customers/".length);
  }
  let response;
  try {
    response = await fetchImpl(`${api}/customers/${customerId}/googleAds:searchStream`, {
      method: "POST", headers, body: JSON.stringify({ query: buildQuery(options) }), signal: AbortSignal.timeout(25_000),
    });
  } catch { throw new Error("Google 広告のレポートに接続できませんでした。"); }
  if (!response.ok) throw new Error(`Google 広告のレポートを取得できませんでした${httpStatus(response)}。権限、期間、API の設定を確認してください。`);
  let chunks;
  try { chunks = await response.json(); } catch { throw new Error("Google 広告のレポートを読み取れませんでした。"); }
  if (!Array.isArray(chunks)) throw new Error("Google 広告のレポートの形式が正しくありません。");
  return { rows: chunks.flatMap((chunk) => Array.isArray(chunk?.results) ? chunk.results.filter((row) => row && typeof row === "object") : []), customerId };
}

function safeCell(value, secrets) {
  let result = String(value ?? "");
  for (const secret of [...secrets].filter(Boolean).sort((a, b) => b.length - a.length)) result = result.split(secret).join("[非表示]");
  return result.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[非表示]").replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ") || "—";
}

function timestamp(now) {
  return `${new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(now)} JST`;
}

export function formatReport(options, rows, now, secrets = []) {
  const layout = layouts[options.type];
  const columns = [...layout.columns, ...(options.type === "conversion_action" ? ["コンバージョン"] : ["表示", "クリック", "コンバージョン"]), ...(options.withCost ? ["費用"] : [])];
  const lines = ["# Google 広告レポート", "", `期間: ${options.start} 〜 ${options.end}`, `取得日時: ${timestamp(now)}`, "読み取りだけ", `種類: ${options.type}`, "", `| ${columns.join(" | ")} |`, `| ${columns.map(() => "---").join(" | ")} |`];
  for (const row of rows) {
    const dimensionValues = {
      campaign: [row.campaign?.name],
      ad_group: [row.campaign?.name, row.adGroup?.name],
      keyword: [row.campaign?.name, row.adGroup?.name, row.adGroupCriterion?.keyword?.text],
      search_term: [row.campaign?.name, row.adGroup?.name, row.searchTermView?.searchTerm],
      conversion_action: [row.segments?.conversionActionName],
      daily: [row.segments?.date],
    }[options.type];
    const metrics = row.metrics || {};
    const values = [...dimensionValues, ...(options.type === "conversion_action" ? [metrics.conversions ?? 0] : [metrics.impressions ?? 0, metrics.clicks ?? 0, metrics.conversions ?? 0])];
    if (options.withCost) values.push(Number(metrics.costMicros || 0) / 1_000_000);
    lines.push(`| ${values.map((value) => safeCell(value, secrets)).join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

export async function writeReport(markdown, options, { mkdirImpl = mkdir, writeFileImpl = writeFile } = {}) {
  const directory = join(process.cwd(), "runtime-data", "ads-report");
  await mkdirImpl(directory, { recursive: true });
  const name = `ads-${options.start.replaceAll("-", "")}-${options.end.replaceAll("-", "")}-${options.type}.md`;
  await writeFileImpl(join(directory, name), markdown, "utf8");
}

export async function main({ args = process.argv.slice(2), env, now = new Date(), fetchImpl = fetch, readKeyFile = readFile, save = writeReport, output = console.log, errorOutput = console.error, tokenProvider = getAccessToken } = {}) {
  let options;
  try { options = parseArguments(args, now); } catch (error) { errorOutput(error.message); return 1; }
  if (!env) {
    try { env = { ...parseEnv(await readFile(join(process.cwd(), ".env.local"), "utf8")), ...process.env }; }
    catch (error) {
      if (error?.code !== "ENOENT") { errorOutput("環境変数ファイルを読み取れません。"); return 1; }
      env = process.env;
    }
  }
  let config;
  try {
    config = {
      customerId: normalizeId(env.GOOGLE_ADS_CUSTOMER_ID, "GOOGLE_ADS_CUSTOMER_ID"),
      loginCustomerId: normalizeId(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID, "GOOGLE_ADS_LOGIN_CUSTOMER_ID"),
      apiVersion: env.GOOGLE_ADS_API_VERSION?.trim() || "v24",
    };
    if (!/^v\d+$/.test(config.apiVersion)) throw new Error("GOOGLE_ADS_API_VERSION の形式を確認してください。");
  } catch (error) { errorOutput(error.message); return 1; }
  const loaded = await loadConfig({ ...env, SEARCH_CONSOLE_SITE_URL: "sc-domain:placeholder.invalid" }, readKeyFile);
  if (loaded.error) { errorOutput(loaded.error); return 1; }
  if (loaded.config.missing.length) { errorOutput(`認証情報が不足しています: ${loaded.config.missing.join("、")}`); return 1; }
  let token;
  try { token = await tokenProvider(loaded.config, fetchImpl, now, scope); }
  catch { errorOutput("Google の認証に失敗しました。サービスアカウントの設定を確認してください。"); return 1; }
  let result;
  try { result = await getRows(options, config, token, fetchImpl); }
  catch (error) { errorOutput(error.message); return 1; }
  const formatCustomerId = (id) => id ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : "";
  const secrets = [config.customerId, config.loginCustomerId, env.GOOGLE_ADS_CUSTOMER_ID, env.GOOGLE_ADS_LOGIN_CUSTOMER_ID, env.GA4_PROPERTY_ID, env.GA4_PROPERTY_ID?.replace(/^properties\//, ""), result.customerId, formatCustomerId(result.customerId), formatCustomerId(config.loginCustomerId), token, loaded.config.clientEmail, loaded.config.privateKey, loaded.config.privateKey.replace(/\n/g, "\\n"), loaded.keyFilePath, loaded.keyFileContent, env.GOOGLE_SERVICE_ACCOUNT_JSON, env.GOOGLE_SERVICE_ACCOUNT_EMAIL, env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY, env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE];
  const markdown = formatReport(options, result.rows, now, secrets);
  try { await save(markdown, options); } catch { errorOutput("レポートの保存に失敗しました。"); return 1; }
  output(markdown);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }).catch(() => { console.error("Google 広告のレポート作成に失敗しました。"); process.exitCode = 1; });
}
