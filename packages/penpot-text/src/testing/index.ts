/** Font files built by hand, for tests. */
export const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
export const be32 = (n: number) => [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
export const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** A `name` table: Windows English UTF-16BE records (nameId → text). */
export function nameTable(records: Record<number, string>): Uint8Array {
  const entries = Object.entries(records).map(([id, text]) => ({
    id: Number(id),
    bytes: [...text].flatMap((c) => be16(c.charCodeAt(0))),
  }));
  const head = [...be16(0), ...be16(entries.length), ...be16(6 + entries.length * 12)];
  let offset = 0;
  const recs = entries.flatMap((e) => {
    const r = [
      ...be16(3),
      ...be16(1),
      ...be16(0x409),
      ...be16(e.id),
      ...be16(e.bytes.length),
      ...be16(offset),
    ];
    offset += e.bytes.length;
    return r;
  });
  return Uint8Array.from([...head, ...recs, ...entries.flatMap((e) => e.bytes)]);
}

/** A font file (`sig`: its first four bytes) with only that `name` table. */
export function sfnt(sig: number[], name: Uint8Array): Uint8Array {
  const dir = [...ascii('name'), ...be32(0), ...be32(12 + 16), ...be32(name.length)];
  return Uint8Array.from([...sig, ...be16(1), 0, 0, 0, 0, 0, 0, ...dir, ...name]);
}
