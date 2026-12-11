export function sumBy<T>(array: T[], getValue: (item: T) => number) {
  return array.reduce((total, item) => total + getValue(item), 0);
}
