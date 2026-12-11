// 搜索轻量索引的构建口径：Node 生成脚本（build-search-index.mjs）与浏览器兜底重建共用，
// 两边抽出的字段、去重规则必须一致。
// 条目字段：i id / t 标题 / a 作者 / d 朝代 / r 词牌 / c 集子

/** 取正文第一句：截到第一个标点（逗号也算），最长 15 字 */
export function firstSentence(lines) {
  const first = String((lines && lines[0]) || '').trim();
  if (!first) return '';
  const cut = first.search(/[，。；？！,.;]/);
  const s = cut > 0 ? first.slice(0, cut) : first;
  return [...s].slice(0, 15).join('');
}

/** 分片文本行 → 索引条目；seen 用于跨池去重（同 id 只留第一条）。
 *  f = 正文首句，供结果列表直接展示，不必为补首句回查分片。 */
export function entriesFromLines(lines, seen) {
  const out = [];
  for (const line of lines) {
    if (!line || !line.trim()) continue;
    let it;
    try { it = JSON.parse(line); } catch { continue; }
    if (!it.id || seen.has(it.id)) continue;
    seen.add(it.id);
    out.push({
      i: it.id,
      t: it.title || '',
      a: it.author || '',
      d: it.dynasty || '',
      r: it.rhythmic || '',
      c: it.collection || '',
      f: firstSentence(it.lines),
    });
  }
  return out;
}

/** 清单指纹：池 key / 条数 / 分片列表任一变化即视为索引过期，缓存需要重建 */
export function manifestSig(manifest) {
  if (!manifest || !Array.isArray(manifest.pools)) return '';
  const parts = manifest.pools.map(p => [p.key, p.count, p.shards || []]);
  return JSON.stringify(parts);
}
