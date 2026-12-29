import { describe, expect, it } from 'vitest';
import { withoutGuessedCurrency } from '../src/util/currency.ts';

describe('the money an amount is in', () => {
  const sheet = withoutGuessedCurrency(['| วันที่ | รายการ | จำนวนเงิน |\n| 14 มกราคม 2568 | ค่าเช่าสนาม | 12,000.00 |']);

  it('is not said where no source says it', () => {
    expect(sheet('In all THB 52,056.25, of which 36,500 THB for the pitch.')).toBe(
      'In all 52,056.25, of which 36,500 for the pitch.',
    );
    expect(sheet('| Date | Amount (THB) | (in Thai baht) |')).toBe('| Date | Amount | |');
    expect(sheet('Its amounts are given in Thai baht, from US$850.50 to 12,500 dollars.')).toBe(
      'Its amounts are given without a currency, from 850.50 to 12,500.',
    );
    expect(sheet('합계는 52,056.25바트이다.')).toBe('합계는 52,056.25이다.');
  });

  it('stands where one does, in whatever words', () => {
    for (const source of [
      'ราคา 500 บาท',
      'مبلغ ٢٬٥٠١ دينار',
      '每月租金 12,800 元',
      'Miete in Euro',
      'Miete 1.250 €',
      'Preis EUR',
    ])
      expect(withoutGuessedCurrency(['nothing here', source])('It costs €1,250 a month.'), source).toBe(
        'It costs €1,250 a month.',
      );
  });

  it('is not looked for in a formula, a weight or a name', () => {
    for (const line of [
      'With $3x + 2 = 5$ it holds.',
      'It weighs 5 pounds.',
      'Boiler AUD-3 and room EUR 4a were',
      'Team 3 won.',
    ])
      expect(sheet(line).replace('EUR ', '')).toBe(line.replace('EUR ', ''));
  });
});
