// A small Markdown renderer for Claude's replies. Everything is HTML-escaped first, so nothing in a
// reply can add markup of its own; links are kept only for http(s) and mailto addresses.
(function () {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

  function inline(text) {
    const keep = [];
    const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
    let s = text.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${esc(code)}</code>`));
    s = s.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g,
      (_, label, url) => hold(`<a href="${esc(url)}" target="_blank" rel="noopener">${inlineText(label)}</a>`));
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g,
      (_, pre, url) => pre + hold(`<a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a>`));
    s = inlineText(s);
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[+i]);
  }

  function inlineText(s) {
    s = esc(s);
    s = s.replace(/\*\*([^*\n]+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/__([^_\n]+?)__/g, "<strong>$1</strong>");
    s = s.replace(/~~([^~\n]+?)~~/g, "<del>$1</del>");
    s = s.replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?!\w)/g, "$1<em>$2</em>");
    s = s.replace(/(^|[^\w])_([^_\s][^_\n]*?)_(?!\w)/g, "$1<em>$2</em>");
    return s;
  }

  const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  const isTableSep = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);
  const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
  const startsBlock = (line, next) => /^\s*```/.test(line) || /^#{1,6}\s/.test(line) || LIST.test(line) ||
    /^\s*>/.test(line) || /^\s*(---|\*\*\*|___)\s*$/.test(line) || (line.includes("|") && next !== undefined && isTableSep(next));

  function list(lines, i) {
    // A list, with deeper items nested under the item above them.
    const base = lines[i].match(LIST)[1].length;
    const ordered = /\d/.test(lines[i].match(LIST)[2]);
    const items = [];
    while (i < lines.length) {
      const m = lines[i].match(LIST);
      if (m && m[1].length === base) {
        items.push({ text: [m[3]], sub: [] });
        i++;
      } else if (m && m[1].length > base && items.length) {
        const [html, next] = list(lines, i);
        items[items.length - 1].sub.push(html);
        i = next;
      } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length && !m) {
        items[items.length - 1].text.push(lines[i].trim());
        i++;
      } else if (!lines[i].trim() && i + 1 < lines.length && LIST.test(lines[i + 1]) &&
                 lines[i + 1].match(LIST)[1].length >= base) {
        i++;
      } else break;
    }
    const tag = ordered ? "ol" : "ul";
    const body = items.map((it) => `<li>${inline(it.text.join(" "))}${it.sub.join("")}</li>`).join("");
    return [`<${tag}>${body}</${tag}>`, i];
  }

  function render(src) {
    const lines = (src || "").replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const fence = line.match(/^\s*```\s*([\w+-]*)/);
      if (fence) {
        const code = [];
        i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
        i++;
        out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
        continue;
      }
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) { const n = Math.min(h[1].length + 1, 5); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
      if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { out.push("<hr>"); i++; continue; }
      if (line.includes("|") && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push(`<div class="table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>` +
          rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("") + "</tbody></table></div>");
        continue;
      }
      if (/^\s*>/.test(line)) {
        const quote = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
        out.push(`<blockquote>${render(quote.join("\n"))}</blockquote>`);
        continue;
      }
      if (LIST.test(line)) { const [html, next] = list(lines, i); out.push(html); i = next; continue; }
      const para = [line];
      i++;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) para.push(lines[i++]);
      out.push(`<p>${para.map(inline).join("<br>")}</p>`);
    }
    return out.join("\n");
  }

  window.md = render;
  window.escapeHtml = esc;
})();
