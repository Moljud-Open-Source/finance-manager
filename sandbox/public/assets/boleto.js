// Reads the barcode line ("linha digitável") of a boleto (47 digits), of a utility bill or tax
// (48 digits, starting with 8), or the 44 digits of the barcode itself. It finds
// the amount and, for bank boletos, the due date, and checks the verification
// digits so a typo is caught before it becomes a wrong payment.

const BASE_OLD = Date.UTC(1997, 9, 7); // factor 0
const BASE_NEW = Date.UTC(2025, 1, 22); // factor 1000 again, since 22/02/2025
const DAY = 86_400_000;

function mod10(digits) {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    let product = Number(digits[i]) * weight;
    if (product > 9) product -= 9;
    sum += product;
    weight = weight === 2 ? 1 : 2;
  }
  return (10 - (sum % 10)) % 10;
}

function mod11(digits) {
  let sum = 0;
  let weight = 2;
  for (let i = digits.length - 1; i >= 0; i--) {
    sum += Number(digits[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  return sum % 11;
}

/** The general digit of a bank barcode (position 5): never 0, 10 or 11. */
function bankDigit(digits) {
  const value = 11 - mod11(digits);
  return value === 0 || value === 10 || value === 11 ? 1 : value;
}

/** The digit of a utility bill block, by mod 10 or mod 11 as the barcode says. */
function utilityDigit(digits, useMod10) {
  if (useMod10) return mod10(digits);
  const rest = mod11(digits);
  return rest === 0 || rest === 1 ? 0 : 11 - rest;
}

/** The due date of a factor, in the cycle closest to `today` (YYYY-MM-DD). */
function dueFromFactor(factor, today) {
  if (!factor) return null;
  const now = Date.parse(`${today}T00:00:00Z`);
  const candidates = [BASE_OLD + factor * DAY];
  if (factor >= 1000) candidates.push(BASE_NEW + (factor - 1000) * DAY);
  const best = candidates.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a));
  return new Date(best).toISOString().slice(0, 10);
}

function bank(barcode, today) {
  const ok = bankDigit(barcode.slice(0, 4) + barcode.slice(5)) === Number(barcode[4]);
  const cents = Number(barcode.slice(9, 19));
  return { kind: "boleto", ok, amountCents: cents || null, dueDate: dueFromFactor(Number(barcode.slice(5, 9)), today) };
}

function utility(barcode) {
  const id = barcode[2];
  const useMod10 = id === "6" || id === "7";
  const ok = utilityDigit(barcode.slice(0, 3) + barcode.slice(4), useMod10) === Number(barcode[3]);
  const cents = id === "6" || id === "8" ? Number(barcode.slice(4, 15)) : 0;
  return { kind: "convenio", ok, amountCents: cents || null, dueDate: null };
}

/**
 * The amount and due date of a boleto, or null when the text is not one.
 * `ok` is false when a verification digit does not match (a typo).
 */
export function readBoleto(text, today) {
  const digits = String(text).replace(/\D/g, "");
  if (digits.length === 44) return digits[0] === "8" ? utility(digits) : bank(digits, today);
  if (digits.length === 47) {
    const fields = [[digits.slice(0, 9), digits[9]], [digits.slice(10, 20), digits[20]], [digits.slice(21, 31), digits[31]]];
    const fieldsOk = fields.every(([data, dv]) => mod10(data) === Number(dv));
    const barcode = digits.slice(0, 4) + digits[32] + digits.slice(33, 47) + digits.slice(4, 9) + digits.slice(10, 20) + digits.slice(21, 31);
    const result = bank(barcode, today);
    return { ...result, ok: result.ok && fieldsOk };
  }
  if (digits.length === 48 && digits[0] === "8") {
    const blocks = [0, 1, 2, 3].map((i) => digits.slice(i * 12, i * 12 + 12));
    const barcode = blocks.map((block) => block.slice(0, 11)).join("");
    const useMod10 = barcode[2] === "6" || barcode[2] === "7";
    const blocksOk = blocks.every((block) => utilityDigit(block.slice(0, 11), useMod10) === Number(block[11]));
    const result = utility(barcode);
    return { ...result, ok: result.ok && blocksOk };
  }
  return null;
}

/** The digits grouped as printed on the boleto, for reading and copying. */
export function formatBoleto(digits) {
  if (digits.length === 47) {
    return `${digits.slice(0, 5)}.${digits.slice(5, 10)} ${digits.slice(10, 15)}.${digits.slice(15, 21)} ${digits.slice(21, 26)}.${digits.slice(26, 32)} ${digits[32]} ${digits.slice(33)}`;
  }
  if (digits.length === 48) return [0, 1, 2, 3].map((i) => `${digits.slice(i * 12, i * 12 + 11)}-${digits[i * 12 + 11]}`).join(" ");
  return digits;
}
