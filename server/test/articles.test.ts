/** Laws and house rules in other languages than Korean, cut by article (segment/articles.ts). Every rule here is made up. */
import { describe, expect, it } from 'vitest';
import type { Line, ParsedFile } from '../src/parse/types.ts';
import { articleName, byArticles } from '../src/segment/articles.ts';
import { hanNumber, hanSaid } from '../src/segment/han.ts';
import { type Headed, partAmong, partRefs } from '../src/segment/part-refs.ts';
import { segmentFile } from '../src/segment/segmenter.ts';

const file = (text: string): ParsedFile =>
  ({
    format: 'docx',
    lines: text
      .trim()
      .split('\n')
      .map((t): Line => ({ text: t.trim() })),
    warnings: [],
  }) as unknown as ParsedFile;
const cut = (text: string) => segmentFile(file(text)).segments.map((s) => [s.label, s.path.join(' > ')]);
const articles = (text: string) => byArticles(file(text).lines)?.filter((l) => l.clause).length ?? 0;

const JAPANESE = `
灯台備品貸出規程
目次
第一章 総則（第一条・第二条）
第二章 貸出（第三条―第四条の二）
附則
第一章 総則
（目的）
第一条 この規程は、灯台で用いる備品を職員に貸し出す手続を定め、その適正な管理に資することを目的とする。
（定義）
第二条 この規程において「備品」とは、ランプ、油差し及び予備の芯をいい、消耗品を含まないものとする。
第二章 貸出
（申請）
第三条 備品を借りようとする者は、前日までに管理者に申請書を提出し、その承認を受けなければならない。
２ 管理者は、第一条の目的に照らして支障がないと認めるときは、これを承認するものとする。
（返却）
第四条 借りた者は、第三条第一項の承認を受けた日から十日以内に、当該備品を返却しなければならない。
（延長）
第四条の二 前条の期間は、管理者が必要と認めるときは、五日を限度として延長することができるものとする。
附 則
この規程は、公布の日から施行する。
`;
const CHINESE = `
码头工具借用办法
第一章 总则
第一条 为了规范码头工具的借用和归还，保障作业安全，根据本单位的实际情况，制定本办法。
第二条 本办法所称工具，是指吊钩、缆绳、手推车以及其他由仓库统一保管的器具，不包括个人自备的物品。
第二章 借用
第三条 借用工具应当提前一日向仓库提出申请，经值班人员核对库存并登记后方可领取。
第四条 借用期限不得超过七日。确需延长的，应当依照本办法第三条的规定重新办理申请手续。
第五条 工具损坏或者遗失的，借用人应当在二日内书面报告仓库，并按照原价的一半予以赔偿。
附则
第六条 本办法自发布之日起施行。
`;
const SPANISH = `
Reglamento de préstamo de faroles
ÍNDICE
TÍTULO I. Disposiciones generales . . . . . . . . . 1
Artículo 1. Objeto . . . . . . . . . . . . . . . . 1
Artículo 2. Definiciones . . . . . . . . . . . . . 1
TÍTULO II. Préstamo . . . . . . . . . . . . . . . . 2
Artículo 3. Solicitud . . . . . . . . . . . . . . . 2
Artículo 4. Devolución . . . . . . . . . . . . . . 2
Disposición final única. Entrada en vigor . . . . . 3
TÍTULO I
Disposiciones generales
Artículo 1. Objeto.
El presente reglamento regula el préstamo de los faroles del puerto a las personas que trabajan en él, así como su devolución y su reparación.
Artículo 2. Definiciones.
A los efectos de este reglamento se entiende por farol toda lámpara portátil del almacén, con su mecha y su depósito de aceite.
TÍTULO II
Préstamo
Artículo 3. Solicitud.
La persona interesada presentará la solicitud con un día de antelación, conforme al artículo 2 y al artículo 14 del Reglamento de almacenes.
Artículo 4. Devolución.
El farol se devolverá en el plazo de diez días contados desde el préstamo previsto en el artículo 3.1 de este reglamento.
Disposición final única. Entrada en vigor.
Este reglamento entrará en vigor el día siguiente al de su publicación en el tablón del puerto.
`;
const GERMAN = `
Ausleihordnung für Hafenlaternen
Abschnitt 1
Allgemeines
§ 1 Zweck
Diese Ordnung regelt die Ausleihe der Laternen des Hafens an die dort Beschäftigten sowie deren Rückgabe und Pflege.
§ 2 Begriffe
Laterne im Sinne dieser Ordnung ist jede tragbare Lampe des Lagers einschließlich des Dochts und des Ölbehälters.
Abschnitt 2
Ausleihe
§ 3 Antrag
Wer eine Laterne ausleihen will, stellt spätestens am Vortag einen Antrag beim Lager; § 2 Absatz 1 gilt entsprechend.
§ 3a Verlängerung
Die Frist nach § 4 kann auf Antrag einmal um fünf Tage verlängert werden, wenn der Betrieb des Hafens es erlaubt.
§ 4 Rückgabe
Die Laterne ist binnen zehn Tagen zurückzugeben; für Schäden gilt § 7 Abs. 2 HafO und Artikel 3 der Lagerordnung.
`;

