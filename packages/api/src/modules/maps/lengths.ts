// No server dependencies: the editor's scale tool and size fields read lengths this way (spec 0007, AC-7).

const NUMBER = String.raw`(\d+(?:\.\d+)?|\.\d+)`;
const FEET_ONLY = new RegExp(`^${NUMBER}$`);
const FEET_AND_INCHES = new RegExp(`^${NUMBER}\\s*'\\s*(?:${NUMBER}\\s*(?:"|''))?$`);
const INCHES_ONLY = new RegExp(`^${NUMBER}\\s*(?:"|'')$`);

/**
 * A length as admins type it, in feet: `40`, `40.5`, `40'6"`, `40' 0"`, `40'`, or `6"`. Curly quotes
 * and primes count too. Null when it does not read as a positive length, or the inches reach 12.
 */
export function parseFeet(text: string): number | null {
  const value = text.trim().replace(/[‘’′]/g, "'").replace(/[“”″]/g, '"');
  let feet: number | null = null;
  let match = FEET_ONLY.exec(value);
  if (match) {
    feet = Number(match[1]);
  } else if ((match = FEET_AND_INCHES.exec(value))) {
    const inches = match[2] === undefined ? 0 : Number(match[2]);
    if (inches >= 12) return null;
    feet = Number(match[1]) + inches / 12;
  } else if ((match = INCHES_ONLY.exec(value))) {
    feet = Number(match[1]) / 12;
  }
  return feet !== null && Number.isFinite(feet) && feet > 0 ? feet : null;
}

/** A length for an input: `40`, or `40'6"` when the fraction is whole inches, else feet to 2 decimals. */
export function formatFeet(feet: number): string {
  const whole = Math.floor(feet + 1e-9);
  const inches = Math.round((feet - whole) * 12 * 100) / 100;
  if (inches === 0) return String(whole);
  if (Number.isInteger(inches) && inches < 12) return `${whole}'${inches}"`;
  return String(Math.round(feet * 100) / 100);
}
