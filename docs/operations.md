# ヘアトレンドダッシュボードの運用

ダッシュボード全体を、いつ・何が・誰によって動いているかでまとめます。ブログ作成は [blog-workflow.md](blog-workflow.md)、細かい設定や手順は README と各 docs を参照してください。

最終更新: 2026-12-09（予定タスクを報告だけに戻した。読み取りコマンドを追記）

## 1. 自動で動いているもの

| いつ | 何をする | 実行元 | 2026-11-06 の確認 |
| --- | --- | --- | --- |
| 毎朝7時 | トレンド候補の自動生成（RSS・取得元 → Gemini で分類 → `trend_links`） | Vercel Cron `/api/trends/auto-generate` | 直近14日で14件追加、最新 11/6 朝 |
| 毎週火曜 9時台 | YouTube 周回（過去7日間の動画を検索し `trend_links` に保存） | Vercel Cron `/api/youtube/auto-generate`（UTC `0 0 * * 2`） | 実装を追加。本番への反映と初回実行は未確認 |
| 毎週火曜 9:45 | Instagram・TikTok の公開投稿の取り込み（Apify → n8n → `/api/automation/import-social`、AI分類は1回10件まで） | Windows タスク `HairTrendDashboard-ApifyWeeklyCatchup`（Docker を起動して終わったら停止） | 11/3 成功（受信26・保存21・AI分類10、受信14・保存9・AI分類9） |
| 毎月5日 9時ごろ | 前月の Search Console・GA4 を取得 | Vercel Cron `/api/seo/monthly-fetch` | 11/5 に10月分を取得 |
| 毎月5日 10時台 | 前月の Google 広告キャンペーン実績を取得 | Vercel Cron `/api/ads/google/monthly-fetch` | 11/7 に手動取得で本番接続を確認（10月分31行を保存）。Cron の初回は 12/5 |
| 毎週火曜 11時ごろ | 取り込みの成否確認と、その週のブログのテーマ候補3つを報告（読み取りと報告だけ） | Claude Code の予定タスク `hair-trend-weekly-check`（Claude アプリが開いているとき） | 2026-11-06 設定、初回 11/10 |
| 毎月7日 10時 | 前月の Search Console・GA4 から記事ごとの効果・書き直し候補・無料枠の状況を報告（読み取りと報告だけ） | Claude Code の予定タスク `hair-trend-monthly-report` | 2026-11-06 設定、初回 11/7 |

- データを取り込む定期処理の実行元は Vercel Cron と Windows タスクだけにする。同じ処理を別の場所で動かさない。Claude Code の予定タスクは確認と報告だけで、データは書き込まない。
- 週次タスクの記録: `C:\n8n\logs\apify-weekly-catchup.log`。取り込み結果は Supabase の `social_import_runs`。
- 火曜 9:45 にパソコンが止まっていた場合は、次に起動したときに取り込みが動く（タスクの「開始時刻を過ぎたらすぐ実行」を 2026-11-06 にユーザー承認でオン。戻すときは同じ設定をオフにする）。同じ週に2回は取り込まない（スクリプトが今週の記録を確認する）。
- Claude Code の予定タスクは、Claude アプリを閉じていると、次に開いたときに動く。保存は Auto モード（アプリのタスク編集で変えられる）。
- 予定タスクは動くたびに新しいチャットを作る。そのチャットは**確認して報告するだけ**にし、テーマの選択・ブログ作成・記録・コミットなどの作業は、トレンド・SEO の部署チャットで続ける（2026-12-09 ユーザー決定「ここにまとめる」。12/8 に予定タスクのチャットでブログ7・8本目が進み、部署チャットと作業記録が分かれたため。両タスクの指示文にも同じことを書いた）。報告の要点は、予定タスクのチャットからトレンド・SEO の部署チャットへ1通だけ送られる（2026-12-09 ユーザー決定「そうして」。送り先は、作業フォルダが hair-trend-dashboard で全体管理が始めたセッション。見つからないときは送らない）。
- GA4・Google 広告・Search Console の数は、必要なときに `npm.cmd run ga4:report`・`ads:report`・`sc:report` で読める（読み取りだけ。使い方は [analytics-read.md](analytics-read.md)）。ほかの部署から頼まれたときも、トレンド・SEO がこのコマンドで結果ファイルを作って渡す。

### まだ手動のデータ取得（2026-11-06 Codex 調査）

- YouTube 周回: 画面のボタンだけ。週1回の Vercel Cron にする案がおすすめ（Hobby でも Cron は100件・1日1回まで可。専用の入口と CRON_SECRET の確認、失敗の検知が必要）。実装はユーザー判断待ち。
  - 追記（2026-11-06）: ユーザー承認により週次 Cron を実装。本番反映・実行確認までは従来どおり手動で実行する。
