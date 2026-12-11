// Mirrors the fixed named-hierarchy contract. Preserve persisted identity.
// Python's whitespace set differs from String.trim() for U+0085 and U+FEFF.
const boundaryWhitespace =
  /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/;

export function validHierarchyIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Array.from(value).length >= 1 &&
    Array.from(value).length <= 200 &&
    !boundaryWhitespace.test(value) &&
    !/[\u0000-\u001f]/.test(value)
  );
}
