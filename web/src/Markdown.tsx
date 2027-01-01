import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "react";
import { ARRIVAL, parseWhen } from "./when";

/** schedule なら、時刻で始まる箇条書きを、時刻と内容の 2 列に組む。 */
export function Markdown({ body, schedule }: { body: string; schedule?: boolean }) {
  const html = useMemo(() => {
    const frag = DOMPurify.sanitize(marked.parse(body, { gfm: true, breaks: true, async: false }), {
      RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ["style", "img", "form", "input", "button", "video", "audio", "svg", "math"], FORBID_ATTR: ["style", "class", "id"],
    });
    const box = document.createElement("div");
    if (frag) box.append(frag);
    for (const a of box.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
    if (schedule) for (const ul of box.querySelectorAll("ul")) alignTimes(ul);
    return box.innerHTML;
  }, [body, schedule]);
  return <div className="md nui-selectable" dangerouslySetInnerHTML={{ __html: html }} />;
}

function alignTimes(ul: HTMLUListElement) {
  const rows = [...ul.children].map((li) => ({ li, when: parseWhen(li.textContent ?? "") }));
  if (!rows.some((r) => r.when)) return;
  ul.className = "schedule";
  for (const { li, when } of rows) {
    const what = document.createElement("div");
    what.append(...li.childNodes);
    const label = document.createElement("div");
    label.className = "when";
    if (when) {
      cut(what, when.length);
      label.dataset.clock = String(when.clock);
      label.append(when.start);
      if (when.end) {
        const end = document.createElement("span");
        end.append(when.end);
        label.append(end);
      }
      if (when.clock) markArrival(what);
    }
    li.append(label, what);
  }
}

const texts = (el: Element) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  while (walker.nextNode()) found.push(walker.currentNode as Text);
  return found;
};

/** 先頭から n 文字を取り除く。時刻だけが太字のときなど、文字が複数の要素にまたがっていてもよい。 */
function cut(el: Element, n: number) {
  for (const t of texts(el)) {
    if (n <= 0) return;
    const size = Math.min(n, t.length);
    t.deleteData(0, size);
    n -= size;
    const parent = t.parentElement;
    if (parent && parent !== el && !parent.textContent) parent.remove();
  }
}

function markArrival(el: Element) {
  for (const t of texts(el)) {
    const m = ARRIVAL.exec(t.data);
    if (!m) continue;
    const time = t.splitText(m.index);
    time.splitText(m[0].length);
    const strong = document.createElement("strong");
    time.replaceWith(strong);
    strong.append(time);
    return;
  }
}
