export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}

export const pluralise = (n: number, singular: string, plural: string): string => count(n, singular, plural);
