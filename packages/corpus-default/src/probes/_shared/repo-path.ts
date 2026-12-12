export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** A moved file is a useful candidate only if its basename is unique. */
export function movedHint(path: string, files: Iterable<string>): string {
  const name = basename(path).toLowerCase();
  if (!name.includes(".")) return "";
  let match: string | undefined;
  for (const file of files) {
    if (basename(file).toLowerCase() !== name) continue;
    if (match) return "";
    match = file;
  }
  return match ? `. Possible destination: ${match}` : "";
}

/** `dir/rel` normalised, or `null` when it escapes the repository root. */
export function joinPath(dir: string, rel: string): string | null {
  const parts = dir === "" ? [] : dir.split("/");
  for (const seg of rel.replaceAll("\\", "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join("/");
}
