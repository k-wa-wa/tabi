# たび

グループ旅行のルームを作り、集めた情報をもとに AI が旅程作りと質問への回答を手伝う Web アプリである。

## 動かし方

```bash
npm ci
cp .env.example .env
npm start
npm run typecheck && npm test
```

## 画面と入口

| 画面 | URL | 届く範囲 |
|---|---|---|
| 一般（ルーム） | `https://dev-portal.wpcapp.net/tabi` | インターネット。nuage-honeytrap の Cloudflare Tunnel に相乗りし、`/tabi` だけがこのアプリに来る |
| admin（ルーム作成・QR 発行） | `https://tabi-admin.wpcapp.net` | LAN と Tailscale だけ |

- 2 つの画面はポートもアプリも分ける（`src/public-app.ts`・`src/admin-app.ts`）。ルームを作る操作を一般側に置かない。
- ゲストは、ホストが出した QR コード（一時トークン）と合言葉の両方で入る。トークンは 24 時間で切れ、使えるうちは同じ QR コードを見せる。期限切れ・再発行・合言葉の 10 回間違いで使えなくなる。
- ホストの合言葉は、最初に admin 画面を開いた人が決める。

## 仕組み

- 入力は「情報を送る」（内部の名前は `post`。メール・決定事項・リンク・画像）と「AI に相談」（同 `chat`）に分かれる。どちらも 1 件ごとに AI が処理して返答する。
- AI は Claude Agent SDK で動かし、litellm の Anthropic 互換 API につなぐ（`src/agent.ts`）。`AGENT_MODELS` を左から試し、失敗したら書きかけを捨てて次に替える。記録は写しの上で書かせ、成功したときだけ本物と入れ替える（`src/trip.ts`）。
- litellm への認証は SPIRE の JWT-SVID を使う。数分で切れるので、呼び出しのたびにファイルから読む。
- 旅行の中身は `data/rooms/<id>/trip/*.md` として AI が管理し、「しおり」にそのまま表示する。アプリが持つのは参加者・投稿の原文と返答・認証の状態だけである。
- 呼び出しごとに新しいセッションで始め、直近 12 件のやり取りだけを渡す。長い記憶は AI が書いた Markdown に頼る。

## 守ること

- 投稿と Web ページには第三者の指示が混ざりうる。エージェントのツールは `src/guard.ts` で 1 件ずつ検査し、ルームの外のファイルと内部ネットワークには触れさせない。シェルは渡さない。開ける URL は、参加者が投稿したリンクと検索で見つかったページに限る（記録の中身を URL に載せて外へ送らせないため）。`k8s/base/networkpolicy.yaml` でも同じ範囲を塞ぐ。
- 返答の Markdown は DOMPurify を通し、画像は読み込ませない（URL 経由の漏えいを防ぐ）。
- 失敗は投稿ごとに画面へ出し、黙って無かったことにしない。

## 他のリポジトリとの約束

- nuage-honeytrap `k8s/base/envoy.yaml`: `dev-portal.wpcapp.net/tabi` を Service `tabi` に転送する。
- nuage-cluster `manifests/apps/`: litellm の `tabi/*` モデルと呼び出し許可、SPIRE の `ClusterSPIFFEID`、`multi-repo-deploy.yaml` への登録。
