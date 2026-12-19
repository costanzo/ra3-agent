import type { Faction } from '../feed';
import squadNamePools from './squad-name-pools.json';
import unitNamePools from './unit-name-pools.json';

export const unitNames: Record<Faction, readonly (readonly [string, string])[]> = {
  allies: Object.entries(unitNamePools.allies),
  soviet: Object.entries(unitNamePools.soviet),
  japan: Object.entries(unitNamePools.japan),
};

export const squadNames: Record<Faction, readonly string[]> = squadNamePools;
const chineseDigits = '零一二三四五六七八九';
const variants: Record<string, string> = { 两: '二', 幺: '一', 〇: '零' };
const units: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

export function spokenNumber(number: number): string {
  if (number < 10) return chineseDigits[number];
  if (number < 100) {
    const tens = Math.floor(number / 10);
    return (tens === 1 ? '' : chineseDigits[tens]) + '十' + (number % 10 ? chineseDigits[number % 10] : '');
  }
  return String(number);
}

export function normalizeCallsign(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, '')
    .replace(/([零〇一幺二两三四五六七八九十百千]+)(队|号)$/u, (_, suffix: string, kind: string) => {
      const digits = [...suffix].map(character => variants[character] ?? character);
      if (!digits.some(character => character in units)) {
        return digits.map(character => chineseDigits.indexOf(character)).join('') + kind;
      }
      let total = 0;
      let digit: number | undefined;
      for (const character of digits) {
        if (character in units) {
          total += (digit ?? 1) * units[character];
          digit = undefined;
        } else digit = chineseDigits.indexOf(character);
      }
      return String(total + (digit ?? 0)) + kind;
    });
}
