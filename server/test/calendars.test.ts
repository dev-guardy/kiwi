import { describe, expect, it } from 'vitest';
import { missingFigures } from '../src/compile/numbers.ts';
import { valuesIn } from '../src/search/values.ts';
import { wholeTables } from '../src/tables/whole.ts';
import { inCommonYears, yearsElsewhere, yearsOfName } from '../src/util/months.ts';

const missing = (line: string, source: string) => missingFigures(line, [{ id: 's', document_id: 'd', text: source }]);
const tableOf = (text: string) =>
  wholeTables([{ segment_id: 's', document_id: 'd', label: 'Sheet', path: [], page: 1, text } as never])[0]!;

describe('days as other countries write them', () => {
  it('are found by the day they are', () => {
    for (const [said, day] of [
      ['令和7年4月14日に開催', '2025-04-14'],
      ['本館は平成七年七月七日に開館した', '1995-07-07'],
      ['应于二〇二五年六月一日前付清', '2025-06-01'],
      ['2025年4月14日(月)', '2025-04-14'],
      ['民國114年3月5日', '2025-03-05'],
      ['เมื่อวันที่ 20 กันยายน พ.ศ. 2545', '2002-09-20'],
      ['7 ตุลาคม 2546', '2003-10-07'],
      ['اعتباراً من ١٥ مارس ٢٠٢٥', '2025-03-15'],
      ['נפתח ב-19 באוגוסט 2011', '2011-08-19'],
      ['Ngày 20 tháng 9 năm 2002', '2002-09-20'],
      ['2025. március 15.', '2025-03-15'],
      ['do 15 marca 2025 r.', '2025-03-15'],
      ['단기 4281년 8월 15일', '1948-08-15'],
      ['改訂 R7.4.14 のもの', '2025-04-14'],
    ] as const)
      expect(valuesIn(said), said).toContain(day);
  });

  it('have their years told beside them, each once', () => {
    expect(yearsElsewhere('14 มกราคม 2568, 20 มกราคม 2568 และ พ.ศ. 2545')).toEqual(['2545 = 2002', '2568 = 2025']);
    expect(yearsElsewhere('令和7年4月14日と平成十年')).toEqual(['令和7年 = 2025', '平成十年 = 1998']);
    expect(yearsElsewhere('令和７年４月１４日')).toEqual(['令和7年 = 2025']);
    expect(yearsElsewhere('단기 4281년 8월 15일')).toEqual(['단기 4281년 = 1948']);
    expect(yearsElsewhere('2025年4月14日, 14 January 2025, 二〇二五年')).toEqual([]);
    expect(yearsOfName('Club expenses 2568', 'ค่าใช้จ่าย 2568')).toBe('Club expenses 2025');
    expect(yearsOfName('Order 2568', 'Заказ 2568')).toBe('Order 2568');
  });

  it('are read where they stand and nowhere else', () => {
    for (const said of [
      '三年間で二十年に一度',
      '千葉県 第三条',
      'requirement R1.2.3',
      'the 2016-2018 plan',
      '十万石の城',
    ])
      expect(inCommonYears(said)).toBe(said);
    // A financial year is not the year of a day named after it.
    expect(valuesIn('2025年度 6月1日')).toEqual(['--06-01']);
  });

  it('find the hour and the telephone number with them', () => {
    expect(valuesIn('午後3時半に開始')).toContain('15:30');
    expect(valuesIn('下午3点开会')).toContain('15:00');
    expect(valuesIn('8時間の作業')).toEqual([]);
    expect(valuesIn('Tel. +44 20 7946 0958')).toContain('tel:442079460958');
    expect(valuesIn('call (555) 010-2030')).toContain('tel:5550102030');
    expect(valuesIn('Tél. 01 42 68 53 00')).toContain('tel:0142685300');
  });
});

describe('sums counted by ten thousands', () => {
  it('are the same sums in a page that counts by thousands', () => {
    expect(missing('It approved 120,000 yen.', '１２万円を承認した。')).toEqual([]);
    expect(missing('It approved 123,000 yen.', '承認額は12万3,000円')).toEqual([]);
    expect(missing('It cost about 500 billion yen.', '総工費は約5000億円である。')).toEqual([]);
    expect(missing('It cost 126.9 billion yuan.', '总投资1269亿元。')).toEqual([]);
    expect(missing('The contract is worth 36,000 yuan.', '合同金额为人民币叁万陆仟元整')).toEqual([]);
    expect(missing('A plot of 25 million rupees.', 'a plot of Rs 2.5 crore')).toEqual([]);
    expect(missing('It approved 130,000 yen.', '１２万円を承認した。')).toEqual(['130000']);
    expect(missing('The rent is 1,350.50 dirhams.', 'قيمة الإيجار ١٬٢٥٠٫٥٠ درهم')).toEqual(['1350.50']);
  });
});