- Google 広告 API: 2026-11-07 にサービスアカウント方式へ改修し、毎月5日の自動取得に移行（上の表）。広告 CSV の手動取り込みは予備。
- X 公式 API: AGENTS.md の方針で自動取得しない（本文を保存する経路もある）。
- Search Console・GA4 の CSV 取り込みは予備。通常は毎月5日の API 取得で足りる。

## 2. 人が行うこと

| 頻度 | 誰が | 何をする |
| --- | --- | --- |
| 毎日（任意） | ユーザー | ホームで今日のトレンドを見る。気になる URL やメモを登録する。投稿ネタ・接客の説明を作る |
| 毎週 | ユーザー＋トレンド・SEO | ブログ1本（流れは [blog-workflow.md](blog-workflow.md)）。火曜の取り込みが終わったあとにネタ帳を書き出すと新しいデータが入る |
| 毎週（火曜の後） | トレンド・SEO | 取り込みが成功したか（`social_import_runs` の件数）を確認し、失敗していれば報告する |
| 毎月（5日以降） | トレンド・SEO | 前月の Search Console・GA4 を見て、記事ごとの表示・クリック・LINE クリック、書き直す記事、次のテーマをまとめて報告する |
| 毎月 | トレンド・SEO | Apify の使用額（Free plan、月 $5 まで）と Gemini の無料枠に収まっているかを確認する |
| 必要なとき | ユーザー | 広告 CSV の取り込み、取得元（RSS など）の追加・停止 |

## 3. 費用

- Gemini・Apify は無料枠だけで使う（支払い設定なし）。上限を超えた分は、仮の分類になるか取り込まれないだけで、請求はされない。
- Apify は 10月の時点で1か月 約 $0.55（上限 $5.00）。
- ブログの執筆と画像は Codex（ChatGPT の契約内）と Claude で行う。

## 4. 担当

| 担当 | 役割 |
| --- | --- |
| ユーザー | 判断と承認（テーマ、公開、本番・外部に影響する変更）、日々の閲覧と登録 |
| トレンド・SEO（Claude Code） | 確認・集計・報告、Codex への指示、変更の確認とテスト |
| Codex | コードの実装・修正、ブログ本文と画像の作成 |
| ホームページ部署 | WordPress の下書き登録・公開・修正（分担の詳細は [role-split-homepage.md](role-split-homepage.md)） |

本番・外部に影響する作業（デプロイ、DB の変更、n8n・Vercel・Windows タスクの設定変更、データの削除）は、ユーザーの承認・元に戻す方法・実施後の確認項目の3つがそろってから行う。push もユーザーの指示があるときだけ。

## 5. 困ったとき

| 症状 | まず見るところ |
| --- | --- |
| トレンドが増えない | Vercel の Cron のログ、取得元管理で無効になっている取得元 |
| SNS の新しい投稿が入らない | `C:\n8n\logs\apify-weekly-catchup.log`、`social_import_runs`、[apify-n8n-runbook.md](apify-n8n-runbook.md) |
| SEO の数字が古い | `seo_search_console_imports`・`seo_ga4_imports` の最新日、[search-console-api-integration-runbook.md](search-console-api-integration-runbook.md) |
| ログインできない | Vercel の環境変数 APP_USER・APP_PASSWORD（値はチャットや文書に書かない） |

## 6. 使っていない機能・保留中のこと（2026-11-06）

- 使われていない: キーワード管理（0件）、投稿ネタの保存（`sns_posts` 0件）、AI 出力の保存（`ai_outputs` 0件）。ダッシュボードのブログ下書き（`blog_posts`）は 8月以降使っていない（記事は WordPress に直接下書きする運用に変更）。使い続けるか、画面から外すかはユーザー判断。
- 2026-11-06 ユーザー判断で、使っていない10画面をメニューと画面内のリンクから隠した（ページ・API・データは残し、URL を直接入力すれば開ける）: /keywords、/post-generator、/image-analysis、/quality-check、/seo/keywords・/seo/pages・/seo/reports（中身はダミー）、/seo/tasks、/ads/creatives、/ads/reports。戻すときは `src/data/navigation.ts` と `src/components/marketing/MarketingSectionNav.tsx` などのリンクを元に戻し、`tests/navigation-hidden.test.mjs` を直す。 2026-11-06 に push（469f389）し、Vercel のデプロイ成功と、未ログインでは 401 になることを確認。ログイン後の本番画面で10画面が消えていることをユーザーが確認。
- ユーザー判断待ち（[tasks/CURRENT.md](../tasks/CURRENT.md) の「保留」）: 残りの npm 脆弱性の修正、Supabase に残っている投稿本文・rawPayload の消去、OPENAI_API_KEY の無効化（ユーザー作業）。
