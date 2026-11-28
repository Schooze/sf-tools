export type CoggingPhase = 'idle' | 'recording' | 'ready' | 'testing' | 'failed';
export function validCoggingLut(lut: number[]): boolean {
  return lut.length === 1024 && lut.every(Number.isFinite);
}
export function coggingCsv(lut: number[]): string {
  if (!validCoggingLut(lut)) throw Error('A complete finite cogging table is required');
  return ['index,angle_deg,current_A', ...lut.map((v, i) => `${i},${(i * 360) / 1024},${v}`)].join(
    '\n',
  );
}
export function coggingPlot(lut: number[]) {
  if (!validCoggingLut(lut)) return null;
  const extent = Math.max(...lut.map(Math.abs), 0.001) * 1.1;
  // Close the periodic curve at 360 degrees without inventing another sample.
  const points = [...lut, lut[0]]
    .map((v, i) => `${48 + (i / 1024) * 704},${92 - (v / extent) * 62}`)
    .join(' ');
  return { extent, points };
}
