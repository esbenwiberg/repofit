export function sampleSize(selected: number, total: number, unit: string) {
  return [selected, "of", total, unit + (total === 1 ? "" : "s")].join(" ");
}
