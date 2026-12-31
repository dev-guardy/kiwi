// Markdown read as its writer meant it (web/src/as-meant.ts).
import { describe, expect, it } from 'vitest';
import { addressIn, boldClosed, type Mdast, remarkAsMeant } from '../../web/src/as-meant.ts';
import { addressIn as addressInServed, bodyHtml } from '../src/api/seo.ts';

const text = (value: string): Mdast => ({ type: 'text', value });
const line = (...children: Mdast[]): Mdast[] => {
  const p: Mdast = { type: 'paragraph', children };
  remarkAsMeant.call({ data: () => ({}) })(p);
  return p.children!;
};

describe('bold words before a particle', () => {
  it('are bold where Markdown leaves the asterisks', () => {
    expect(line(text('이 일은 **관장(직무대리 포함)**에게 맡긴다'))).toEqual([
      text('이 일은 '),
      { type: 'strong', children: [text('관장(직무대리 포함)')] },
      text('에게 맡긴다'),
    ]);
  });

  it('are bold with a link among them', () => {
    const link: Mdast = { type: 'link', children: [text('열람 규정')] };
    expect(line(text('**'), link, text('(별표)**은'))).toEqual([
      { type: 'strong', children: [link, text('(별표)')] },
      text('은'),
    ]);
  });

  it('leave a note mark and one without its other as they are', () => {
    expect(line(text('** 별도 표시가 없으면 원'))).toEqual([text('** 별도 표시가 없으면 원')]);
    expect(line(text('2**10과 같다'))).toEqual([text('2**10과 같다')]);
  });
});

describe('a line break in a cell', () => {
  it('is one, and no other HTML is read', () => {
    expect(line(text('가<br>나<br/>'))).toEqual([text('가'), { type: 'break' }, text('나'), { type: 'break' }]);
    expect(line(text('<b>가</b>'))).toEqual([text('<b>가</b>')]);
  });

  it('is asked of the text itself: Markdown is told to read no HTML', () => {
    const data: { micromarkExtensions?: unknown[] } = {};
    remarkAsMeant.call({ data: () => data });
    expect(data.micromarkExtensions).toEqual([{ disable: { null: ['htmlFlow', 'htmlText'] } }]);
  });

  it('is one in the page the server writes', () => {
    const html = bodyHtml('| 구분 | 할 일 |\n|---|---|\n| 서고 | - 점검<br>- 기록<script>x</script> |');
    expect(html).toContain('- 점검<br>- 기록&lt;script&gt;');
  });
});

describe('an address typed in a line', () => {
  const runs = [
    ['http://example.org)에', 'http://example.org'],
    ['www.example.org)이다.', 'www.example.org'],
    ['https://example.org에서', 'https://example.org'],
    ['https://example.org/w/별관_(본관)', 'https://example.org/w/별관_(본관)'],
    ['https://example.org/a?b=1,', 'https://example.org/a?b=1'],
    ['https://example.org/a”라고', 'https://example.org/a'],
    ['https://example.org:8080/x', 'https://example.org:8080/x'],
  ] as const;

  it('ends where the words around it go on, in the app and in the page the server writes', () => {
    for (const [run, address] of runs) {
      expect(addressIn(run)).toBe(address);
      expect(addressInServed(run)).toBe(address);
    }
  });

  it('is a link to that address and no further', () => {
    const link = (url: string, shown: string): Mdast => ({ type: 'link', url, children: [text(shown)] });
    expect(line(text('누리집('), link('http://www.example.org)에', 'www.example.org)에'), text(' 있다'))).toEqual([
      text('누리집('),
      link('http://www.example.org', 'www.example.org'),
      text(')에 있다'),
    ]);
    const written = link('https://example.org/a)', '누리집');
    expect(line(written)).toEqual([written]);
    expect(bodyHtml('누리집(www.example.org)에 있다.').replace(/<\/?span[^>]*>/g, '')).toBe(
      '<p>누리집(<a href="http://www.example.org" target="_blank" rel="noreferrer noopener">www.example.org</a>)에 있다.</p>',
    );
    expect(bodyHtml('www.에 이어 적는다.')).toBe('<p>www.에 이어 적는다.</p>');
  });
});

describe('a list to be ticked off', () => {
  it('is drawn with its boxes', () => {
    expect(bodyHtml('- [ ] 서식을 붙였다\n- [x] 기한을 지켰다')).toBe(
      [
        '<ul class="contains-task-list">',
        '<li class="task-list-item"><input type="checkbox" disabled=""> 서식을 붙였다</li>',
        '<li class="task-list-item"><input type="checkbox" disabled="" checked=""> 기한을 지켰다</li>',
        '</ul>',
      ].join('\n'),
    );
  });
});

describe('a line of a comment', () => {
  it('has its bold words closed', () => {
    expect(boldClosed('**1. 기준은 규정에 없어요')).toBe('**1. 기준은 규정에 없어요**');
    expect(boldClosed('**날이 다를 수 있다는 점**이에요.**')).toBe('**날이 다를 수 있다는 점**이에요.');
    expect(boldClosed('**관장**이 정한다')).toBe('**관장**이 정한다');
    expect(boldClosed('** 별도 표시가 없으면 원')).toBe('** 별도 표시가 없으면 원');
  });
});
