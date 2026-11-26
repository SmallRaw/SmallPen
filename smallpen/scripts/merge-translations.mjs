import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const translationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../translations",
);

export async function mergeSmallpenTranslations(filename, result, { gettext, marked, l }) {
  const poPath = path.join(translationsDir, filename);
  let content;
  try {
    content = await fs.readFile(poPath, { encoding: "utf-8" });
  } catch (err) {
    if (err?.code === "ENOENT") return;
    throw err;
  }

  const data = gettext.po.parse(content, "utf-8");
  const trdata = data.translations[""];
  for (const key of Object.keys(trdata)) {
    if (key === "") continue;
    const comments = trdata[key].comments || {};
    const isMarkdown = l.includes(comments.flag, "markdown");
    const msgs = trdata[key].msgstr;
    if (msgs.length === 1) {
      result[key] = isMarkdown ? marked.parseInline(msgs[0]) : msgs[0];
    } else {
      result[key] = msgs.map((item) =>
        isMarkdown ? marked.parseInline(item) : item,
      );
    }
  }
}
