// Optional choices are independent of the main file. Drop bad rows rather
// than giving an invalid extra track the ability to hide the original.
function validLabel(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 40 &&
    value.trim() === value && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
}

function language(value) {
  return typeof value === "string" && value.length <= 35 && /^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(value);
}

function quality(row, number) {
  if (row.label !== undefined) return row.label;
  if (Number.isSafeInteger(row.height) && row.height > 0 && row.height <= 32768) return row.height + "p";
  return "Version " + number;
}

function makeOption(row, number, watch, caption) {
  if (!row || typeof row !== "object" || (caption && !language(row.lang))) return;
  const label = watch && !caption ? quality(row, number) : row.label;
  if (validLabel(label)) return caption ? {label, lang: row.lang} : {label};
}

export function choices(data, resolve, watch = false) {
  const seen = new Set();
  function group(list, caption, start = 0) {
    if (!Array.isArray(list) || list.length > start + 8) return [];
    const labels = new Set([caption ? "off" : "original"]);
    const result = [];
    for (let i = start; i < list.length; i++) {
      const row = list[i];
      const option = makeOption(row, i + 1, watch, caption);
      if (!option || labels.has(option.label.toLowerCase())) continue;
      const key = watch ? row.src : row.id;
      if (seen.has(key)) continue;
      try {
        const details = resolve(row, caption);
        result.push({...option, details});
        labels.add(option.label.toLowerCase());
        seen.add(key);
      } catch {
        // Invalid optional reference. No bytes are requested during validation.
      }
    }
    return result;
  }
  const captions = group(data?.captions, true);
  const sources = group(data?.sources, false, watch ? 1 : 0);
  if (captions.length || sources.length) return {captions, sources};
}
