import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { getAccessToken, loadConfig } from "./inspect-urls.mjs";

const scope = "https://www.googleapis.com/auth/webmasters.readonly";
const allowedDimensions = new Set(["query", "page", "date", "device", "country"]);
const japanOffset = 9 * 60 * 60 * 1000;

export function previousMonth(now) {
  const japan = new Date(now.getTime() + japanOffset);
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
  const allowed = new Set(["--start", "--end", "--dimensions", "--page-contains", "--query-contains", "--limit"]);
  const values = {};
  for (let index = 0; index < args.length; index++) {
    const name = args[index];
    if (!allowed.has(name) || Object.hasOwn(values, name) || !args[index + 1] || args[index + 1].startsWith("--")) {
      throw new Error("引数を確認してください。各オプションには値を指定し、同じオプションを重ねないでください。");
    }
    values[name] = args[++index];
  }
  if (Boolean(values["--start"]) !== Boolean(values["--end"])) throw new Error("開始日と終了日は両方指定してください。");
  const defaults = previousMonth(now);
  const start = values["--start"] || defaults.start;
  const end = values["--end"] || defaults.end;
  if (!validDate(start) || !validDate(end) || start > end) throw new Error("開始日・終了日は YYYY-MM-DD 形式の存在する日付とし、終了日は開始日以降にしてください。");
  const dimensions = values["--dimensions"] ? values["--dimensions"].split(",") : [];
  if (dimensions.length > 3 || dimensions.some((name) => !allowedDimensions.has(name)) || new Set(dimensions).size !== dimensions.length) {
    throw new Error("dimensions は query、page、date、device、country から重複なく1〜3個をカンマ区切りで指定してください。");
  }
  const limit = values["--limit"] || "100";
  if (!/^[1-9]\d*$/.test(limit) || Number(limit) > 1000) throw new Error("limit は 1 から 1000 の整数で指定してください。");
  return { start, end, dimensions, pageContains: values["--page-contains"], queryContains: values["--query-contains"], limit: Number(limit) };
}

export function buildRequest(options) {
  const filters = [];
  if (options.pageContains) filters.push({ dimension: "page", operator: "contains", expression: options.pageContains });
  if (options.queryContains) filters.push({ dimension: "query", operator: "contains", expression: options.queryContains });
  const request = { startDate: options.start, endDate: options.end, dimensions: options.dimensions, rowLimit: options.limit };
  if (filters.length) request.dimensionFilterGroups = [{ groupType: "and", filters }];
  return request;
}

function redact(value, secrets) {
  let text = String(value ?? "");
  for (const secret of secrets) {
    if (!secret) continue;
    text = text.split(secret).join("[非表示]");
    // デコードできない URL の中に、エンコードされた秘密があっても伏せる。
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      const pattern = encoded.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(new RegExp(pattern, "gi"), "[非表示]");
    }
  }
  return text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[非表示]");
}

function cell(value, secrets) {
  return redact(value, secrets).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ");
}

function pagePath(value) {
  let path = String(value ?? "");
  try {
    const url = new URL(path);
    path = `${url.pathname}${url.search}${url.hash}`;
  } catch {
    // URL として解釈できない値は、ドメインを除去せず表示する。
  }
  try { return decodeURIComponent(path); } catch { return path; }
}

function recentEndDate(end, now) {
  const todayJapan = new Date(now.getTime() + japanOffset).toISOString().slice(0, 10);
  const cutoff = new Date(`${todayJapan}T00:00:00Z`).getTime() - 3 * 24 * 60 * 60 * 1000;
  return end > new Date(cutoff).toISOString().slice(0, 10);
}

function number(value) {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
}

export function formatReport(options, data, now, secrets = []) {
  const date = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(now);
  const names = [...options.dimensions, "表示", "クリック", "クリック率", "平均順位"];
  const lines = ["# Search Console 検索実績", "", `期間: ${options.start}〜${options.end}`, `取得日時: ${date} JST`, "読み取りだけ", ""];
  if (recentEndDate(options.end, now)) lines.push("注意: Search Console のデータは2〜3日遅れるため、直近の数値は確定していない場合があります。", "");
  lines.push(`| ${names.join(" | ")} |`, `| ${names.map(() => "---").join(" | ")} |`);
  const rows = Array.isArray(data.rows) ? [...data.rows] : [];
  rows.sort((first, second) => number(second.clicks) - number(first.clicks) || number(second.impressions) - number(first.impressions));
  if (rows.length === 0 && options.dimensions.length === 0) {
    lines.push("| — | — | — | — |", "", "データがありません。");
  }
  for (const row of rows) {
    const values = options.dimensions.map((dimension, index) => cell(dimension === "page" ? pagePath(row.keys?.[index]) : row.keys?.[index], secrets));
    values.push(String(number(row.impressions)), String(number(row.clicks)), `${(number(row.ctr) * 100).toFixed(1)}%`, number(row.position).toFixed(1));
    lines.push(`| ${values.join(" | ")} |`);
  }
  return redact(`${lines.join("\n")}\n`, secrets);
}

export async function writeReport(markdown, options, { mkdirImpl = mkdir, writeFileImpl = writeFile } = {}) {
  const directory = join(process.cwd(), "runtime-data", "search-console");
  const dimensions = options.dimensions.length ? options.dimensions.join("-") : "total";
  const filename = `sc-${options.start.replaceAll("-", "")}-${options.end.replaceAll("-", "")}-${dimensions}.md`;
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
  const loaded = await loadConfig(env, readKeyFile);
  if (loaded.error) { errorOutput(loaded.error); return 1; }
  const config = loaded.config;
  if (config.missing.length) { errorOutput(`サービスアカウントとサイトの設定を確認してください: ${config.missing.join(", ")}`); return 1; }
  let token;
  try { token = await getToken(config, fetchImpl, now, scope); }
  catch { errorOutput("Google OAuth トークンを取得できません。サービスアカウントの設定を確認してください。"); return 1; }
  const secrets = [config.clientEmail, config.privateKey, config.privateKey.replace(/\n/g, "\\n"), env.GOOGLE_SERVICE_ACCOUNT_JSON, env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY, env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE, loaded.keyFilePath, loaded.keyFileContent, token].filter(Boolean).sort((a, b) => b.length - a.length);
  let response;
  try {
    response = await fetchImpl(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(config.siteUrl)}/searchAnalytics/query`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(buildRequest(options)), signal: AbortSignal.timeout(20000),
    });
  } catch { errorOutput("Search Console API に接続できません。通信状態を確認してください。"); return 1; }
  if (!response.ok) { errorOutput(`Search Console API の取得に失敗しました（HTTP ${Number(response.status) || 0}）。サイトの設定と権限を確認してください。`); return 1; }
  let data;
  try { data = await response.json(); } catch { errorOutput("Search Console API の応答を読み取れません。"); return 1; }
  if (!data || typeof data !== "object" || Array.isArray(data) || (data.rows !== undefined && !Array.isArray(data.rows))) {
    errorOutput("Search Console API の応答を読み取れません。"); return 1;
  }
  const markdown = formatReport(options, data, now, secrets);
  try { await save(markdown, options); } catch { errorOutput("検索実績レポートを保存できません。"); return 1; }
  output(markdown);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => { process.exitCode = code; }).catch(() => { console.error("検索実績レポートの取得に失敗しました。"); process.exitCode = 1; });
}
