# GA4・Google 広告・Search Console の数を読む

このコマンドは、GA4・Google 広告・Search Console の公式 API からデータを読み取り、表にまとめます。設定の変更や広告の出稿・停止は行いません。ほかの部署は、必要な期間と項目をトレンド・SEO 部署に伝えて、結果の作成を依頼してください。

## GA4

プロジェクトのフォルダで、次を実行します。

```powershell
npm.cmd run ga4:report
```

指定がなければ、日本時間の前月を対象に、流入チャネル別のセッション数・ユーザー数を取得します。最初の指標が多い順で、最大100行です。

期間や項目を指定する例です。日付は `年-月-日`、項目はカンマ区切りで指定します。

```powershell
npm.cmd run ga4:report -- --start 2026-11-01 --end 2026-11-30 --dimensions sessionDefaultChannelGroup --metrics sessions,totalUsers --limit 100
```

`--dimensions` は分類に使う項目、`--metrics` は数える指標、`--limit` は最大行数です。項目名には GA4 Data API の名前を使います。期間を指定するときは開始日と終了日の両方を指定してください。項目の組み合わせによっては API が受け付けない場合があります。

## Google 広告

```powershell
npm.cmd run ads:report
```

指定がなければ、日本時間の昨日までの30日間を対象に、キャンペーン別の表示・クリック・コンバージョンを取得します。費用は表示しません。

期間と集計の種類を指定する例です。費用も必要な場合だけ `--with-cost` を付けます。

```powershell
npm.cmd run ads:report -- --start 2026-11-01 --end 2026-11-30 --type campaign --with-cost
```

`--type` には `campaign`（キャンペーン）、`ad_group`（広告グループ）、`keyword`（キーワード）、`search_term`（検索語句）、`conversion_action`（コンバージョンアクション名別）、`daily`（日別）を指定できます。`conversion_action` はコンバージョン数を表示します。期間を指定するときは開始日と終了日の両方を指定してください。

`conversion_action` では費用をアクション別に割り当てられないため、`--with-cost` と併用できません。費用を見る場合は別の種類を選んでください。

## Search Console の検索実績

Google 検索での表示回数、クリック数、クリック率、平均順位を確認できます。プロジェクトのフォルダで次を実行すると、日本時間の前月の全体を1行で表示します。

```powershell
npm.cmd run sc:report
```

検索語句の上位、ページ別、特定のページに流入した検索語句を見る例です。期間を指定するときは開始日と終了日の両方を指定します。

```powershell
npm.cmd run sc:report -- --start 2026-11-01 --end 2026-11-30 --dimensions query --limit 20
npm.cmd run sc:report -- --start 2026-11-01 --end 2026-11-30 --dimensions page
npm.cmd run sc:report -- --start 2026-11-01 --end 2026-11-30 --dimensions query --page-contains "/single-post/example/"
```

`--dimensions` には `query`（検索語句）、`page`（ページ）、`date`（日付）、`device`（端末）、`country`（国）から1〜3項目をカンマ区切りで指定できます。省略すると全体を表示します。`--page-contains` はページの URL に含まれる文字列、`--query-contains` は検索語句に含まれる文字列で絞ります。空白を含む文字列は引用符で囲んでください。

結果はクリックが多い順、同じ場合は表示が多い順です。`--limit` を省略すると最大100行で、最大1000行まで指定できます。ページはドメインを除いたパスで表示します。Search Console の数は2〜3日遅れるため、終了日が直近の場合は表の前に注意が表示されます。

## 結果と注意点

- 結果は画面に Markdown の表で表示し、同じ内容を GA4 は `runtime-data/ga4-report/`、Google 広告は `runtime-data/ads-report/`、Search Console は `runtime-data/search-console/` に保存します。これらは Git の管理対象外です。Search Console の検索実績は `sc-` で始まるファイル名で、URL 検査の結果とは別に保存します。
- ファイル名から期間と集計の種類が分かります。同じ名前のファイルがある場合は上書きします。表の先頭には期間、取得日時（日本時間）、読み取りだけであることを記載します。
- プロパティや広告アカウントの ID、サービスアカウントのメール、鍵、トークン、鍵ファイルの場所は画面や結果ファイルに出しません。エラーに含まれる場合も伏せます。
- 引数の誤りや API エラーの場合は、日本語のエラーを確認して、指定内容や利用権限を見直してください。広告アカウントを自動で選ぶ場合、アクセスできるアカウントがちょうど1つでないと処理は止まります。解決できない場合は、秘密情報を共有せずトレンド・SEO 部署に相談してください。
