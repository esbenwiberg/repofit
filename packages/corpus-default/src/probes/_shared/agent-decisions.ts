/** Recognize decision logs and individual records, excluding catalogues and templates. */
export function decisionPath(path: string) {
  return (
    /(?:^|\/)(?:(?:adrs?|decisions|architecture-decision-records)\/.+|(?:architecture-)?decisions)\.(?:md|markdown|adoc|rst)$/i.test(
      path,
    ) && !/(?:^|\/)(?:README|index|[\w-]*template)\.[^.]+$/i.test(path)
  );
}
