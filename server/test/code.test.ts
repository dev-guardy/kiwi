// Code in a text is kept and shown as it was written (util/code.ts, web/src/code.ts).
import { describe, expect, it } from 'vitest';
import * as web from '../../web/src/code.ts';
import { bodyHtml, plain } from '../src/api/seo.ts';
import { extractLinks, sections } from '../src/compile/markup.ts';
import { rewriteLinks } from '../src/compile/write/linkables.ts';
import * as server from '../src/util/code.ts';

const NOTES = [
  '두 가지 꼴이 있다. 위키 꼴은 `[[온실]]`, 마크다운 꼴은 `[온실](온실.md)`이다[@seg_a].',
  '',
  '## 켜기',
  '',
  '```sh',
  '# 한 번만',
  'serve --port 80 | tee log',
  '```',
  '',
  '[[온실]]을 본다. ``a ` b``는 한 덩어리다.',
].join('\n');

describe('code set aside', () => {
  it('is put back as it was written, the same on the server and in the app', () => {
    for (const { aside } of [server, web]) {
      const code = aside(NOTES);
      expect(code.held).toEqual([
        '```sh\n# 한 번만\nserve --port 80 | tee log\n```',
        '`[[온실]]`',
        '`[온실](온실.md)`',
        '``a ` b``',
      ]);
      expect(code.text).not.toContain('serve');
      expect(code.text).toContain('[[온실]]을 본다');
      expect(code.back(code.text)).toBe(NOTES);
      expect(code.block(code.text.split('\n')[4]!)).toEqual({
        code: '# 한 번만\nserve --port 80 | tee log',
        block: true,
        lang: 'sh',
      });
      expect(code.block(code.text.split('\n')[0]!)).toBeNull();
    }
  });

  it('is told apart from a backtick alone and a fence left open', () => {
    for (const { aside } of [server, web]) {
      expect(aside('5` 각도와 6` 각도').held).toEqual(['` 각도와 6`']);
      expect(aside('한 줄의 ` 하나\n다음 줄의 ` 하나').held).toEqual([]);
      expect(aside('```\n닫히지 않은 묶음').held).toEqual([]);
      expect(aside('````md\n```\n안\n```\n````').held).toHaveLength(1);
    }
  });
});

describe('a name between backticks', () => {
  it('stands without them, unless a source types it so', () => {
    const written = '`온실 관리 규정` 제3조와 「`대여 지침`」을 본다. `serve --port 80`과 `설정.toml`은 그대로 친다.';
    const plainly = '온실 관리 규정 제3조와 「대여 지침」을 본다. `serve --port 80`과 `설정.toml`은 그대로 친다.';
    expect(server.namesNotCode(written, ['온실 관리 규정 제3조'])).toBe(plainly);
    expect(server.namesNotCode('`저장`을 누른다.', ['화면 아래 `저장`을 누른다.'])).toBe('`저장`을 누른다.');
  });
});

describe('what reads links out of a text', () => {
  it('leaves those inside code alone', () => {
    expect(extractLinks(NOTES).map((l) => l.target)).toEqual(['온실']);
    expect(rewriteLinks('`[[온실]]`이라 쓰면 [[온실]]로 간다.', [])).toBe('`[[온실]]`이라 쓰면 온실로 간다.');
  });

  it('sets a link its source shows as an example between backticks, and no other', () => {
    const source = '- 위키 꼴: [[온실]] 또는 [[온실.md]]\n- 마크다운 꼴: [온실](온실.md)';
    const written =
      '[[온실]]이나 [온실](온실.md)로 쓴다. `[[온실.md]]`도 된다. [[화단]]을 본다. [누리집](https://example.org)';
    expect(server.examplesAsCode(written, [source])).toBe(
      '`[[온실]]`이나 `[온실](온실.md)`로 쓴다. `[[온실.md]]`도 된다. [[화단]]을 본다. [누리집](https://example.org)',
    );
    expect(server.examplesAsCode(written, ['온실은 남쪽에 있다.'])).toBe(written);
    expect(rewriteLinks('[[온실]]이라 쓴다.', [], [source])).toBe('`[[온실]]`이라 쓴다.');
  });

  it('sets the other markup its source shows between backticks, the marks that open a line with it', () => {
    const rows = [
      '~~말~~ | 취소선',
      '==말== | 강조',
      '%%말%% | 메모',
      '[^1] | 각주',
      '- [ ] | 할 일',
      '``` | 코드',
      '# | 번호',
    ];
    const source = ['| 문법 | 뜻 |', ...rows.map((r) => `| ${r} |`)].join('\n');
    const written = `| 문법 | 뜻 |\n|---|---|\n${rows.map((r) => `| ${r} [@seg_a] |`).join('\n')}\n\na == b == c, ~~다른 말~~`;
    const once = server.examplesAsCode(written, [source]);
    expect(once.split('\n').map((l) => l.split(' | ')[0])).toEqual([
      '| 문법',
      '|---|---|',
      '| `~~말~~`',
      '| `==말==`',
      '| `%%말%%`',
      '| `[^1]`',
      '| `- [ ]`',
      '| `` ``` ``',
      '| #',
      '',
      'a == b == c, ~~다른 말~~',
    ]);
    expect(server.examplesAsCode(once, [source])).toBe(once);
  });

  it('takes no line of a block for a heading', () => {
    expect(sections('앞\n\n```\n## 아님\n```\n\n## 맞음\n글')).toEqual([
      { heading: '', text: '앞\n\n```\n## 아님\n```' },
      { heading: '맞음', text: '글' },
    ]);
  });
});

describe('the page the server sends', () => {
  it('sets code as the app does', () => {
    const html = bodyHtml(NOTES);
    expect(html).toContain('위키 꼴은 <code>[[온실]]</code>');
    expect(html).toContain(
      '<div class="code-block"><pre><code class="language-sh"># 한 번만\nserve --port 80 | tee log\n</code></pre></div>',
    );
    expect(html).toContain('<a href="/w/%EC%98%A8%EC%8B%A4">온실</a>을 본다');
    expect(html).toContain('<code>a ` b</code>');
  });

  it('keeps tags in code as words, and a bar in a cell that is written as itself', () => {
    expect(bodyHtml('`<div>`은 그대로 보인다')).toBe('<p><code>&lt;div&gt;</code>은 그대로 보인다</p>');
    expect(bodyHtml('| 꼴 | 뜻 |\n|---|---|\n| `[[a\\|b]]` | 이름 \\| 별명 |')).toContain(
      '<td><code>[[a|b]]</code></td><td>이름 | 별명</td>',
    );
  });

  it('has the code without its backticks in a description', () => {
    expect(plain('`[[온실]]`이라 쓴다[@seg_a].')).toBe('[[온실]]이라 쓴다.');
  });
});
