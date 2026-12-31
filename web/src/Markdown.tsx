import DOMPurify from "dompurify";
import { marked } from "marked";
import { useMemo } from "react";

export function Markdown({ body }: { body: string }) {
  const html = useMemo(() => {
    const frag = DOMPurify.sanitize(marked.parse(body, { gfm: true, breaks: true, async: false }), {
      RETURN_DOM_FRAGMENT: true, FORBID_TAGS: ["style", "img", "form", "input", "button", "video", "audio", "svg", "math"], FORBID_ATTR: ["style", "class", "id"],
    });
    const box = document.createElement("div");
    if (frag) box.append(frag);
    for (const a of box.querySelectorAll("a")) { a.target = "_blank"; a.rel = "noopener noreferrer"; }
    return box.innerHTML;
  }, [body]);
  return <div className="md nui-selectable" dangerouslySetInnerHTML={{ __html: html }} />;
}
