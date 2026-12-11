export type AttributeValueType =
  | "Text"
  | "Decimal"
  | "Boolean"
  | "MemberReference";

/** Match Python's Unicode code-point count without allocating pasted text. */
export function exceedsAttributeTextLength(value: string, maximum: unknown) {
  if (typeof maximum !== "number" || !Number.isInteger(maximum)) return false;
  const characters = value[Symbol.iterator]();
  let length = 0;
  while (!characters.next().done) {
    if (++length > maximum) return true;
  }
  return false;
}

export function parseAttributeValue(
  type: AttributeValueType,
  draft: string,
  clear: boolean,
) {
  if (clear) return null;
  if (type === "Boolean") {
    if (draft !== "true" && draft !== "false")
      throw new Error("Boolean values must be true or false.");
    return draft === "true";
  }
  if (
    type === "Decimal" &&
    !/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(draft)
  )
    throw new Error("Enter an exact decimal without exponent notation.");
  if (type === "MemberReference" && !draft)
    throw new Error("Enter a stable member ID or choose Clear.");
  return draft;
}

export function readAttributeDraft(
  type: AttributeValueType,
  draft: string,
  clear: boolean,
) {
  try {
    return { value: parseAttributeValue(type, draft, clear), error: null };
  } catch (reason) {
    return {
      value: undefined,
      error:
        reason instanceof Error ? reason.message : "Invalid attribute value.",
    };
  }
}

export function decimalParts(value: string) {
  if (!/^[+-]?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)) return null;
  const negative = value.startsWith("-");
  const unsigned = value.replace(/^[+-]/, "");
  const [rawInteger, rawFraction = ""] = unsigned.split(".");
  const integer = rawInteger.replace(/^0+(?=\d)/, "");
  const fraction = rawFraction.replace(/0+$/, "");
  const zero = integer === "0" && fraction === "";
  return { negative: zero ? false : negative, integer, fraction };
}

export function compareExactDecimals(left: string, right: string) {
  const leftParts = decimalParts(left);
  const rightParts = decimalParts(right);
  if (!leftParts || !rightParts)
    throw new Error("Exact decimal comparison requires canonical decimals.");
  if (leftParts.negative !== rightParts.negative)
    return leftParts.negative ? -1 : 1;
  const direction = leftParts.negative ? -1 : 1;
  if (leftParts.integer.length !== rightParts.integer.length)
    return leftParts.integer.length < rightParts.integer.length
      ? -direction
      : direction;
  const integerOrder = leftParts.integer.localeCompare(rightParts.integer);
  if (integerOrder) return integerOrder < 0 ? -direction : direction;
  const width = Math.max(leftParts.fraction.length, rightParts.fraction.length);
  const leftFraction = leftParts.fraction.padEnd(width, "0");
  const rightFraction = rightParts.fraction.padEnd(width, "0");
  const fractionOrder = leftFraction.localeCompare(rightFraction);
  return fractionOrder === 0 ? 0 : fractionOrder < 0 ? -direction : direction;
}

export function attributeDraftValidationError(
  definition: {
    value_type: AttributeValueType;
    display_name: string;
    validation_constraints?: Record<string, unknown>;
  },
  draft: string,
  clear = false,
) {
  const parsed = readAttributeDraft(definition.value_type, draft, clear);
  if (parsed.error) return parsed.error;
  if (clear) return null;
  const constraints = definition.validation_constraints || {};
  if (definition.value_type === "Text") {
    const maximumLength = constraints.maximumLength;
    if (exceedsAttributeTextLength(draft, maximumLength))
      return `${definition.display_name} supports at most ${maximumLength} characters.`;
    const allowedValues = constraints.allowedValues;
    if (
      Array.isArray(allowedValues) &&
      allowedValues.length > 0 &&
      allowedValues.every((value) => typeof value === "string") &&
      !allowedValues.includes(draft)
    )
      return `Choose an allowed ${definition.display_name} value.`;
  }
  if (definition.value_type === "Decimal") {
    if (!decimalParts(draft))
      return "Enter an exact decimal without exponent notation.";
    const minimum = constraints.minimum;
    if (typeof minimum === "string" && compareExactDecimals(draft, minimum) < 0)
      return `${definition.display_name} must be at least ${minimum}.`;
    const maximum = constraints.maximum;
    if (typeof maximum === "string" && compareExactDecimals(draft, maximum) > 0)
      return `${definition.display_name} must be at most ${maximum}.`;
  }
  return null;
}