describe('a rule in another language', () => {
  it('is cut by its articles, each under its chapter and by its name', () => {
    expect(cut(JAPANESE).slice(-6)).toEqual([
      ['第一条（目的）', '第一章 総則'],
      ['第二条（定義）', '第一章 総則'],
      ['第三条（申請）', '第二章 貸出'],
      ['第四条（返却）', '第二章 貸出'],
      ['第四条の二（延長）', '第二章 貸出'],
      ['附 則', ''],
    ]);
    expect(cut(SPANISH).slice(-5)).toEqual([
      ['Artículo 1. Objeto', 'TÍTULO I Disposiciones generales'],
      ['Artículo 2. Definiciones', 'TÍTULO I Disposiciones generales'],
      ['Artículo 3. Solicitud', 'TÍTULO II Préstamo'],
      ['Artículo 4. Devolución', 'TÍTULO II Préstamo'],
      ['Disposición final única. Entrada en vigor.', ''],
    ]);
    expect(cut(GERMAN).slice(-5)).toEqual([
      ['§ 1 Zweck', 'Abschnitt 1 Allgemeines'],
      ['§ 2 Begriffe', 'Abschnitt 1 Allgemeines'],
      ['§ 3 Antrag', 'Abschnitt 2 Ausleihe'],
      ['§ 3a Verlängerung', 'Abschnitt 2 Ausleihe'],
      ['§ 4 Rückgabe', 'Abschnitt 2 Ausleihe'],
    ]);
  });

  it('names an article that has no name by how it begins', () => {
    const names = cut(CHINESE).map(([label]) => label!);
    expect(names.filter((n) => /^第.条/.test(n))).toHaveLength(6);
    expect(names.find((n) => n.startsWith('第三条'))).toMatch(/^第三条 借用工具应当提前一日.*…$/);
    expect(articleName('Artículo 7. Quien pierda un farol lo comunicará en dos días. El almacén lo repondrá.')).toBe(
      'Artículo 7. Quien pierda un farol lo comunicará en dos días',
    );
  });

  it('takes the name from the line under a number that stands alone', () => {
    const text = `
Article 1
Subject matter
This agreement lays down how the lamps of the harbour are lent to those who work there and how they are to be returned.
Article 2
Definitions
In this agreement a lamp is any portable light of the store together with its wick and with the vessel its oil is kept in.
Article 3
Requests
Whoever wants a lamp asks the store for it a day ahead, and the store answers before the end of the day it was asked on.
Article 4
Return
A lamp is brought back within ten days, and whoever breaks one says so to the store within two days of its being broken.
`;
    expect(cut(text).map((s) => s[0])).toEqual([
      'Article 1 Subject matter',
      'Article 2 Definitions',
      'Article 3 Requests',
      'Article 4 Return',
    ]);
  });

  it('is told from a text that speaks of the articles of another', () => {
    expect(
      articles(`
Comentario sobre los faroles
Artículo 9 y siguientes regulan la devolución, y la práctica del puerto ha sido siempre la de conceder unos días más.
Artículo 3. Solicitud, en la redacción de aquel año, pedía dos días de antelación, lo que nadie cumplía en el almacén.
Artículo 7. Pérdida, por el contrario, se ha aplicado sin excepciones desde que se compraron los faroles nuevos.
Artículo 2. Definiciones, no ha planteado dudas, salvo la de si un farol sin mecha sigue siendo un farol del almacén.
`),
    ).toBe(0);
    // A list of names is contents, whatever stands after it.
    expect(articles('§ 1 Zweck\n§ 2 Begriffe\n§ 3 Antrag\n§ 4 Rückgabe\n§ 5 Schluss')).toBe(0);
  });

  it('does not take for its own the articles its supplements quote', () => {
    const rule = Array.from(
      { length: 12 },
      (_, i) =>
        `Artículo ${i + 1}. Regla ${'abcdefghijkl'[i]}.\nLos faroles del puerto se prestan, se devuelven y se reparan en el almacén conforme a lo que aquí se dice.`,
    ).join('\n');
    const labels = cut(`${rule}
Disposición adicional primera. Faroles antiguos.
Los faroles comprados antes de este reglamento se rigen por él en lo que toca a su devolución y a su reparación.
Disposición final única. Modificación del Reglamento de almacenes.
Se añade un nuevo artículo con la siguiente redacción, que entrará en vigor con este reglamento y en los mismos plazos:
Artículo 105 bis. Los faroles del almacén se cuentan una vez al año, y de la cuenta se da noticia en el tablón del puerto.`);
    expect(labels.slice(-2)).toEqual([
      ['Disposición adicional primera. Faroles antiguos.', ''],
      ['Disposición final única. Modificación del Reglamento de almacenes.', ''],
    ]);
  });
});

