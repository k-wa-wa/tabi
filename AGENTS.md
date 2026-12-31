# たび

グループ旅行のルームを作り、集めた情報をもとに Claude が旅程作りと質問への回答を手伝う Web アプリである。いまは認識合わせのための試作である。

## 動かし方

```bash
npm ci
cp .env.example .env   # HOST_PASSCODE と LLM_API_KEY を入れる
npm start
npm run typecheck && npm test
```

## 仕組み

- ホストは合言葉で入り、ルームを作る。ゲストは招待リンクから名前だけで入る。
- 入力は「情報」（メール・決定事項・リンク）と「チャット」に分かれる。どちらも 1 件ごとに Claude が処理して返答する。
- Claude は Claude Agent SDK を OpenRouter 経由で呼ぶ（`src/agent.ts`）。モデルは `AGENT_MODEL`、接続先は `LLM_BASE_URL` で変える。OpenRouter が動作を保証するのは Anthropic のモデルだけである。
- Web 検索は有料のモデル側検索を使わず、クラスタの SearXNG を使う。
- 旅行の中身は `data/rooms/<id>/trip/*.md` として Claude が管理し、「しおり」にそのまま表示する。アプリが持つのは `room.json`（参加者・原文・返答）と `sessions.json` だけである。
- 呼び出しごとに新しいセッションで始め、直近 12 件のやり取りだけを渡す。長い記憶は Claude が書いた Markdown に頼る。

## 守ること

- 投稿と Web ページには第三者の指示が混ざりうる。エージェントのツールは `src/guard.ts` で 1 件ずつ検査し、ルームの外のファイルと内部ネットワークには触れさせない。シェルは渡さない。
- 返答の Markdown は DOMPurify を通し、画像は読み込ませない（URL 経由の漏えいを防ぐ）。
- 失敗は投稿ごとに画面へ出し、黙って無かったことにしない。
