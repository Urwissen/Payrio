import { gtinCheckDigit } from "./barcode.js";

/**
 * Barcode rendering for shelf and product labels: EAN-13 / EAN-8 and Code 128 as SVG,
 * so labels can be printed from any browser or label printer driver.
 */

const EAN_L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const EAN_G = ["0100111", "0110011", "0011011", "0100001", "0011101", "0111001", "0000101", "0010001", "0001001", "0010111"];
const EAN_R = ["1110010", "1100110", "1101100", "1000010", "1011100", "1001110", "1010000", "1000100", "1001000", "1110100"];
const EAN_PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** Module pattern ("1" = bar) of an EAN-13 code; a 12 digit input gets its check digit added. */
export function ean13Pattern(code: string): { digits: string; bits: string } {
  if (!/^\d{12,13}$/.test(code)) throw new Error("EAN-13 needs 12 or 13 digits");
  const digits = code.length === 12 ? code + gtinCheckDigit(code) : code;
  if (Number(digits[12]) !== gtinCheckDigit(digits.slice(0, 12))) throw new Error("Invalid EAN-13 check digit");
  const parity = EAN_PARITY[Number(digits[0])];
  let bits = "101";
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === "L" ? EAN_L : EAN_G)[Number(digits[i])];
  bits += "01010";
  for (let i = 7; i <= 12; i++) bits += EAN_R[Number(digits[i])];
  bits += "101";
  return { digits, bits };
}

/** Module pattern of an EAN-8 code. */
export function ean8Pattern(code: string): { digits: string; bits: string } {
  if (!/^\d{7,8}$/.test(code)) throw new Error("EAN-8 needs 7 or 8 digits");
  const digits = code.length === 7 ? code + gtinCheckDigit(code) : code;
  let bits = "101";
  for (let i = 0; i < 4; i++) bits += EAN_L[Number(digits[i])];
  bits += "01010";
  for (let i = 4; i < 8; i++) bits += EAN_R[Number(digits[i])];
  return { digits, bits: bits + "101" };
}

// Code 128 bar/space widths for values 0..106 (106 = stop, 7 elements incl. final bar)
const C128 = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222",
  "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321",
  "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313", "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121",
  "313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111", "314111", "221411", "431111", "111224",
  "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141", "214121", "412121", "111143", "111341", "131141", "114113",
  "114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

/** Code 128 (subset B, with subset C for even digit runs) as a module pattern. */
export function code128Pattern(text: string): string {
  if (!text || [...text].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) > 126)) throw new Error("Code 128 supports printable ASCII only");
  const values: number[] = [];
  const allDigits = /^\d+$/.test(text) && text.length % 2 === 0 && text.length >= 4;
  if (allDigits) {
    values.push(105); // start C
    for (let i = 0; i < text.length; i += 2) values.push(Number(text.slice(i, i + 2)));
  } else {
    values.push(104); // start B
    for (const c of text) values.push(c.charCodeAt(0) - 32);
  }
  const checksum = values.reduce((s, v, i) => s + v * (i === 0 ? 1 : i), 0) % 103;
  values.push(checksum, 106);
  let bits = "";
  for (const v of values) {
    const widths = C128[v];
    for (let i = 0; i < widths.length; i++) bits += (i % 2 === 0 ? "1" : "0").repeat(Number(widths[i]));
  }
  return bits;
}

export interface BarcodeSvgOptions {
  moduleWidth?: number;
  height?: number;
  showText?: boolean;
  fontSize?: number;
}

/** Renders a barcode as SVG. EAN is used for valid 8/12/13 digit numbers, Code 128 otherwise. */
export function barcodeSvg(value: string, opts: BarcodeSvgOptions = {}): string {
  const mw = opts.moduleWidth ?? 2;
  const h = opts.height ?? 60;
  const fontSize = opts.fontSize ?? 12;
  let bits: string;
  let text = value;
  if (/^\d{12,13}$/.test(value)) ({ bits, digits: text } = ean13Pattern(value));
  else if (/^\d{7,8}$/.test(value)) ({ bits, digits: text } = ean8Pattern(value));
  else bits = code128Pattern(value);
  const quiet = 10 * mw;
  const width = bits.length * mw + quiet * 2;
  const textHeight = opts.showText === false ? 0 : fontSize + 4;
  let rects = "";
  for (let i = 0; i < bits.length; ) {
    if (bits[i] === "1") {
      let j = i;
      while (bits[j] === "1") j++;
      rects += `<rect x="${quiet + i * mw}" y="0" width="${(j - i) * mw}" height="${h}"/>`;
      i = j;
    } else i++;
  }
  const label = opts.showText === false ? "" : `<text x="${width / 2}" y="${h + fontSize + 2}" font-family="monospace" font-size="${fontSize}" text-anchor="middle">${escapeXml(text)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h + textHeight}" viewBox="0 0 ${width} ${h + textHeight}"><rect width="100%" height="100%" fill="#fff"/><g fill="#000">${rects}</g>${label}</svg>`;
}

export const escapeXml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
