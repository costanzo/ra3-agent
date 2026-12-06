import type { Faction } from '../feed';

export const unitNames = {
  allies: [
    ['杰克', 'Jack'], ['米勒', 'Miller'], ['丹尼尔', 'Daniel'], ['奥利弗', 'Oliver'],
    ['泰勒', 'Taylor'], ['凯文', 'Kevin'], ['诺亚', 'Noah'], ['格蕾丝', 'Grace'],
    ['奥斯卡', 'Oscar'], ['哈珀', 'Harper'], ['罗根', 'Logan'], ['塞琳娜', 'Selena'],
    ['威廉', 'William'], ['汉娜', 'Hannah'], ['伊森', 'Ethan'], ['迪伦', 'Dylan'],
  ],
  soviet: [
    ['伊万', 'Ivan'], ['鲍里斯', 'Boris'], ['德米特里', 'Dmitri'], ['谢尔盖', 'Sergei'],
    ['阿列克谢', 'Alexei'], ['安娜', 'Anna'], ['瓦西里', 'Vasili'], ['叶莲娜', 'Elena'],
    ['彼得', 'Pyotr'], ['格里戈里', 'Grigori'], ['索菲娅', 'Sofia'], ['玛丽娜', 'Marina'],
    ['尼古拉', 'Nikolai'], ['奥列格', 'Oleg'], ['娜佳', 'Nadya'], ['塔季扬娜', 'Tatyana'],
  ],
  japan: [
    ['健太', 'Kenta'], ['直树', 'Naoki'], ['拓海', 'Takumi'], ['春香', 'Haruka'],
    ['悠斗', 'Yuto'], ['隆司', 'Takashi'], ['美咲', 'Misaki'], ['彩香', 'Ayaka'],
    ['浩一', 'Koichi'], ['梨花', 'Rika'], ['智也', 'Tomoya'], ['沙织', 'Saori'],
    ['慎吾', 'Shingo'], ['麻衣', 'Mai'], ['慧子', 'Keiko'], ['亮介', 'Ryosuke'],
  ],
} as const satisfies Record<Faction, readonly (readonly [string, string])[]>;

export const squadNames: Record<Faction, string> = { allies: '鹰眼', soviet: '雪熊', japan: '白鹤' };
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
  return name.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '')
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
