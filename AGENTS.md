# たび

グループ旅行のルームを作り、集めた情報をもとに AI が旅程作りと質問への回答を手伝う Web アプリである。

## 動かし方

```bash
npm ci
cp .env.example .env
npm run build   # 画面を dist/ に作る。画面を直すたびに要る
npm start
npm run typecheck && npm test
```

## 画面と入口

| 画面 | URL | 届く範囲 |
|---|---|---|
| 一般（ルーム） | `https://dev-portal.wpcapp.net/tabi` | インターネット。nuage-honeytrap の Cloudflare Tunnel に相乗りし、`/tabi` だけがこのアプリに来る |
| admin（ルーム作成・QR 発行） | `https://tabi-admin.wpcapp.net` | LAN と Tailscale だけ |

- 2 つの画面はポートもアプリも分ける（`src/public-app.ts`・`src/admin-app.ts`）。ルームを作る操作を一般側に置かない。
- 画面は React と `@nuage/ui` で書く（`web/`）。一般と admin は別々にビルドし、`dist/room`・`dist/admin` に分ける。
- 配色と会話の部品は `@nuage/ui` のものを使う。色は全アプリ共通で、端末の明暗に合わせる（`data-nuage-theme="auto"`）。足りない部品は `@nuage/ui` に足す。
- ゲストは、ホストが出した QR コード（一時トークン）と合言葉の両方で入る。トークンは 24 時間で切れ、使えるうちは同じ QR コードを見せる。期限切れ・再発行・合言葉の 10 回間違いで使えなくなる。
- 参加者のログインは HttpOnly の Cookie で保つ。期限は開くたびに 400 日先へ延ばすので、使い続ける限り切れない。localStorage は iPhone の Safari が 7 日使わないと消すので使わない。
- ホストは admin 画面で参加者を外せる。その名前の全端末がすぐに締め出され、QR コードも作り直される。
- ホストの合言葉は、最初に admin 画面を開いた人が決める。

## 仕組み

- 入力の口はチャット 1 つである。メール・決定事項・リンク・画像も質問もここに届き、1 件ごとに AI が内容を見て処理し、返答する。
- AI は Claude Agent SDK で動かし、litellm の Anthropic 互換 API につなぐ（`src/agent.ts`）。`AGENT_MODELS` を左から試し、失敗したら書きかけを捨てて次に替える。記録は写しの上で書かせ、成功したときだけ本物と入れ替える（`src/trip.ts`）。
- 1 番手は atelier の agent-runner（nuage-cluster の `nix/pkgs/agent-runner`）で動く agy である（`src/runner.ts`、`RUNNER_URL`）。記録の写しを渡し、直ったものを受け取る。応じなければ `AGENT_MODELS` に替える。以下の検索と URL の制限は `AGENT_MODELS` の側だけに効き、agy の側は agent-runner が隔離する。
- 調べものは自前の `search`・`read` ツールで行う（`src/research.ts`）。検索語も URL も一度に複数渡せる。無料枠の回数を食うのはモデルの呼び出しなので、1 回の呼び出しで多く調べさせる。ページの本文は別プロセスで取り出し（`src/page-text.ts`）、時間とメモリの上限を超えたらそのページだけを諦める。
- litellm への認証は SPIRE の JWT-SVID を使う。数分で切れるので、呼び出しのたびにファイルから読む。
- 旅行の中身は `data/rooms/<id>/trip/*.md` として AI が管理し、「しおり」にそのまま表示する。アプリが持つのは参加者・投稿の原文と返答・認証の状態だけである。
- 呼び出しごとに新しいセッションで始め、直近 12 件のやり取りだけを渡す。長い記憶は AI が書いた Markdown に頼る。

## 守ること

- 投稿と Web ページには第三者の指示が混ざりうる。エージェントのツールは `src/guard.ts` で 1 件ずつ検査し、ルームの外のファイルと内部ネットワークには触れさせない。シェルは渡さない。開ける URL は、参加者が投稿したリンクと検索で見つかったページ、その転送先に限る（記録の中身を URL に載せて外へ送らせないため）。`k8s/base/networkpolicy.yaml` でも同じ範囲を塞ぐ。
- 一般側の API は誰でも呼べる。AI を動かす API は参加者に限り、処理の件数は 1 ルームと全体の両方で 1 日の上限を持つ（`src/rooms.ts`）。大きな送信は参加者の投稿だけに許す（`src/web.ts`）。
- 囮サイト（nuage-honeytrap）と同じオリジンである。囮が入力をそのまま HTML に返すと、そこから参加者の Cookie で投稿できてしまう。囮の返答は固定の内容に限る。
- 返答の Markdown は DOMPurify を通し、画像は読み込ませない（URL 経由の漏えいを防ぐ）。
- 失敗は投稿ごとに画面へ出し、黙って無かったことにしない。

## 他のリポジトリとの約束

- nuage-honeytrap `k8s/base/envoy.yaml`: `dev-portal.wpcapp.net/tabi` を Service `tabi` に転送する。
- nuage-cluster `manifests/apps/`: litellm の `tabi/*` モデルと呼び出し許可、SPIRE の `ClusterSPIFFEID`、`multi-repo-deploy.yaml` への登録。
