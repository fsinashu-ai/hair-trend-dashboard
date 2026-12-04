import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { getAccessToken, loadConfig } from "../search-console/inspect-urls.mjs";

const scope = "https://www.googleapis.com/auth/analytics.readonly";

export function previousMonth(now) {
  const japan = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const year = japan.getUTCFullYear();
  const month = japan.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10),
    end: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  };
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseArgs(args, now = new Date()) {
  const values = {};
  const allowed = new Set(["--start", "--end", "--dimensions", "--metrics", "--limit"]);
  for (let index = 0; index < args.length; index++) {
    const name = args[index];
    if (!allowed.has(name) || Object.hasOwn(values, name) || !args[index + 1] || args[index + 1].startsWith("--")) {
      throw new Error("引数を確認してください。--start、--end、--dimensions、--metrics、--limit はそれぞれ値を指定します。");
    }
    values[name] = args[++index];
  }
  if (Boolean(values["--start"]) !== Boolean(values["--end"])) throw new Error("開始日と終了日は両方指定してください。");
  const defaults = previousMonth(now);
  const start = values["--start"] || defaults.start;
  const end = values["--end"] || defaults.end;
  if (!validDate(start) || !validDate(end) || start > end) throw new Error("開始日・終了日は YYYY-MM-DD 形式の存在する日付とし、終了日は開始日以降にしてください。");
  const dimensions = (values["--dimensions"] || "sessionDefaultChannelGroup").split(",");
  const metrics = (values["--metrics"] || "sessions,totalUsers").split(",");
  if ([...dimensions, ...metrics].some((name) => !/^[A-Za-z][A-Za-z0-9_]*(?::[A-Za-z][A-Za-z0-9_]*)?$/.test(name))) throw new Error("項目名はカンマ区切りで指定してください。");
  const limitValue = values["--limit"] || "100";
  if (!/^[1-9]\d*$/.test(limitValue) || Number(limitValue) > 250000) throw new Error("limit は 1 から 250000 の整数で指定してください。");
  return { start, end, dimensions, metrics, limit: Number(limitValue) };
}

export function buildRequest(options) {
  return {
    dateRanges: [{ startDate: options.start, endDate: options.end }],
    dimensions: options.dimensions.map((name) => ({ name })),
    metrics: options.metrics.map((name) => ({ name })),
    orderBys: [{ metric: { metricName: options.metrics[0] }, desc: true }],
    limit: String(options.limit),
  };
}

function cell(value, secrets) {
  let text = String(value ?? "");
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[非表示]");
  }
  return text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[非表示]")
    .replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

export function formatReport(options, data, now, secrets = []) {
  const names = [...options.dimensions, ...options.metrics].map((value) => cell(value, secrets));
  const date = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(now);
  const lines = ["# GA4 レポート", "", `期間: ${options.start}〜${options.end}`, `取得日時: ${date} JST`, "読み取りだけ", "", `| ${names.join(" | ")} |`, `| ${names.map(() => "---").join(" | ")} |`];
  for (const row of data.rows || []) {
    const values = [...(row.dimensionValues || []), ...(row.metricValues || [])];
    lines.push(`| ${names.map((_, index) => cell(values[index]?.value, secrets)).join(" | ")} |`);
  }
  if ((data.rowCount || 0) > (data.rows || []).length) lines.push("", "指定した上限まで表示しています。");
  return `${lines.join("\n")}\n`;
}

export async function writeReport(markdown, options, { mkdirImpl = mkdir, writeFileImpl = writeFile } = {}) {
  const directory = join(process.cwd(), "runtime-data", "ga4-report");
  const filename = `ga4-${options.start.replaceAll("-", "")}-${options.end.replaceAll("-", "")}-${options.dimensions.join("-").replaceAll(":", "_")}.md`;
  await mkdirImpl(directory, { recursive: true });
  await writeFileImpl(join(directory, filename), markdown, "utf8");
}

export async function main({ args = process.argv.slice(2), env, fetchImpl = fetch, now = new Date(), readKeyFile = readFile, getToken = getAccessToken, save = writeReport, output = console.log, errorOutput = console.error } = {}) {
  let options;
  try { options = parseArgs(args, now); } catch (error) { errorOutput(error.message); return 1; }
  if (!env) {
    try { env = { ...parseEnv(await readFile(join(process.cwd(), ".env.local"), "utf8")), ...process.env }; }
    catch (error) {
      if (error?.code !== "ENOENT") { errorOutput("環境設定を読み取れません。"); return 1; }
      env = process.env;
    }
  }
  const propertyId = (env.GA4_PROPERTY_ID || "").trim().replace(/^properties\//, "");
  if (!/^\d+$/.test(propertyId)) { errorOutput("GA4_PROPERTY_ID にプロパティの数字を設定してください。"); return 1; }
  const loaded = await loadConfig({ ...env, SEARCH_CONSOLE_SITE_URL: "sc-domain:placeholder.invalid" }, readKeyFile);
  if (loaded.error) { errorOutput(loaded.error); return 1; }
  if (loaded.config.missing.length) { errorOutput(`サービスアカウントの設定を確認してください: ${loaded.config.missing.join(", ")}`); return 1; }
  const config = loaded.config;
  let token;
  try { token = await getToken(config, fetchImpl, now, scope); }
  catch { errorOutput("Google OAuth トークンを取得できません。サービスアカウントの設定を確認してください。"); return 1; }
  const adsIds = [env.GOOGLE_ADS_CUSTOMER_ID, env.GOOGLE_ADS_LOGIN_CUSTOMER_ID].filter(Boolean);
  const secrets = [propertyId, ...adsIds, ...adsIds.map((id) => id.replaceAll("-", "")), config.clientEmail, config.privateKey, config.privateKey.replace(/\n/g, "\\n"), env.GOOGLE_SERVICE_ACCOUNT_JSON, env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY, env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE, loaded.keyFilePath, loaded.keyFileContent, token].filter(Boolean).sort((a, b) => b.length - a.length);
  if ([...options.dimensions, ...options.metrics].some((name) => secrets.some((secret) => name.includes(secret)))) { errorOutput("項目名に設定情報を指定することはできません。"); return 1; }
  let response;
  try {
    response = await fetchImpl(`https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(buildRequest(options)), signal: AbortSignal.timeout(20000),
    });
  } catch { errorOutput("GA4 Data API に接続できません。通信状態を確認してください。"); return 1; }
  if (!response.ok) { errorOutput(`GA4 Data API の取得に失敗しました（HTTP ${Number(response.status) || 0}）。項目名と権限を確認してください。`); return 1; }
  let data;
  try { data = await response.json(); } catch { errorOutput("GA4 Data API の応答を読み取れません。"); return 1; }
  const markdown = formatReport(options, data, now, secrets);
  try { await save(markdown, options); } catch { errorOutput("GA4 レポートを保存できません。"); return 1; }
  output(markdown);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }).catch(() => { console.error("GA4 レポートの取得に失敗しました。"); process.exitCode = 1; });
}
