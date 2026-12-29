export function fileUrl(path: string): string {
  const absolute = path.replaceAll("\\", "/");
  const drive = /^[A-Za-z]:\//.test(absolute);
  const url = new URL("file:///");
  url.pathname = (drive ? "/" : "") + absolute.replaceAll("%", "%25");
  return url.href;
}

// m5-debug columns already count UTF-16 code units.
export function cdpPosition(line: number, col: number) {
  return { lineNumber: line - 1, columnNumber: col - 1 };
}
