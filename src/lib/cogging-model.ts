export type CoggingPhase = 'idle' | 'recording' | 'ready' | 'testing' | 'failed';
export function validCoggingLut(lut: number[]): boolean {
  return lut.length === 1024 && lut.every(Number.isFinite);
}
export function validCoggingCapture(lut: number[]): boolean {
  return (lut.length === 1023 || lut.length === 1024) && lut.every(Number.isFinite);
}
export function coggingCsv(lut: number[]): string {
  if (!validCoggingCapture(lut)) throw Error('A supported finite cogging capture is required');
  if (!validCoggingLut(lut)) {
    // Stream 92 has no sample index. Do not invent a missing value or position.
    return ['received_index,current_A', ...lut.map((v, i) => `${i},${v}`)].join('\n');
  }
  return ['index,angle_deg,current_A', ...lut.map((v, i) => `${i},${(i * 360) / 1024},${v}`)].join(
    '\n',
  );
}
export function coggingPlot(lut: number[]) {
  if (!validCoggingCapture(lut)) return null;
  const complete = validCoggingLut(lut);
  const extent = Math.max(...lut.map(Math.abs), 0.001) * 1.1;
  // Close the periodic curve at 360 degrees without inventing another sample.
  const plotted = complete ? [...lut, lut[0]] : lut;
  const points = plotted
    .map(
      (v, i) => `${48 + (i / (complete ? 1024 : lut.length - 1)) * 704},${92 - (v / extent) * 62}`,
    )
    .join(' ');
  return { extent, points, complete };
}
