// One comparison for every parity test: same structure, same strings, numbers equal to one part
// in a billion. Returns the paths that differ.

export function differences(actual, wanted, path = "$", out = []) {
  if (typeof wanted === "number" && typeof actual === "number") {
    const tolerance = Math.max(1e-9 * Math.abs(wanted), 1e-12);
    if (Math.abs(actual - wanted) > tolerance) out.push(`${path}: ${actual} != ${wanted}`);
  } else if (Array.isArray(wanted)) {
    if (!Array.isArray(actual) || actual.length !== wanted.length) {
      out.push(`${path}: length ${actual?.length} != ${wanted.length}`);
    } else {
      wanted.forEach((item, i) => differences(actual[i], item, `${path}[${i}]`, out));
    }
  } else if (wanted !== null && typeof wanted === "object") {
    const keys = new Set([...Object.keys(wanted), ...Object.keys(actual ?? {})]);
    for (const key of keys) differences(actual?.[key], wanted[key], `${path}.${key}`, out);
  } else if (actual !== wanted) {
    out.push(`${path}: ${JSON.stringify(actual)} != ${JSON.stringify(wanted)}`);
  }
  return out;
}
