import { attributeValue, elementChildren } from "../html-parse.mjs";
import { decodeElement, elementType, readText } from "../node-decode.mjs";

// Names every child element as decodeElement will, without reporting.
export function namedChildren(element) {
  const children = elementChildren(element).filter((child) => elementType(child));
  const used = new Set();
  const names = new Map();
  for (const child of children) {
    const name = attributeValue(child, "data-name");
    if (name) {
      used.add(name.toLowerCase());
      names.set(child, name);
    }
  }
  for (const child of children) {
    if (names.has(child)) continue;
    const type = elementType(child);
    let base;
    if (type === "TEXT") base = textName(readText(child, { issue() {} }).text);
    else if (type === "INSTANCE") base = attributeValue(child, "component") || "Copy";
    else if (type === "IMAGE") base = (attributeValue(child, "src") ?? "").split("/").at(-1)?.replace(/\.[^.]+$/, "") || "Image";
    else base = { FRAME: "Board", RECTANGLE: "Rectangle", ELLIPSE: "Ellipse", GROUP: "Group", PATH: "Path" }[type] ?? "Layer";
    let name = base;
    for (let counter = 2; used.has(name.toLowerCase()); counter += 1) name = `${base} ${counter}`;
    used.add(name.toLowerCase());
    names.set(child, name);
  }
  return children.map((child) => ({ element: child, name: names.get(child) }));
}

// A text without data-name is named by its first 40 characters.
export function textName(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || "Text";
}

// A text named by its text is renamed by a text edit; overrides that name
// the old text then find nothing.
export const textNameHint = (name) =>
  `A text without data-name is named by its text, so editing the text renames it; write data-name="${name}" on that text to keep the old name`;

// A part deeper down: the names from here to it, so a rule or override
// can nest the same way. Elements (variant rules) or source nodes (copies).
export function deepPartPath(children, name) {
  const wanted = name.toLowerCase();
  const queue = children().map((entry) => ({ entry, path: [entry.name] }));
  while (queue.length) {
    const { entry, path } = queue.shift();
    if (path.length > 1 && entry.name.toLowerCase() === wanted) return path;
    if (path.length < 8) for (const child of entry.children()) queue.push({ entry: child, path: [...path, child.name] });
  }
  return undefined;
}

export function nestHint(path) {
  const opens = path.slice(0, -1).map((name) => `<div data-name="${name}">`).join("");
  const closes = path.slice(0, -1).map(() => "</div>").join("");
  return `; it is inside ${path.slice(0, -1).join(" › ")}, so nest it the same way: ${opens}<… data-name="${path.at(-1)}">${closes}`;
}

export const elementParts = (element) => () => namedChildren(element).map(({ name, element: child }) => ({ name, children: elementParts(child) }));
export const nodeParts = (nodes, id) => () => (nodes[id]?.children ?? []).filter((child) => nodes[child]).map((child) => ({ name: nodes[child].name, children: nodeParts(nodes, child) }));

export function childByName(element, name) {
  const key = name.toLowerCase();
  return namedChildren(element).find((child) => child.name.toLowerCase() === key)?.element;
}

export function resolveRelative(fromFile, target) {
  if (/^[a-z]+:/i.test(target) || target.startsWith("/")) return undefined;
  const parts = fromFile.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
    } else parts.push(segment);
  }
  return parts.join("/");
}
