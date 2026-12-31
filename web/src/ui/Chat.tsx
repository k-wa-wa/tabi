import { Bot } from "lucide-react";
import type { ReactNode } from "react";

const TONES = 6;
/** 同じ名前がいつも同じ色になるよう、名前から色を決める。others を渡すと、その並び順で色を分ける。 */
function toneOf(name: string, others?: string[]): number {
  const at = others?.indexOf(name) ?? -1;
  if (at >= 0) return (at % TONES) + 1;
  return ([...name].reduce((n, c) => (n * 31 + c.codePointAt(0)!) >>> 0, 7) % TONES) + 1;
}

/** 名前の頭文字の丸いアイコンである。bot を付けるとロボットの絵になる。 */
export function Avatar({ name, others, bot = false }: { name: string; others?: string[]; bot?: boolean }) {
  const initial = [...new Intl.Segmenter("ja").segment(name.trim())][0]?.segment.toUpperCase();
  return <span className="nui-avatar" aria-hidden="true" data-bot={bot} data-tone={bot ? undefined : toneOf(name, others)}>{bot ? <Bot size={20} /> : initial}</span>;
}

/** 会話の 1 発言である。自分は右、他の人は左に置く。 */
export function ChatRow({ side, name, avatar, time, tone, plain = false, children }: {
  side: "start" | "end"; name?: string; avatar?: ReactNode; time?: string; tone?: "warn"; plain?: boolean; children: ReactNode;
}) {
  return (
    <div className="nui-chat-row" data-side={side}>
      {avatar}
      <div className="nui-chat-column">
        {name && <div className="nui-chat-name">{name}</div>}
        <div className="nui-chat-line">
          <div className="nui-chat-bubble nui-selectable" data-tone={tone} data-plain={plain}>{children}</div>
          {time && <time className="nui-chat-time">{time}</time>}
        </div>
      </div>
    </div>
  );
}

export const ChatDay = ({ children }: { children: ReactNode }) => <div className="nui-chat-day">{children}</div>;