describe('numbers in Chinese characters', () => {
  it('are read and written as either language does', () => {
    for (const [said, n] of [
      ['二十七', 27],
      ['百二十三', 123],
      ['一百零三', 103],
      ['千二百', 1200],
      ['２７', 27],
      ['一二三', 123],
    ] as const)
      expect(hanNumber(said), said).toBe(n);
    expect(hanSaid(103)).toEqual(['百三', '一百零三']);
    expect(hanSaid(10)).toEqual(['十']);
  });
});

describe('what such a rule refers to', () => {
  const at = (text: string) => {
    const segments = segmentFile(file(text)).segments as Headed[];
    return (label: string) => {
      const from = segments.find((s) => s.label.startsWith(label)) as Headed & { text: string };
      return partRefs(from.text)
        .filter((r) => !r.of)
        .map((r) => partAmong(r, segments, from)?.label)
        .filter((l) => l && l !== from.label);
    };
  };

  it('is found among its articles', () => {
    expect(at(JAPANESE)('第三条')).toEqual(['第一条（目的）']);
    expect(at(JAPANESE)('第四条（')).toEqual(['第三条（申請）']);
    expect(at(CHINESE)('第四条')[0]).toMatch(/^第三条/);
    expect(at(GERMAN)('§ 3 ')).toEqual(['§ 2 Begriffe']);
    expect(at(GERMAN)('§ 3a')).toEqual(['§ 4 Rückgabe']);
  });

  it('is not looked for here where it is another’s', () => {
    expect(at(SPANISH)('Artículo 3')).toEqual(['Artículo 2. Definiciones']);
    expect(at(SPANISH)('Artículo 4')).toEqual(['Artículo 3. Solicitud']);
    expect(at(GERMAN)('§ 4')).toEqual([]);
    const read = (text: string) => partRefs(text).map((r) => [r.place, r.of?.printed ?? 'own']);
    expect(read('conforme a su artículo 40.7 y al artículo 6.1.f) del Reglamento')).toEqual([]);
    expect(read('gemäß Artikel 14 Absatz 1, 2 und 4 der Lagerordnung')).toEqual([]);
    expect(read('港湾管理法第二条、同法第五条、附則第三条及び第九条')).toEqual([['Article 2', '港湾管理法']]);
    expect(read('依照《码头管理条例》第十二条的规定，适用本办法第三条至第五条')).toEqual([
      ['Article 12', '码头管理条例'],
      ['Article 3', 'own'],
      ['Article 4', 'own'],
      ['Article 5', 'own'],
    ]);
  });

  it('is no “§” of a law where it is said of an article', () => {
    const law = segmentFile(file(GERMAN)).segments as Headed[];
    expect(partAmong({ place: 'Article 3' }, law)).toBeUndefined();
    expect(partAmong({ place: 'Section 3' }, law)?.label).toBe('§ 3 Antrag');
  });
});