describe('a table in another language', () => {
  it('has its days, its amounts and its totals read, and no total counted with what it adds up', () => {
    for (const [text, column, rows] of [
      [
        '| 日付 | 部署 | 金額 |\n| R7.4.14 | 総務のほう | 12,000円 |\n| 令和7年6月1日 | 営業 | 4,500円 |\n| 合計 | | 16,500円 |',
        '円',
        2,
      ],
      [
        '| 日期 | 部门 | 金额 |\n| 2025年4月14日 | 总务 | 12,000元 |\n| 2025年6月1日(日) | 营业 | 4,500元 |\n| 总计 | | 16,500元 |',
        '元',
        2,
      ],
      [
        '| Datum | Stelle | Betrag |\n| 14. April 2025 | Büro | 12.000,00 € |\n| 1. Juni 2025 | Lager | 4.500,00 € |\n| Gesamt | | 16.500,00 € |',
        '€',
        2,
      ],
      [
        '| วันที่ | รายการ | จำนวนเงิน |\n| 14 เมษายน 2568 | ค่าเช่า | 12,000 บาท |\n| 1 มิถุนายน 2568 | ค่าไฟ | 4,500 บาท |\n| รวมทั้งสิ้น | | 16,500 บาท |',
        'บาท',
        2,
      ],
    ] as const) {
      const t = tableOf(text);
      expect(t.columns.map((c) => c.type)).toEqual(['date', 'text', 'number']);
      expect(t.columns[2]!.unit).toBe(column);
      expect([t.rows.length, t.totals.length]).toEqual([rows, 1]);
      expect(t.rows.map((r) => r[0])).toEqual(['2025-04-14', '2025-06-01']);
      expect(t.rows.map((r) => r[2])).toEqual([12000, 4500]);
    }
  });

  it('leaves out a line that adds up some of the others, whatever the language calls it', () => {
    for (const total of [
      'Sous-total',
      'Zwischensumme',
      'Total general',
      'Итого',
      'Razem',
      'Toplam',
      '小計',
      '合计',
      'المجموع',
      'סה"כ',
      'Totale',
    ])
      expect(tableOf(`| A | B |\n| x | 10 |\n| y | 20 |\n| ${total} | 30 |`).rows.length, total).toBe(2);
    // A name with such a word in it is an entry.
    expect(tableOf('| A | B |\n| Totalenergie | 10 |\n| Sumatra | 20 |\n| 計画課 | 30 |').rows.length).toBe(3);
  });

  it('takes the number of a requirement for no day', () => {
    expect(tableOf('| Req | Text |\n| R1.2.3 | opens |\n| R1.2.4 | closes |').columns[0]!.type).toBe('text');
  });
});

describe('figures a source says in its own way', () => {
  it('are the shares of a law or a contract, in per cent', () => {
    for (const [line, source] of [
      ['0.05% a day', '每逾期一日，应按逾期金额的万分之五支付违约金'],
      ['4.5%', '每年递增百分之四点五'],
      ['0.5%', '1천분의 5를 넘지 못한다'],
      ['0.03%', '1만분의 3'],
      ['50%', '100分の50'],
      ['35%', '3割5分'],
    ] as const)
      expect(missing(line, source), source).toEqual([]);
    expect(missing('0.5% a day', '万分之五')).toEqual(['0.5']);
  });

  it('are days a contract counts in words', () => {
    for (const [line, source] of [
      ['30 days', 'в течение тридцати календарных дней'],
      ['90 days', 'قبل تسعين يوماً من انتهائه'],
      ['30 days', 'otuz gün içinde'],
      ['60 days', 'entro sessanta giorni dalla data del contratto per il locatore'],
      ['45 days', 'no prazo de quarenta e cinco dias, para o que não'],
      ['30 days', 'binnen dertig dagen na de datum van het contract'],
    ] as const)
      expect(missing(line, source), source).toEqual([]);
    expect(missing('100 people', 'yüz ifadesi')).toEqual(['100']);
  });

  it('are a telephone number however it is set apart', () => {
    expect(missing('Ring +47 555 01 001.', 'TEL:+4755501001')).toEqual([]);
    expect(missing('Ring +47 555 01 003.', 'TEL:+4755501001')).not.toEqual([]);
  });
});
